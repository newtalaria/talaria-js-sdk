import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AnalyticsFacade,
  IdentityStore,
  ServerpodTransport,
  createMemoryStorage,
  ingestAnalyticsEventBatch,
  serializeAnalyticsEvent,
} from '../src/index.ts';

describe('analytics ingest serialization', () => {
  it('posts IngestAnalyticsEventBatchInput', async () => {
    let url = '';
    let body: Record<string, unknown> | null = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      url = String(input);
      body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const transport = new ServerpodTransport({
        baseUrl: 'http://localhost:8080',
        apiKey: 'tal_test_test',
      });
      await ingestAnalyticsEventBatch(transport, [
        {
          name: 'product_viewed',
          kind: 'track',
          anonymousId: 'anon-1',
          sessionId: 'sess-1',
          timestamp: '2026-09-21T00:00:00.000Z',
          userId: 'user_123',
          replayId: 'replay-1',
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          platform: 'javascript',
          url: 'https://shop.example.com/p',
          path: '/p',
          title: 'Product',
          referrer: 'https://google.com/',
          utmSource: 'google',
          propertiesJson: JSON.stringify({ product_id: '123', price: 129.99 }),
          browserName: 'Chrome',
          browserVersion: '126',
          osName: 'macOS',
          device: 'desktop',
          timezone: 'Pacific/Auckland',
          botKind: 'human',
        },
      ]);

      assert.equal(url, 'http://localhost:8080/v1/analytics');
      const events = body!.events as Array<Record<string, unknown>>;
      assert.equal(events.length, 1);
      assert.equal(events[0]!.name, 'product_viewed');
      assert.equal(events[0]!.kind, 'track');
      assert.equal(events[0]!.anonymousId, 'anon-1');
      assert.equal(events[0]!.sessionId, 'sess-1');
      assert.equal(events[0]!.userId, 'user_123');
      assert.equal(events[0]!.utmSource, 'google');
      assert.equal(events[0]!.browserName, 'Chrome');
      assert.equal(events[0]!.browserVersion, '126');
      assert.equal(events[0]!.device, 'desktop');
      assert.equal(events[0]!.timezone, 'Pacific/Auckland');
      assert.equal(events[0]!.userAgent, undefined);
      assert.equal(events[0]!.environment, undefined);
      assert.equal(
        events[0]!.propertiesJson,
        JSON.stringify({ product_id: '123', price: 129.99 }),
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('no-ops on an empty batch', async () => {
    let called = false;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const transport = new ServerpodTransport({
        baseUrl: 'http://localhost:8080',
        apiKey: 'tal_test_test',
      });
      await ingestAnalyticsEventBatch(transport, []);
      assert.equal(called, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('omits empty optional fields', () => {
    const serialized = serializeAnalyticsEvent({
      name: '$pageview',
      kind: 'page',
      anonymousId: 'a',
      sessionId: 's',
      timestamp: '2026-09-21T00:00:00.000Z',
    });
    assert.equal(serialized.userId, undefined);
    assert.equal(serialized.propertiesJson, undefined);
    assert.equal(serialized.browserName, undefined);
    assert.equal(serialized.userAgent, undefined);
  });
});

describe('AnalyticsFacade consent', () => {
  it('does not flush until optIn', async () => {
    let called = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const transport = new ServerpodTransport({
        baseUrl: 'http://localhost:8080',
        apiKey: 'tal_test_test',
      });
      const identity = new IdentityStore(createMemoryStorage(), {
        createId: () => 'id-1',
      });
      identity.touchSession();
      const analytics = new AnalyticsFacade({
        getTransport: () => transport,
        getIdentity: () => identity,
        getUserId: () => undefined,
        setUser: () => undefined,
        getReplayId: () => null,
        getTraceId: () => null,
        getSpanId: () => null,
        getPlatform: () => 'javascript',
        getRelease: () => undefined,
        getPageContext: () => ({}),
        mapScreenToPage: true,
        logLabel: '@newtalaria/core',
        onPermanentError: () => undefined,
      });

      analytics.track('product_viewed', { product_id: '123' });
      await analytics.flush();
      assert.equal(called, 0);

      analytics.optIn();
      analytics.track('product_viewed', { product_id: '123', price: 129.99 });
      await analytics.flush();
      assert.equal(called, 1);

      analytics.optOut();
      analytics.track('ignored');
      await analytics.flush();
      assert.equal(called, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('disable() clears a pending partial-refusal retry timer', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const random = mock.method(Math, 'random', () => 0);
    let called = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      called += 1;
      return new Response(
        JSON.stringify({
          acceptedCount: 0,
          failedCount: 1,
          failures: [{ index: 0, message: 'Ingest queue is full' }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }) as typeof fetch;

    try {
      const transport = new ServerpodTransport({
        baseUrl: 'http://localhost:8080',
        apiKey: 'tal_test_test',
      });
      const identity = new IdentityStore(createMemoryStorage(), {
        createId: () => 'id-1',
      });
      identity.touchSession();
      const analytics = new AnalyticsFacade({
        getTransport: () => transport,
        getIdentity: () => identity,
        getUserId: () => undefined,
        setUser: () => undefined,
        getReplayId: () => null,
        getTraceId: () => null,
        getSpanId: () => null,
        getPlatform: () => 'javascript',
        getRelease: () => undefined,
        getPageContext: () => ({}),
        mapScreenToPage: true,
        logLabel: '@newtalaria/core',
        onPermanentError: () => undefined,
      });

      analytics.optIn();
      analytics.track('product_viewed');
      await analytics.flush();
      assert.equal(called, 1);

      let flushesAfterDisable = 0;
      const flush = analytics.flush.bind(analytics);
      analytics.flush = (async (opts) => {
        flushesAfterDisable += 1;
        return flush(opts);
      }) as typeof analytics.flush;

      analytics.disable();
      mock.timers.tick(5000);
      for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
      assert.equal(called, 1);
      assert.equal(flushesAfterDisable, 0);
    } finally {
      random.mock.restore();
      mock.timers.reset();
      globalThis.fetch = originalFetch;
    }
  });
});
