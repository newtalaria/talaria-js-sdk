import { TalariaNodeClient } from './client.js';
import type { CaptureContext, SeverityLevel, UserContext } from '@newtalaria/core';
import type { TalariaNodeInitOptions } from './types.js';

const client = new TalariaNodeClient();

/** HTTP-free facade so Next.js server wrappers do not pull `node:http`. */
export const Talaria = {
  /** Never throws. A missing or invalid key leaves Talaria disabled (one warning). */
  init(options: TalariaNodeInitOptions): void {
    client.init(options);
  },
  /** False before init, after a failed init (bad key or option), and after close. */
  isEnabled(): boolean {
    return client.isEnabled();
  },
  captureException(error: unknown, context?: CaptureContext): Promise<void> {
    return client.captureException(error, context);
  },
  captureMessage(
    message: string,
    level?: SeverityLevel,
    context?: CaptureContext,
  ): Promise<void> {
    return client.captureMessage(message, level, context);
  },
  setUser(user: UserContext | null): void {
    client.setUser(user);
  },
  setExtra(key: string, value: unknown): void {
    client.setExtra(key, value);
  },
  setContext(name: string, context: Record<string, unknown> | null): void {
    client.setContext(name, context);
  },
  addBreadcrumb: client.addBreadcrumb.bind(client),
  startSpan: client.startSpan.bind(client),
  startInactiveSpan: client.startInactiveSpan.bind(client),
  startTransaction: client.startTransaction.bind(client),
  checkIn: client.checkIn.bind(client),
  withMonitor: client.withMonitor.bind(client),
  setRecordQuerySpans: client.setRecordQuerySpans.bind(client),
  withoutQuerySpans: client.withoutQuerySpans.bind(client),
  resetRequestState(): void {
    client.resetRequestState();
  },
  getTraceId(): string | null {
    return client.getTraceId();
  },
  getSpanId(): string | null {
    return client.getSpanId();
  },
  get analytics() {
    return client.analytics;
  },
  get flags() {
    return client.flags;
  },
  flush(timeoutMs?: number): Promise<void> {
    return client.flush(timeoutMs);
  },
  close(): Promise<void> {
    return client.close();
  },
};

export function getNodeClient(): TalariaNodeClient {
  return client;
}

export { TalariaNodeClient } from './client.js';
export type { CheckInSchedule, CheckInStatus, TalariaNodeInitOptions } from './types.js';
export {
  ingestEventBatch,
  ingestSpanBatch,
  ingestAnalyticsEventBatch,
  parseTraceparent,
  formatTraceparent,
  isTracingEnabled,
  TalariaFlags,
  evaluateFlags,
  FEATURE_FLAG_CALLED,
} from '@newtalaria/core';
export type {
  Breadcrumb,
  CaptureContext,
  SeverityLevel,
  Span,
  UserContext,
  AnalyticsCallOptions,
  AnalyticsEventKind,
  IngestAnalyticsEventParams,
  FlagEvaluationResult,
  EvaluateFlagsInput,
} from '@newtalaria/core';

export default Talaria;
