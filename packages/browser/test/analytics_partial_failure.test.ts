import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TalariaClient } from '../src/client.ts';
import { policyDocument } from './policy_fixture.ts';

const FULL = 'Ingest queue is full';

function installMemoryLocalStorage(): void {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, String(value));
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => map.clear(),
      key: () => null,
      get length() {
        return map.size;
      },
    },
    configurable: true,
  });
}

function analyticsPosts(posts: Array<{ url: string; body: Record<string, unknown> }>) {
  return posts.filter((post) => post.url.includes('/v1/analytics'));
}

async function withClient(
  fetchImpl: typeof fetch,
  run: (client: TalariaClient) => Promise<void>,
): Promise<void> {
  installMemoryLocalStorage();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const client = new TalariaClient();
  try {
    client.init({
      url: 'http://localhost:8080',
      apiKey: 'tal_pk_test_nz1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1zu896',
      remoteConfig: false,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      disableDefaultIntegrations: true,
    });
    client.applySdkConfig(policyDocument({ analytics: { enabled: true } }));
    client.analytics.optIn();
    await run(client);
  } finally {
    await client.close();
    globalThis.fetch = originalFetch;
  }
}

describe('browser analytics partial 200', () => {
  it('explicit flush, page hide, and close each send refused events still waiting', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const random = mock.method(Math, 'random', () => 0);
    try {
      for (const action of ['flush', 'pagehide', 'close'] as const) {
        const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
        let analyticsCalls = 0;
        await withClient(
          (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            posts.push({ url, body });
            if (url.includes('/v1/analytics')) {
              analyticsCalls += 1;
              const events = (body.events as unknown[]) ?? [];
              const payload =
                analyticsCalls === 1
                  ? {
                      acceptedCount: 0,
                      failedCount: events.length,
                      failures: events.map((_, index) => ({ index, message: FULL })),
                    }
                  : { acceptedCount: events.length, failedCount: 0, failures: [] };
              return new Response(JSON.stringify(payload), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({}), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }) as typeof fetch,
          async (client) => {
            client.analytics.track('product_viewed');
            await client.analytics.flush();
            const first = analyticsPosts(posts);
            assert.equal(first.length, 1, action);
            const eventId = (first[0]!.body.events as Array<{ eventId?: string }>)[0]!.eventId;
            assert.ok(eventId);

            if (action === 'flush') await client.flush();
            else if (action === 'pagehide') {
              await client.flush({ reason: 'pagehide', keepalive: true, finish: true });
            } else {
              await client.close();
            }

            const retried = analyticsPosts(posts);
            assert.equal(retried.length, 2, action);
            assert.equal(
              (retried[1]!.body.events as Array<{ eventId?: string }>)[0]!.eventId,
              eventId,
            );
          },
        );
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
    installMemoryLocalStorage();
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

    const client = new TalariaClient();
    try {
      client.init({
        url: 'http://localhost:8080',
        apiKey: 'tal_pk_test_nz1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1zu896',
        remoteConfig: false,
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
        disableDefaultIntegrations: true,
      });
      client.applySdkConfig(policyDocument({ analytics: { enabled: true } }));
      client.analytics.optIn();
      client.analytics.track('product_viewed');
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
