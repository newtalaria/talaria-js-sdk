import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ServerpodTransport } from '@newtalaria/core';
import { NodeTracer } from '../src/tracer.ts';

function tracer(): NodeTracer {
  return new NodeTracer({
    transport: new ServerpodTransport({
      baseUrl: 'http://localhost:8080',
      apiKey: 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ',
    }),
    sampleRate: 1,
    resource: { 'service.name': 'test' },
    getUserId: () => undefined,
    getSessionId: () => null,
    getAnonymousId: () => null,
  });
}

async function sentSpans(run: (subject: NodeTracer) => Promise<void> | void) {
  const subject = tracer();
  await run(subject);
  return flush(subject);
}

async function flush(subject: NodeTracer) {
  const bodies: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await subject.shutdown();
    return bodies.flatMap((body) => {
      const input = body;
      return (input.spans as Array<Record<string, unknown>>) ?? [];
    });
  } finally {
    globalThis.fetch = original;
  }
}

describe('NodeTracer SQL budget', () => {
  it('rolls interleaved SQL up under one parent and keeps later phases', async () => {
    const spans = await sentSpans((subject) => {
      const root = subject.startTransaction('task');
      const products = subject.startSpan('shopify.import_products', { parent: root.context })!;
      for (let i = 0; i < 12; i++) {
        for (const text of ['SELECT File', 'SELECT SiteTree', 'SELECT Shopify_ProductVariant']) {
          subject
            .startSpan(text, {
              kind: 'client',
              parent: products.context,
              attributes: { 'db.query.text': text },
            })!
            .end();
        }
      }
      products.end();
      subject.startSpan('shopify.import_collections', { parent: root.context })!.end();
      subject.startSpan('shopify.import_collects', { parent: root.context })!.end();
    });

    const names = spans.map((span) => span.name);
    assert.equal(names.filter((name) => name === 'SELECT File').length, 1);
    assert.ok(names.includes('shopify.import_collections'));
    assert.ok(names.includes('shopify.import_collects'));
    const file = spans.find((span) => span.name === 'SELECT File')!;
    assert.equal((file.attributes as Record<string, string>)['db.query.count'], '12');
    const root = spans.find((span) => span.name === 'task')!;
    assert.equal(
      (root.attributes as Record<string, string> | undefined)?.['dropped_span_count'],
      undefined,
    );
  });

  it('keeps a slow query and a failed query out of the fast group', async () => {
    const spans = await sentSpans((subject) => {
      const root = subject.startTransaction('task');
      subject
        .startSpan('SELECT File', {
          kind: 'client',
          parent: root.context,
          attributes: { 'db.query.text': 'SELECT File' },
        })!
        .end();
      subject
        .startSpan('SELECT File', {
          kind: 'client',
          parent: root.context,
          attributes: { 'db.query.text': 'SELECT File' },
        })!
        .end();
      subject
        .startSpan('SELECT File', {
          kind: 'client',
          parent: root.context,
          attributes: { 'db.query.text': 'SELECT File' },
          startTime: new Date(Date.now() - 250),
        })!
        .end();
      const failed = subject.startSpan('SELECT File', {
        kind: 'client',
        parent: root.context,
        attributes: { 'db.query.text': 'SELECT File' },
      })!;
      failed.setStatus('error', 'deadlock');
      failed.end();
    });

    const queries = spans.filter((span) => span.name === 'SELECT File');
    assert.equal(queries.length, 3);
    const rolled = queries.find(
      (span) => (span.attributes as Record<string, string>)['db.query.count'] === '2',
    );
    assert.ok(rolled);
  });

  it('drops the 169th distinct statement and still stores a later phase', async () => {
    const spans = await sentSpans((subject) => {
      const root = subject.startTransaction('task');
      for (let i = 0; i < 169; i++) {
        subject
          .startSpan(`SELECT t${i}`, {
            kind: 'client',
            parent: root.context,
            attributes: { 'db.query.text': `SELECT t${i}` },
          })!
          .end();
      }
      subject.startSpan('shopify.import_collections', { parent: root.context })!.end();
    });

    const names = spans.map((span) => span.name);
    assert.equal(names.includes('SELECT t168'), false);
    assert.ok(names.includes('SELECT t167'));
    assert.ok(names.includes('shopify.import_collections'));
    const root = spans.find((span) => span.name === 'task')!;
    assert.equal((root.attributes as Record<string, string>)['dropped_span_count'], '1');
  });

  it('restores query recording when withoutQuerySpans throws', async () => {
    const subject = tracer();
    subject.startTransaction('task');
    await assert.rejects(
      () =>
        subject.withoutQuerySpans(() => {
          subject.startSpan('shopify.import_collections')!.end();
          subject
            .startSpan('SELECT File', {
              kind: 'client',
              attributes: { 'db.query.text': 'SELECT File' },
            })!
            .end();
          throw new Error('boom');
        }),
      /boom/,
    );
    assert.equal(subject.recordsQuerySpans, true);
    const spans = await flush(subject);
    assert.deepEqual(
      spans.map((span) => span.name).sort(),
      ['shopify.import_collections', 'task'],
    );
  });
});

