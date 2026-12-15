import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SdkConfigDocument } from '@newtalaria/core';
import { TalariaNodeClient } from '../src/client.ts';
import { wrapRedis } from '../src/db/redis.ts';

const tracingOn: SdkConfigDocument = {
  schemaVersion: 1,
  revision: 'test',
  active: true,
  ttlSeconds: 300,
  events: { sampleRate: 1 },
  tracing: { enabled: true, tracesSampleRate: 1 },
  analytics: { enabled: false },
  flags: { enabled: false },
};

function client(): TalariaNodeClient {
  const subject = new TalariaNodeClient();
  subject.init({
    url: 'http://localhost:8080',
    apiKey: 'tal_sk_test_nz1_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2zE3yZ',
    disableDefaultIntegrations: true,
    remoteConfig: false,
  });
  subject.applySdkConfig(tracingOn);
  subject.startTransaction('request');
  return subject;
}

async function collected(subject: TalariaNodeClient): Promise<{
  spans: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}> {
  const spans: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as { spans?: Array<Record<string, unknown>>; events?: Array<Record<string, unknown>> };
    const inputBody = body;
    if (url.includes('/v1/spans')) {
      spans.push(...((inputBody.spans as Array<Record<string, unknown>>) ?? []));
    }
    if (url.includes('/v1/events')) {
      events.push(...((inputBody.events as Array<Record<string, unknown>>) ?? []));
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await subject.close();
  } finally {
    globalThis.fetch = original;
  }
  return { spans, events };
}

function attrs(span: Record<string, unknown>): Record<string, string> {
  return (span.attributes as Record<string, string>) ?? {};
}

describe('wrapRedis', () => {
  it('names the span from an argument array and from a Command name', async () => {
    const subject = client();
    const redis = wrapRedis(subject, {
      async sendCommand() {
        return 'ok';
      },
    });
    await redis.sendCommand(['GET', 'session-secret']);
    await redis.sendCommand({ name: 'SET' });

    const { spans } = await collected(subject);
    const names = spans.map((span) => span.name);
    assert.ok(names.includes('db redis GET'));
    assert.ok(names.includes('db redis SET'));
    assert.equal(JSON.stringify(spans).includes('session-secret'), false);
  });
});

async function flushOnly(subject: TalariaNodeClient): Promise<Array<Record<string, unknown>>> {
  const spans: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as { spans?: Array<Record<string, unknown>> };
    if (url.includes('/v1/spans')) {
      spans.push(...(body.spans ?? []));
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await subject.flush();
  } finally {
    globalThis.fetch = original;
  }
  return spans;
}
