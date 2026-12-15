import {
  ingestEventBatch,
  type IngestEventParams,
} from './events.js';
import { TransportError } from './ingest_error.js';
import type { ServerpodTransport } from './serverpod.js';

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
  private consecutiveRateLimitFailures = 0;
  private chain: Promise<void> = Promise.resolve();
  private disabled = false;

  constructor(
    private readonly send: (
      events: IngestEventParams[],
      opts?: { keepalive?: boolean },
    ) => Promise<void>,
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
      await ingestEventBatch(transport, stamped, opts);
    }, onError);
  }

  enqueue(event: IngestEventParams): Promise<void> {
    if (this.disabled) return Promise.resolve();
    this.buffer.push(event);
    this.enforceBufferCap();
    if (event.keepalive || this.buffer.length >= MAX_EVENT_BATCH) {
      return this.flush({ keepalive: Boolean(event.keepalive) });
    }
    this.arm();
    return Promise.resolve();
  }

  flush(opts?: { keepalive?: boolean }): Promise<void> {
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
    this.pauseUntil = 0;
    this.consecutiveRateLimitFailures = 0;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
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
    while (this.buffer.length > MAX_EVENT_BUFFER) {
      this.buffer.pop();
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
    while (this.buffer.length > 0 && !this.disabled) {
      if (Date.now() < this.pauseUntil) {
        return;
      }
      const batch = this.buffer.splice(0, MAX_EVENT_BATCH);
      const keepalive = opts?.keepalive ?? batch.some((event) => event.keepalive);
      try {
        await this.send(batch, { keepalive });
        this.consecutiveRateLimitFailures = 0;
      } catch (error) {
        if (this.isRateLimited(error)) {
          this.buffer.unshift(...batch);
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