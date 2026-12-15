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

describe('W5 service identity (node, K-1)', () => {
  it('sends top-level serviceName and serviceVersion (release by default), cleaned', async () => {
    const s = await server();
    try {
      Talaria.init({
        apiKey: KEY,
        url: s.url,
        serviceName: ' billing api ',
        release: 'billing@1.2.3',
        tags: { service: 'plain-tag' },
        disableDefaultIntegrations: true,
      });
      await Talaria.captureException(new Error('svc boom'));
      await Talaria.flush(5000);
      const event = s.events.find((e) => e.message === 'svc boom');
      assert.ok(event);
      assert.equal(event.serviceName, 'billing-api');
      assert.equal(event.serviceVersion, 'billing@1.2.3');
      assert.equal((event.tags as Record<string, string>).service, 'plain-tag');
    } finally {
      await Talaria.close();
      s.stop();
    }
  });

  it('an explicit serviceVersion wins over the release', async () => {
    const s = await server();
    const client = new TalariaNodeClient();
    try {
      client.init({ apiKey: KEY, url: s.url, release: 'r1', serviceVersion: '2.0.0', disableDefaultIntegrations: true });
      await client.captureException(new Error('svc msg'));
      await client.flush(5000);
      const event = s.events.find((e) => e.message === 'svc msg');
      assert.ok(event);
      assert.equal(event.serviceName, 'node');
      assert.equal(event.serviceVersion, '2.0.0');
    } finally {
      await client.close();
      s.stop();
    }
  });
});
