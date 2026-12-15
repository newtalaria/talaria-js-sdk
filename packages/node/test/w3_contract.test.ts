import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { Talaria } from '../src/api.ts';
import { TalariaNodeClient } from '../src/client.ts';

const KEY = 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ';

async function server() {
  const events: Array<Record<string, unknown>> = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if ((req.url ?? '').startsWith('/v1/events') && raw) {
        events.push(...((JSON.parse(raw) as { events: Array<Record<string, unknown>> }).events ?? []));
      }
      res.setHeader('content-type', 'application/json');
      res.end(req.url?.startsWith('/v1/sdk-config') ? '{}' : '{"acceptedCount":1}');
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + (srv.address() as AddressInfo).port, events, stop: () => srv.close() };
}

describe('W3 SDK contract (node)', () => {
  it('logger() sends severity-named messages and scrubs credential tags', async () => {
    const s = await server();
    try {
      Talaria.init({ apiKey: KEY, url: s.url, disableDefaultIntegrations: true });
      await Talaria.logger().warning('disk low', { tags: { api_key: 'k', disk: 'sda' } });
      await Talaria.flush(5000);
      const event = s.events.find((e) => e.message === 'disk low');
      assert.ok(event, 'logger event sent');
      assert.equal(event.level, 'warning');
      const tags = event.tags as Record<string, string>;
      assert.equal(tags.api_key, '[Filtered]');
      assert.equal(tags.disk, 'sda');
    } finally {
      await Talaria.close();
      s.stop();
    }
  });

  it('serviceName falls back to TALARIA_SERVICE_NAME before OTEL_SERVICE_NAME', () => {
    const prev = { t: process.env.TALARIA_SERVICE_NAME, o: process.env.OTEL_SERVICE_NAME };
    process.env.TALARIA_SERVICE_NAME = 'billing-api';
    process.env.OTEL_SERVICE_NAME = 'otel-name';
    try {
      const client = new TalariaNodeClient();
      client.init({ apiKey: KEY, url: 'http://127.0.0.1:9', disableDefaultIntegrations: true });
      assert.equal((client as unknown as { options: { serviceName: string } }).options.serviceName, 'billing-api');
    } finally {
      if (prev.t === undefined) delete process.env.TALARIA_SERVICE_NAME; else process.env.TALARIA_SERVICE_NAME = prev.t;
      if (prev.o === undefined) delete process.env.OTEL_SERVICE_NAME; else process.env.OTEL_SERVICE_NAME = prev.o;
    }
  });
});
