import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { EventIngestQueue } from '../src/transport/event_queue.ts';
import type { IngestEventParams } from '../src/transport/events.ts';
import {
  MAX_PARTIAL_RETRIES,
  isTemporaryRefusal,
  temporaryRefusedIndexes,
} from '../src/transport/partial_failure.ts';
import { ingestEventBatch } from '../src/transport/events.ts';

type Body = unknown;

function partial(failures: Array<{ index: number; message: string }>, size: number): Body {
  return {
    acceptedCount: size - failures.length,
    failedCount: failures.length,
    events: [],
    failures,
  };
}

const FULL = 'Ingest queue is full';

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

/** Queue whose sends answer from `responses` (last one repeats). */
function harness(responses: Body[]) {
  const sent: string[][] = [];
  const errors: unknown[] = [];
  let n = 0;
  const queue = new EventIngestQueue(
    async (events: IngestEventParams[]) => {
      sent.push(events.map((e) => e.message));
      const body = responses[Math.min(n, responses.length - 1)];
      n += 1;
      return body;
    },
    (e) => errors.push(e),
  );
  return { queue, sent, errors };
}

async function enqueueAll(queue: EventIngestQueue, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await queue.enqueue({ message: 'e' + i });
}

describe('partial refusal parsing', () => {
  it('classifies server reasons', () => {
    for (const m of [
      FULL,
      'Ingest is overloaded',
      'Ingest rate limit exceeded (100/min)',
      'RateLimitExceeded: Ingest queue is full',
      'ServiceUnavailable: Ingest storage write failed',
      'Ingest spill is full',
      'Ingest worker is not running',
    ]) assert.equal(isTemporaryRefusal(m), true, m);
    for (const m of [
      'message is required',
      'eventId must be a UUID or 32 hex characters',
      'Data transfer quota exceeded for free plan',
      'New ingest is paused at the stored-bytes limit; nothing is deleted',
      'This workspace is paused until you choose a plan; ingest is blocked',
      'QuotaExceeded: Events quota exceeded',
      'ValidationFailure: message is required',
      'Too many spans in one transaction',
      'something new',
      '',
    ]) assert.equal(isTemporaryRefusal(m), false, m);
  });

  it('treats missing or malformed details as no retry', () => {
    assert.equal(temporaryRefusedIndexes(undefined, 3), null);
    assert.equal(temporaryRefusedIndexes({}, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 0, failures: [] }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 2 }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 2, failures: [{ index: 1, message: FULL }] }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 1, failures: [{ index: 7, message: FULL }] }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 1, failures: [{ index: '1', message: FULL }] }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: 1, failures: [{ index: 1 }] }, 3), null);
    assert.equal(temporaryRefusedIndexes({ failedCount: '1', failures: [{ index: 1, message: FULL }] }, 3), null);
    assert.equal(
      temporaryRefusedIndexes({ failedCount: 2, failures: [{ index: 1, message: FULL }, { index: 1, message: FULL }] }, 3),
      null,
    );
    assert.deepEqual(temporaryRefusedIndexes(partial([{ index: 2, message: FULL }], 3), 3), [2]);
  });
});

