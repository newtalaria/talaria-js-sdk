import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TransportError } from '../src/transport/ingest_error.ts';
import {
  EVENT_FLUSH_INTERVAL_MS,
  EventIngestQueue,
  MAX_EVENT_BATCH,
} from '../src/transport/event_queue.ts';
import type { IngestEventParams } from '../src/transport/events.ts';

function event(message: string): IngestEventParams {
  return { message };
}

function rateLimited(retryAfterSeconds?: number): TransportError {
  return new TransportError('rate limited', {
    status: 429,
    code: 'rate_limited',
    retry: true,
    retryAfterSeconds: retryAfterSeconds ?? null,
  });
}

function quotaExceeded(): TransportError {
  return new TransportError('quota exceeded', {
    status: 429,
    code: 'quota_exceeded',
    retry: true,
  });
}

const MAX_EVENT_BUFFER = 1000;

function withFakeTimers<T>(fn: () => T | Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const random = mock.method(Math, 'random', () => 0);
  return Promise.resolve(fn()).finally(() => {
    random.mock.restore();
    mock.timers.reset();
  });
}

async function settleQueue(queue: EventIngestQueue): Promise<void> {
  await queue.flush();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('EventIngestQueue', () => {
  it('holds a single event until flush', async () => {
    const sent: string[][] = [];
    const queue = new EventIngestQueue(async (events) => {
      sent.push(events.map((item) => item.message));
    });
    await queue.enqueue(event('one'));
    assert.equal(sent.length, 0);
    await queue.flush();
    assert.deepEqual(sent, [['one']]);
    queue.disable();
  });

  it('flushes when the batch reaches 50', async () => {
    const sent: number[] = [];
    const queue = new EventIngestQueue(async (events) => {
      sent.push(events.length);
    });
    for (let i = 0; i < MAX_EVENT_BATCH; i++) {
      await queue.enqueue(event(`e${i}`));
    }
    assert.deepEqual(sent, [MAX_EVENT_BATCH]);
    assert.equal(EVENT_FLUSH_INTERVAL_MS, 2000);
  });

  it('flushes a keepalive event immediately', async () => {
    const sent: boolean[] = [];
    const queue = new EventIngestQueue(async (events, opts) => {
      sent.push(Boolean(opts?.keepalive));
      assert.equal(events.length, 1);
    });
    await queue.enqueue({ ...event('bye'), keepalive: true });
    assert.deepEqual(sent, [true]);
    queue.disable();
  });

  it('retains a batch on 429, waits Retry-After, then resends before newer events', async () => {
    await withFakeTimers(async () => {
      const sent: string[][] = [];
      let attempts = 0;
      const queue = new EventIngestQueue(async (events) => {
        attempts += 1;
        if (attempts === 1) {
          throw rateLimited(3);
        }
        sent.push(events.map((item) => item.message));
      });

      await queue.enqueue(event('first'));
      await queue.flush();
      assert.equal(attempts, 1);
      assert.equal(sent.length, 0);

      await queue.enqueue(event('second'));
      await queue.flush();
      assert.equal(attempts, 1);

      mock.timers.tick(2999);
      await settleQueue(queue);
      assert.equal(attempts, 1);

      mock.timers.tick(1);
      await settleQueue(queue);
      assert.equal(attempts, 2);
      assert.deepEqual(sent, [['first', 'second']]);
      queue.disable();
    });
  });

  it('uses a 1 second default wait when 429 has no retryAfterSeconds', async () => {
    await withFakeTimers(async () => {
      const sent: string[][] = [];
      let attempts = 0;
      const queue = new EventIngestQueue(async (events) => {
        attempts += 1;
        if (attempts === 1) {
          throw rateLimited();
        }
        sent.push(events.map((item) => item.message));
      });

      await queue.enqueue(event('only'));
      await queue.flush();
      assert.equal(attempts, 1);

      mock.timers.tick(999);
      await settleQueue(queue);
      assert.equal(attempts, 1);

      mock.timers.tick(1);
      await settleQueue(queue);
      assert.equal(attempts, 2);
      assert.deepEqual(sent, [['only']]);
      queue.disable();
    });
  });

  it('does not send on flush or keepalive while paused after 429', async () => {
    await withFakeTimers(async () => {
      let attempts = 0;
      const queue = new EventIngestQueue(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw rateLimited(5);
        }
      });

      await queue.enqueue(event('held'));
      await queue.flush();
      assert.equal(attempts, 1);

      await queue.flush();
      await queue.enqueue({ ...event('bye'), keepalive: true });
      mock.timers.tick(4000);
      await settleQueue(queue);
      assert.equal(attempts, 1);

      mock.timers.tick(1000);
      await settleQueue(queue);
      assert.equal(attempts, 2);
      queue.disable();
    });
  });

  it('drops a batch on 429 quota_exceeded and sends on the next flush', async () => {
    const errors: unknown[] = [];
    let attempts = 0;
    const sent: string[][] = [];
    const queue = new EventIngestQueue(
      async (events) => {
        attempts += 1;
        if (attempts === 1) {
          throw quotaExceeded();
        }
        sent.push(events.map((item) => item.message));
      },
      (error) => {
        errors.push(error);
      },
    );

    await queue.enqueue(event('dropped'));
    await queue.flush();
    assert.equal(attempts, 1);
    assert.equal(errors.length, 1);
    assert.equal(sent.length, 0);

    await queue.enqueue(event('after'));
    await queue.flush();
    assert.equal(attempts, 2);
    assert.deepEqual(sent, [['after']]);
    queue.disable();
  });

  it('enforces the buffer cap by dropping newest events, not a requeued batch', async () => {
    await withFakeTimers(async () => {
      const sent: string[][] = [];
      let attempts = 0;
      const queue = new EventIngestQueue(async (events) => {
        attempts += 1;
        if (attempts === 1) {
          throw rateLimited(1);
        }
        sent.push(events.map((item) => item.message));
      });

      await queue.enqueue(event('retained'));
      await queue.flush();
      assert.equal(attempts, 1);

      for (let i = 0; i < MAX_EVENT_BUFFER; i++) {
        await queue.enqueue(event(`extra-${i}`));
      }

      mock.timers.tick(1000);
      await settleQueue(queue);
      assert.ok(attempts > 1);
      const flat = sent.flat();
      assert.ok(flat.includes('retained'));
      assert.ok(!flat.includes(`extra-${MAX_EVENT_BUFFER - 1}`));
      assert.equal(sent[0]?.[0], 'retained');
      queue.disable();
    });
  });

  it('drops a batch on a non-429 transport error', async () => {
    const errors: unknown[] = [];
    let attempts = 0;
    const queue = new EventIngestQueue(
      async () => {
        attempts += 1;
        throw new TransportError('server error', { status: 500, retry: true });
      },
      (error) => {
        errors.push(error);
      },
    );

    await queue.enqueue(event('lost'));
    await queue.flush();
    assert.equal(attempts, 1);
    assert.equal(errors.length, 1);

    await queue.enqueue(event('after'));
    await queue.flush();
    assert.equal(attempts, 2);
    queue.disable();
  });

  it('cancel a scheduled 429 retry when disable() is called during the pause', async () => {
    await withFakeTimers(async () => {
      let attempts = 0;
      const queue = new EventIngestQueue(async () => {
        attempts += 1;
        throw rateLimited(10);
      });

      await queue.enqueue(event('gone'));
      await queue.flush();
      assert.equal(attempts, 1);

      queue.disable();
      mock.timers.tick(10_000);
      await settleQueue(queue);
      assert.equal(attempts, 1);
    });
  });
});
