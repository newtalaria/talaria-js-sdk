import type { CaptureContext, CoreInitOptions } from '@newtalaria/core';

export interface TalariaNodeInitOptions extends CoreInitOptions {
  /** Disable process `uncaughtException` / `unhandledRejection` handlers. */
  disableDefaultIntegrations?: boolean;
  /**
   * Extra URL substrings that must never be traced (Talaria ingest URLs are
   * always skipped).
   */
  failedRequestIgnoreUrls?: string[];
  /** `service.name` on spans. Falls back to `TALARIA_SERVICE_NAME`, `OTEL_SERVICE_NAME`, then `node`. */
  serviceName?: string;
  /** `service.version` on events, analytics and spans. Falls back to `TALARIA_SERVICE_VERSION`, then the release. */
  serviceVersion?: string;
  /** Longest `flush()` / `close()` waits for sends, in ms. Default 2000. */
  flushTimeoutMs?: number;
  /** Abort a single ingest request after this many ms. Default 10000. */
  requestTimeoutMs?: number;
}

/** Severity-named shortcuts over `captureMessage` (C05). */
export interface NodeLogger {
  debug(message: string, context?: CaptureContext): Promise<void>;
  info(message: string, context?: CaptureContext): Promise<void>;
  warning(message: string, context?: CaptureContext): Promise<void>;
  error(message: string, context?: CaptureContext): Promise<void>;
  fatal(message: string, context?: CaptureContext): Promise<void>;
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
