import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TalariaNodeClient } from '../src/client.ts';

const FULL = 'Ingest queue is full';

describe('node analytics partial 200', () => {
  it('explicit flush and close each send refused events still waiting', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const random = mock.method(Math, 'random', () => 0);
    try {
      for (const action of ['flush', 'close'] as const) {
        let analyticsCalls = 0;
        const bodies: Array<{ events: Array<{ eventId?: string }> }> = [];
        const originalFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (!url.includes('/v1/analytics')) {
            return new Response(JSON.stringify({}), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          analyticsCalls += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            events: Array<{ eventId?: string }>;
          };
          bodies.push(body);
          const payload =
            analyticsCalls === 1
              ? {
                  acceptedCount: 0,
                  failedCount: body.events.length,
                  failures: body.events.map((_, index) => ({ index, message: FULL })),
                }
              : { acceptedCount: body.events.length, failedCount: 0, failures: [] };
          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as typeof fetch;

        const client = new TalariaNodeClient();
        try {
          client.init({
            url: 'http://localhost:8080',
            apiKey: 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ',
            remoteConfig: false,
            disableDefaultIntegrations: true,
          });
          client.analytics.optIn();
          client.analytics.track('server_event', { ok: true }, { userId: 'u-1' });
          await client.analytics.flush();
          assert.equal(analyticsCalls, 1, action);
          const eventId = bodies[0]!.events[0]!.eventId;
          assert.ok(eventId);

          if (action === 'flush') await client.flush();
          else await client.close();

          assert.equal(analyticsCalls, 2, action);
          assert.equal(bodies[1]!.events[0]!.eventId, eventId);
        } finally {
          if (action !== 'close') await client.close();
          globalThis.fetch = originalFetch;
        }
      }
    } finally {
      random.mock.restore();
      mock.timers.reset();
    }
  });

  it('close during a refused retry attempt does not leave a timer or keep sending', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const random = mock.method(Math, 'random', () => 0);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let analyticsCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.includes('/v1/analytics')) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      analyticsCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { events?: unknown[] };
      const events = body.events ?? [];
      if (analyticsCalls === 2) await gate;
      return new Response(
        JSON.stringify({
          acceptedCount: 0,
          failedCount: events.length,
          failures: events.map((_, index) => ({ index, message: FULL })),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = new TalariaNodeClient();
    try {
      client.init({
        url: 'http://localhost:8080',
        apiKey: 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ',
        remoteConfig: false,
        disableDefaultIntegrations: true,
      });
      client.analytics.optIn();
      client.analytics.track('server_event', { ok: true }, { userId: 'u-1' });
      await client.analytics.flush();
      assert.equal(analyticsCalls, 1);

      const closing = client.close();
      for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
      assert.equal(analyticsCalls, 2);
      release!();
      await closing;
      mock.timers.tick(5 * 60 * 1000);
      for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
      assert.equal(analyticsCalls, 2);
    } finally {
      random.mock.restore();
      mock.timers.reset();
      globalThis.fetch = originalFetch;
    }
  });
});