describe('NodeTracer request reset (W1a regression)', () => {
  // Captures POST /v1/spans bodies sent to the test transport; other URLs pass through.
  function captureFetch() {
    const bodies: Array<Record<string, unknown>> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith('http://localhost:8080')) return original(input, init);
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return {
      names: () =>
        bodies.flatMap((b) =>
          ((b.spans as Array<Record<string, unknown>>) ?? []).map((s) => String(s.name)),
        ),
      restore: () => {
        globalThis.fetch = original;
      },
    };
  }

  it('sends the request spans when resetRequestState runs right after the request ends', async () => {
    const capture = captureFetch();
    try {
      const subject = tracer();
      const root = subject.startTransaction('GET /users', { kind: 'server' });
      subject.startSpan('load users', { parent: root.context })!.end();
      root.end();
      subject.resetRequestState();
      await subject.flush();
      const names = capture.names();
      assert.ok(names.includes('GET /users'), `root span missing: [${names.join(', ')}]`);
      assert.ok(names.includes('load users'), `child span missing: [${names.join(', ')}]`);
    } finally {
      capture.restore();
    }
  });

  it('resends spans refused inside a 200 after resetRequestState clears ended', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(body);
      const spans = (body.spans as unknown[]) ?? [];
      const refuse = bodies.length === 1;
      return new Response(
        JSON.stringify(
          refuse
            ? {
                acceptedCount: 0,
                failedCount: spans.length,
                failures: spans.map((_, index) => ({
                  index,
                  message: 'Ingest queue is full',
                })),
              }
            : { acceptedCount: spans.length, failedCount: 0, failures: [] },
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    try {
      const subject = tracer();
      const root = subject.startTransaction('GET /users', { kind: 'server' });
      root.end();
      subject.resetRequestState();
      await subject.flush();
      assert.equal(bodies.length, 1);

      await subject.flush();
      assert.equal(bodies.length, 2);
      const names = ((bodies[1]!.spans as Array<Record<string, unknown>>) ?? []).map((s) =>
        String(s.name),
      );
      assert.ok(names.includes('GET /users'), `refused root span missing: [${names.join(', ')}]`);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('sends the previous request when a new transaction starts before any flush', async () => {
    const capture = captureFetch();
    try {
      const subject = tracer();
      subject.startTransaction('first').end();
      subject.startTransaction('second').end();
      await subject.flush();
      const names = capture.names();
      assert.ok(names.includes('first'), `first transaction missing: [${names.join(', ')}]`);
      assert.ok(names.includes('second'), `second transaction missing: [${names.join(', ')}]`);
    } finally {
      capture.restore();
    }
  });

  it('sends the server span for a real HTTP request handled through attachRequestListener', async () => {
    const http = await import('node:http');
    const { attachRequestListener } = await import('../src/http.ts');
    const capture = captureFetch();
    const subject = tracer();
    const server = http.createServer((req, res) => {
      attachRequestListener(req, res, subject);
      res.end('ok');
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const response = await fetch(`http://127.0.0.1:${port}/users`);
      await response.text();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await subject.flush();
      const names = capture.names();
      assert.ok(names.length > 0, 'no spans were sent for the HTTP request');
    } finally {
      server.close();
      capture.restore();
    }
  });
});
