import {
  ingestEventBatch,
  type IngestEventParams,
} from './events.js';
import { TransportError } from './ingest_error.js';
import type { ServerpodTransport } from './serverpod.js';
import { createId } from '../utils/id.js';
import {
  takePartialRetry,
  temporaryRefusedIndexes,
} from './partial_failure.js';

/** Match PHP and Dart: 50 events or 2 seconds. */
export const MAX_EVENT_BATCH = 50;
export const EVENT_FLUSH_INTERVAL_MS = 2000;

const MAX_EVENT_BUFFER = 1000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1000;
const MAX_RATE_LIMIT_PAUSE_MS = 5 * 60 * 1000;
const RATE_LIMIT_JITTER_FRACTION = 0.2;

/**
 * Buffers error/log events and posts them as one `v1/events` batch.
 * A `keepalive` event (page hide) flushes immediately.
 */
export class EventIngestQueue {
  private buffer: IngestEventParams[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseUntil = 0;
  /**
   * Items refused for a temporary reason inside a 200, waiting for their
   * backoff. Kept apart from `buffer` so newer events still go out.
   */
  private retry: IngestEventParams[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAt = 0;
  private consecutivePartialRefusals = 0;
  private consecutiveRateLimitFailures = 0;
  private chain: Promise<void> = Promise.resolve();
  private disabled = false;

  constructor(
    private readonly send: (
      events: IngestEventParams[],
      opts?: { keepalive?: boolean },
    ) => Promise<unknown>,
    private readonly onError?: (error: unknown) => void,
  ) {}

  static forTransport(
    transport: ServerpodTransport,
    onError?: (error: unknown) => void,
    stamp?: {
      sdkVersion?: string;
      /** Read at send time, so a later init or option change applies. */
      service?: () => { serviceName?: string; serviceVersion?: string };
    },
  ): EventIngestQueue {
    return new EventIngestQueue(async (events, opts) => {
      const sdkVersion = stamp?.sdkVersion;
      const service = stamp?.service?.() ?? {};
      const stamped =
        sdkVersion || service.serviceName || service.serviceVersion
          ? events.map((event) => ({
              ...event,
              sdkVersion: event.sdkVersion ?? sdkVersion,
              serviceName: event.serviceName ?? service.serviceName,
              serviceVersion: event.serviceVersion ?? service.serviceVersion,
            }))
          : events;
      return ingestEventBatch(transport, stamped, opts);
    }, onError);
  }

  enqueue(event: IngestEventParams): Promise<void> {
    if (this.disabled) return Promise.resolve();
    // One id per enqueue, not per object: an app that queues the same
    // object twice means two events, and the server must store both.
    // Retries resend this queued copy, so the id stays the same.
    this.buffer.push({ ...event, eventId: event.eventId ?? createId() });
    this.enforceBufferCap();
    if (event.keepalive || this.buffer.length >= MAX_EVENT_BATCH) {
      return this.flush({ keepalive: Boolean(event.keepalive) });
    }
    this.arm();
    return Promise.resolve();
  }

  /**
   * Sends buffered events. `finalAttempt` is for an explicit flush or
   * close: items waiting out a partial-refusal backoff get one attempt now
   * instead of being left behind. A 429 pause is still respected.
   */
  flush(opts?: { keepalive?: boolean; finalAttempt?: boolean }): Promise<void> {
    if (opts?.finalAttempt && this.retry.length > 0) {
      this.retryAt = 0;
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.chain = this.chain.then(
      () => this.drain(opts),
      () => this.drain(opts),
    );
    return this.chain;
  }

  disable(): void {
    this.disabled = true;
    this.buffer = [];
    this.retry = [];
    this.pauseUntil = 0;
    this.retryAt = 0;
    this.consecutiveRateLimitFailures = 0;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private arm(): void {
    if (this.timer || this.disabled) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, EVENT_FLUSH_INTERVAL_MS);
    this.timer.unref?.();
  }

  private enforceBufferCap(): void {
    while (this.buffer.length + this.retry.length > MAX_EVENT_BUFFER) {
      if (this.buffer.length > 0) this.buffer.pop();
      else this.retry.pop();
    }
  }

  private partialRetryWaitMs(): number {
    this.consecutivePartialRefusals += 1;
    const exponential =
      DEFAULT_RATE_LIMIT_WAIT_MS * 2 ** (this.consecutivePartialRefusals - 1);
    let waitMs = Math.min(MAX_RATE_LIMIT_PAUSE_MS, exponential);
    waitMs += Math.random() * RATE_LIMIT_JITTER_FRACTION * waitMs;
    return waitMs;
  }

  private schedulePartialRetry(waitMs: number): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAt = Date.now() + waitMs;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // Timers can fire a fraction of a millisecond before Date.now()
      // reaches retryAt. The timer firing means the backoff is over;
      // otherwise the drain would see the retry as not due and, with no
      // timer left, the refused items would wait until a later flush.
      this.retryAt = 0;
      void this.flush();
    }, waitMs);
    this.retryTimer.unref?.();
  }

