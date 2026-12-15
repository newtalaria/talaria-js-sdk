import type { CoreInitOptions } from '@newtalaria/core';

export interface TalariaNodeInitOptions extends CoreInitOptions {
  /** Disable process `uncaughtException` / `unhandledRejection` handlers. */
  disableDefaultIntegrations?: boolean;
  /**
   * Extra URL substrings that must never be traced (Talaria ingest URLs are
   * always skipped).
   */
  failedRequestIgnoreUrls?: string[];
  /** Service name written on span `resource`. Default `node`. */
  serviceName?: string;
  /** Longest `flush()` / `close()` waits for sends, in ms. Default 2000. */
  flushTimeoutMs?: number;
  /** Abort a single ingest request after this many ms. Default 10000. */
  requestTimeoutMs?: number;
}

export type CheckInStatus = 'in_progress' | 'ok' | 'error';

/** Monitor schedule sent with a check-in; it upserts the monitor. */
export interface CheckInSchedule {
  crontab?: string;
  timezone?: string;
  intervalSeconds?: number;
  marginSeconds?: number;
  maxRuntimeSeconds?: number;
  durationSeconds?: number;
  runId?: string;
  logTail?: string;
}
