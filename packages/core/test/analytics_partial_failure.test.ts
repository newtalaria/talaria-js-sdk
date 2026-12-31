import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AnalyticsFacade,
  IdentityStore,
  ServerpodTransport,
  createMemoryStorage,
} from '../src/index.ts';
import { MAX_PARTIAL_RETRIES } from '../src/transport/partial_failure.ts';

const FULL = 'Ingest queue is full';

type AnalyticsBody = {
  events: Array<{ eventId?: string; name?: string }>;
};

function partial(
  failures: Array<{ index: number; message: string }>,
  size: number,
): Record<string, unknown> {
  return {
    acceptedCount: size - failures.length,
    failedCount: failures.length,
    failures,
  };
}

function withFakeTimers<T>(fn: () => T | Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const random = mock.method(Math, 'random', () => 0);
  return Promise.resolve(fn()).finally(() => {
    random.mock.restore();
    mock.timers.reset();
  });
}

async function tick(ms: number): Promise<void> {
  mock.timers.tick(ms);
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
}

function makeAnalytics(onCall: (body: AnalyticsBody) => unknown | Promise<unknown>) {
  const bodies: AnalyticsBody[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as AnalyticsBody;
    bodies.push(body);
    const response = await onCall(body);
    return new Response(JSON.stringify(response ?? {}), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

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
  return {
    analytics,
    bodies,
    restore() {
      analytics.disable();
      globalThis.fetch = originalFetch;
    },
  };
}

describe('AnalyticsFacade partial 200', () => {
  it('resends refused events with the original eventId when the backoff timer fires', async () => {
    await withFakeTimers(async () => {
      let n = 0;
      const harness = makeAnalytics((body) => {
        n += 1;
        return n === 1
          ? partial([{ index: 0, message: FULL }], body.events.length)
          : partial([], body.events.length);
      });
      try {
        harness.analytics.track('product_viewed');
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 1);
        const eventId = harness.bodies[0]!.events[0]!.eventId;
        assert.ok(eventId);

        await tick(500);
        assert.equal(harness.bodies.length, 1, 'waits for the backoff');
        await tick(1000);
        assert.equal(harness.bodies.length, 2);
        assert.equal(harness.bodies[1]!.events.length, 1);
        assert.equal(harness.bodies[1]!.events[0]!.eventId, eventId);
        assert.equal(harness.bodies[1]!.events[0]!.name, 'product_viewed');
      } finally {
        harness.restore();
      }
    });
  });

  it('an explicit flush sends refused events still waiting on their backoff', async () => {
    await withFakeTimers(async () => {
      let n = 0;
      const harness = makeAnalytics((body) => {
        n += 1;
        return n === 1
          ? partial([{ index: 0, message: FULL }], body.events.length)
          : partial([], body.events.length);
      });
      try {
        harness.analytics.track('product_viewed');
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 1);
        const eventId = harness.bodies[0]!.events[0]!.eventId;

        await harness.analytics.flush({ finalAttempt: true });
        assert.equal(harness.bodies.length, 2);
        assert.equal(harness.bodies[1]!.events[0]!.eventId, eventId);
      } finally {
        harness.restore();
      }
    });
  });

  it('an automatic flush before the backoff does not resend, and new events still go out', async () => {
    await withFakeTimers(async () => {
      let n = 0;
      const harness = makeAnalytics((body) => {
        n += 1;
        if (n === 1) {
          return partial([{ index: 0, message: FULL }], body.events.length);
        }
        return partial([], body.events.length);
      });
      try {
        harness.analytics.track('first');
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 1);

        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 1, 'automatic flush leaves waiting retries');

        harness.analytics.track('later');
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 2);
        assert.deepEqual(
          harness.bodies[1]!.events.map((event) => event.name),
          ['later'],
        );
      } finally {
        harness.restore();
      }
    });
  });

  it('drops an event refused every time after MAX_PARTIAL_RETRIES', async () => {
    await withFakeTimers(async () => {
      const harness = makeAnalytics((body) =>
        partial([{ index: 0, message: FULL }], body.events.length),
      );
      try {
        harness.analytics.track('product_viewed');
        await harness.analytics.flush();
        for (let i = 0; i < 20; i++) await tick(5 * 60 * 1000);
        assert.equal(harness.bodies.length, 1 + MAX_PARTIAL_RETRIES);
      } finally {
        harness.restore();
      }
    });
  });

  it('does not duplicate a retry when flush and the timer overlap', async () => {
    await withFakeTimers(async () => {
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let n = 0;
      const harness = makeAnalytics(async (body) => {
        n += 1;
        if (n === 1) {
          return partial([{ index: 0, message: FULL }], body.events.length);
        }
        if (n === 2) await gate;
        return partial([], body.events.length);
      });
      try {
        harness.analytics.track('product_viewed');
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 1);
        const eventId = harness.bodies[0]!.events[0]!.eventId;

        const overlapping = harness.analytics.flush({ finalAttempt: true });
        await tick(0);
        assert.equal(harness.bodies.length, 2);
        await tick(5000);
        release!();
        await overlapping;
        await harness.analytics.flush();
        assert.equal(harness.bodies.length, 2);
        assert.equal(harness.bodies[1]!.events[0]!.eventId, eventId);
      } finally {
        harness.restore();
      }
    });
  });
});