  /**
   * Moves items the server refused for a temporary reason into `retry`.
   * Items refused for a permanent reason, and items past
   * MAX_PARTIAL_RETRIES, are dropped. Accepted items are never resent.
   */
  private holdRefused(batch: IngestEventParams[], body: unknown): void {
    const indexes = temporaryRefusedIndexes(body, batch.length);
    if (indexes == null || indexes.length === 0) {
      this.consecutivePartialRefusals = 0;
      return;
    }
    let held = 0;
    for (const index of indexes) {
      const item = batch[index]!;
      if (takePartialRetry(item)) {
        this.retry.push(item);
        held += 1;
      }
    }
    this.enforceBufferCap();
    if (held > 0 && this.retryTimer == null) {
      this.schedulePartialRetry(this.partialRetryWaitMs());
    }
  }

  private isRateLimited(error: unknown): error is TransportError {
    if (!(error instanceof TransportError)) return false;
    if (error.code === 'ingest_blocked' || error.code === 'quota_exceeded') {
      return false;
    }
    if (error.code === 'rate_limited') return true;
    return error.status === 429 && error.code == null;
  }

  private rateLimitWaitMs(error: TransportError): number {
    const serverWaitMs =
      error.retryAfterSeconds != null
        ? error.retryAfterSeconds * 1000
        : DEFAULT_RATE_LIMIT_WAIT_MS;
    this.consecutiveRateLimitFailures += 1;
    const exponential =
      serverWaitMs * 2 ** (this.consecutiveRateLimitFailures - 1);
    let waitMs = Math.min(
      MAX_RATE_LIMIT_PAUSE_MS,
      Math.max(serverWaitMs, exponential),
    );
    waitMs += Math.random() * RATE_LIMIT_JITTER_FRACTION * waitMs;
    return waitMs;
  }

  private scheduleRetryAfterPause(waitMs: number): void {
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.pauseUntil = Date.now() + waitMs;
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      void this.flush();
    }, waitMs);
    this.pauseTimer.unref?.();
  }

  private async drain(opts?: { keepalive?: boolean }): Promise<void> {
    while (!this.disabled) {
      if (Date.now() < this.pauseUntil) {
        return;
      }
      const retryDue = this.retry.length > 0 && Date.now() >= this.retryAt;
      if (this.buffer.length === 0 && !retryDue) {
        return;
      }
      const batch = retryDue
        ? this.retry.splice(0, MAX_EVENT_BATCH)
        : this.buffer.splice(0, MAX_EVENT_BATCH);
      const keepalive = opts?.keepalive ?? batch.some((event) => event.keepalive);
      try {
        const body = await this.send(batch, { keepalive });
        this.consecutiveRateLimitFailures = 0;
        this.holdRefused(batch, body);
      } catch (error) {
        if (this.isRateLimited(error)) {
          // A refused retry batch goes back to the retry list, so its items
          // are not mixed ahead of newer events and keep their retry count.
          if (retryDue) this.retry.unshift(...batch);
          else this.buffer.unshift(...batch);
          this.enforceBufferCap();
          this.scheduleRetryAfterPause(this.rateLimitWaitMs(error));
          return;
        }
        try {
          this.onError?.(error);
        } catch {
          /* an error callback must not break the queue */
        }
      }
    }
  }
}