describe('EventIngestQueue partial 200', () => {
  it('retries only refused items after a backoff, never accepted ones', async () => {
    await withFakeTimers(async () => {
      const failures = Array.from({ length: 14 }, (_, i) => ({ index: i + 6, message: FULL }));
      const { queue, sent } = harness([partial(failures, 20), partial([], 0)]);
      await enqueueAll(queue, 20);
      await queue.flush();
      assert.equal(sent.length, 1);
      await tick(500);
      assert.equal(sent.length, 1, 'waits for the backoff');
      await tick(1000);
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1], Array.from({ length: 14 }, (_, i) => 'e' + (i + 6)));
      await tick(60000);
      assert.equal(sent.length, 2);
      queue.disable();
    });
  });

  it('retries temporary refusals and drops permanent ones in a mixed batch', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([
        partial([
          { index: 1, message: 'message is required' },
          { index: 2, message: FULL },
          { index: 3, message: 'Data transfer quota exceeded for free plan' },
          { index: 4, message: 'RateLimitExceeded: Ingest queue is full' },
        ], 5),
        partial([], 0),
      ]);
      await enqueueAll(queue, 5);
      await queue.flush();
      await tick(5000);
      assert.deepEqual(sent[1], ['e2', 'e4']);
      queue.disable();
    });
  });

  it('stops after MAX_PARTIAL_RETRIES repeated refusals', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([partial([{ index: 0, message: FULL }], 1)]);
      await enqueueAll(queue, 1);
      await queue.flush();
      for (let i = 0; i < 20; i++) await tick(5 * 60 * 1000);
      assert.equal(sent.length, 1 + MAX_PARTIAL_RETRIES);
      queue.disable();
    });
  });

  it('keeps today\'s behaviour for malformed failure details', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([{ failedCount: 3, failures: 'nope' }]);
      await enqueueAll(queue, 5);
      await queue.flush();
      for (let i = 0; i < 5; i++) await tick(60000);
      assert.equal(sent.length, 1);
      queue.disable();
    });
  });

  it('sends newer events while refused items wait, and flush does not block on the backoff', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([partial([{ index: 0, message: FULL }], 2), partial([], 0)]);
      await enqueueAll(queue, 2);
      await queue.flush();
      await queue.enqueue({ message: 'later' });
      await queue.flush();
      assert.deepEqual(sent[1], ['later']);
      queue.disable();
    });
  });

  it('disable() drops waiting retries', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([partial([{ index: 0, message: FULL }], 1)]);
      await enqueueAll(queue, 1);
      await queue.flush();
      queue.disable();
      for (let i = 0; i < 5; i++) await tick(60000);
      assert.equal(sent.length, 1);
    });
  });

  it('keeps one eventId per event across retries', async () => {
    await withFakeTimers(async () => {
      const bodies: Array<{ events: Array<{ eventId?: string; message: string }> }> = [];
      const transport = {
        call: async (_e: string, _m: string, body: unknown) => {
          bodies.push(body as { events: Array<{ eventId?: string; message: string }> });
          return bodies.length === 1
            ? partial([{ index: 1, message: FULL }], 2)
            : partial([], 0);
        },
      };
      const queue = EventIngestQueue.forTransport(transport as never);
      await queue.enqueue({ message: 'a' });
      await queue.enqueue({ message: 'b' });
      await queue.flush();
      await tick(5000);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0]!.events.length, 2);
    assert.deepEqual(bodies[1]!.events.map((e) => e.message), ['b']);
    assert.ok(bodies[0]!.events[1]!.eventId);
    assert.equal(bodies[1]!.events[0]!.eventId, bodies[0]!.events[1]!.eventId);
    assert.notEqual(bodies[0]!.events[0]!.eventId, bodies[0]!.events[1]!.eventId);
    queue.disable();
    void ingestEventBatch;
    });
  });

  it('the same object enqueued twice gets two eventIds', async () => {
    const bodies: Array<{ events: Array<{ eventId?: string }> }> = [];
    const transport = {
      call: async (_e: string, _m: string, body: unknown) => {
        bodies.push(body as { events: Array<{ eventId?: string }> });
        return partial([], 0);
      },
    };
    const queue = EventIngestQueue.forTransport(transport as never);
    const same = { message: 'same' };
    await queue.enqueue(same);
    await queue.enqueue(same);
    await queue.flush();
    assert.equal(bodies[0]!.events.length, 2);
    assert.ok(bodies[0]!.events[0]!.eventId);
    assert.notEqual(bodies[0]!.events[0]!.eventId, bodies[0]!.events[1]!.eventId);
    queue.disable();
  });

  it('a final flush sends retries still waiting on their backoff', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([partial([{ index: 0, message: FULL }], 2), partial([], 0)]);
      await enqueueAll(queue, 2);
      await queue.flush();
      assert.equal(sent.length, 1);
      await queue.flush({ finalAttempt: true });
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1], ['e0']);
      queue.disable();
    });
  });

  it('a retry timer that fires just early still sends the refused items', async () => {
    await withFakeTimers(async () => {
      const { queue, sent } = harness([partial([{ index: 0, message: FULL }], 2), partial([], 0)]);
      await enqueueAll(queue, 2);
      await queue.flush();
      assert.equal(sent.length, 1);
      // Fire the retry timer 1 ms before retryAt, as real timers can.
      const wait = 1000; // first backoff, Math.random mocked to 0
      mock.timers.setTime(Date.now() + wait - 1);
      await tick(0);
      mock.timers.setTime(Date.now() + 1);
      await tick(1);
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1], ['e0']);
      queue.disable();
    });
  });
});
