import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { TalariaNodeClient } from '../src/client.ts';
import { SDK_VERSION } from '../src/sdk_meta.ts';

const KEY = 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ';

interface Seen {
  path: string;
  body: Record<string, unknown>;
}

async function server(mode: 'ok' | 'hang') {
  const seen: Seen[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]!;
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      seen.push({ path, body });
      if (mode === 'hang' && path !== '/v1/sdk-config') return;
      res.setHeader('content-type', 'application/json');
      res.end(path === '/v1/sdk-config' ? '{}' : '{"acceptedCount":1}');
    });
  });
  srv.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (srv.address() as AddressInfo).port;
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    srv.close();
  };
  return { url, seen, stop };
}

describe('W2 SDK contract (node)', () => {
  it('stamps sdkVersion on every event', async () => {
    const s = await server('ok');
    try {
      const client = new TalariaNodeClient();
      client.init({ apiKey: KEY, url: s.url, disableDefaultIntegrations: true });
      await client.captureException(new Error('boom'));
      await client.captureMessage('hello', 'info');
      await client.flush(5000);
      const events = s.seen
        .filter((r) => r.path === '/v1/events')
        .flatMap((r) => (r.body.events as Array<Record<string, unknown>>) ?? []);
      assert.ok(events.length >= 2, 'events sent: ' + events.length);
      for (const event of events) assert.equal(event.sdkVersion, SDK_VERSION);
      await client.close();
    } finally {
      s.stop();
    }
  });

  it('flush and close return within the deadline when ingest hangs', async () => {
    const s = await server('hang');
    try {
      const client = new TalariaNodeClient();
      client.init({ apiKey: KEY, url: s.url, disableDefaultIntegrations: true, flushTimeoutMs: 300 });
      await client.captureException(new Error('hung'));
      const started = Date.now();
      await client.flush();
      await client.close();
      assert.ok(Date.now() - started < 2000, 'took ' + (Date.now() - started) + ' ms');
    } finally {
      s.stop();
    }
  });

  it('checkIn posts to /v1/monitors/{slug}/check-ins with status and schedule', async () => {
    const s = await server('ok');
    try {
      const client = new TalariaNodeClient();
      client.init({ apiKey: KEY, url: s.url, disableDefaultIntegrations: true });
      assert.equal(await client.checkIn('nightly-sync', 'ok', { crontab: '0 2 * * *' }), true);
      await assert.rejects(
        client.withMonitor('nightly-sync', () => {
          throw new Error('job failed');
        }),
        /job failed/,
      );
      const checkIns = s.seen.filter((r) => r.path === '/v1/monitors/nightly-sync/check-ins');
      assert.equal(checkIns.length, 2);
      assert.deepEqual(checkIns[0]!.body, { status: 'ok', crontab: '0 2 * * *' });
      assert.equal(checkIns[1]!.body.status, 'error');
      assert.equal(typeof checkIns[1]!.body.durationSeconds, 'number');
      await client.close();
    } finally {
      s.stop();
    }
  });

  it('a disabled client returns no-op spans and checkIn resolves false', async () => {
    const client = new TalariaNodeClient();
    client.init({ apiKey: 'not-a-key' });
    const root = client.startTransaction('t');
    const child = client.startSpan('c', { parent: root.context });
    child.end();
    root.end();
    assert.equal(await client.checkIn('x'), false);
  });
});
