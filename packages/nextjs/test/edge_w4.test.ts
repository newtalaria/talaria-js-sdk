import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { initEdge, setTag, withRouteHandler, captureRequestError } from '../src/edge/index.ts';
import { SDK_VERSION } from '../src/sdk_meta.ts';

const KEY = 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ';

function capture(): { bodies: Array<Record<string, unknown>>; restore: () => void } {
  const bodies: Array<Record<string, unknown>> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { bodies, restore: () => { globalThis.fetch = originalFetch; } };
}

function firstEvent(body: Record<string, unknown>): Record<string, unknown> {
  return (body.events as Array<Record<string, unknown>>)[0]!;
}

describe('edge parity (W4)', () => {
  it('stamps sdkVersion and the service tag, and scrubs custom fields', async () => {
    const c = capture();
    try {
      initEdge({ url: 'http://127.0.0.1:9', apiKey: KEY, serviceName: 'web-edge', scrubFields: ['orderRef'] });
      setTag('order_ref', 'A-123');
      const handler = withRouteHandler('api/x', async () => {
        throw new Error('edge route boom');
      });
      await assert.rejects(handler(), /edge route boom/);
      assert.equal(c.bodies.length, 1);
      const event = firstEvent(c.bodies[0]!);
      assert.equal(event.sdkVersion, SDK_VERSION);
      const tags = event.tags as Record<string, string>;
      assert.equal(event.serviceName, 'web-edge');
      assert.equal(tags.service, undefined);
      assert.equal(tags.order_ref, '[Filtered]');
      assert.equal(JSON.parse(String(event.extraJson)).route, 'api/x');
    } finally {
      c.restore();
    }
  });

  it('captureRequestError never throws', async () => {
    const c = capture();
    try {
      initEdge({ url: 'http://127.0.0.1:9', apiKey: KEY });
      captureRequestError(new Error('req boom'), { path: '/a', method: 'GET' });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(firstEvent(c.bodies[0]!).message, 'req boom');
    } finally {
      c.restore();
    }
  });
});
