import {
  logRateLimited,
  takePartialRetry,
  temporaryRefusedIndexes,
} from '@newtalaria/core';
import {
  createSpanId,
  createTraceId,
  getCurrentSpanContext,
  headSample,
  ingestSpanBatch,
  IngestError,
  NoopSpan,
  RecordingSpan,
  setCurrentSpanContext,
  shouldKeepTransaction,
  stringifyAttrMap,
  toIngestSpan,
  type ServerpodTransport,
  type Span,
  type SpanContext,
  type SpanKind,
  type SpanStatus,
} from '@newtalaria/core';

export interface NodeTracerOptions {
  transport: ServerpodTransport;
  sampleRate: number;
  resource: Record<string, string>;
  /** Merged into `resource` at flush (e.g. flag stamps). */
  getResourceExtras?: () => Record<string, string>;
  release?: string;
  getUserId: () => string | undefined;
  getSessionId: () => string | null;
  getAnonymousId: () => string | null;
  onPermanentIngestError?: (error: unknown) => void;
}

export interface StartSpanOptions {
  kind?: SpanKind;
  parent?: SpanContext | null;
  attributes?: Record<string, string | number | boolean>;
  startTime?: Date;
}

interface PendingSpanBatch {
  ready: RecordingSpan[];
  payload: ReturnType<typeof toIngestSpan>[];
}

const MAX_SPANS = 200;
const MAX_SQL_SPANS = 168;
const RESERVED_NON_SQL = 32;
const SLOW_QUERY_MS = 200;

export class NodeTracer {
  private readonly options: NodeTracerOptions;
  private sampled = false;
  private hasError = false;
  private spanCount = 0;
  private sqlCount = 0;
  private droppedCount = 0;
  private recordQuerySpans = true;
  private readonly queryGroups = new Map<string, RecordingSpan>();
  private root: RecordingSpan | null = null;
  private readonly ended: RecordingSpan[] = [];
  /**
   * Spans refused for a temporary reason after `ended` was cleared
   * (request reset / next transaction). A later flush still sends them.
   */
  private readonly retryEnded: RecordingSpan[] = [];
  private flushChain: Promise<void> = Promise.resolve();
  private disabled = false;

  constructor(options: NodeTracerOptions) {
    this.options = options;
  }

  disable(): void {
    this.disabled = true;
    this.ended.length = 0;
    this.retryEnded.length = 0;
  }

  isSampled(): boolean {
    return shouldKeepTransaction(this.sampled, this.hasError);
  }

  getTraceId(): string | null {
    return getCurrentSpanContext()?.traceId ?? this.root?.context.traceId ?? null;
  }

  getSpanId(): string | null {
    return getCurrentSpanContext()?.spanId ?? this.root?.context.spanId ?? null;
  }

  get recordsQuerySpans(): boolean {
    return this.recordQuerySpans;
  }

  setRecordQuerySpans(record: boolean): void {
    this.recordQuerySpans = record;
  }

  async withoutQuerySpans<T>(fn: () => T | Promise<T>): Promise<T> {
    const previous = this.recordQuerySpans;
    this.recordQuerySpans = false;
    try {
      return await fn();
    } finally {
      this.recordQuerySpans = previous;
    }
  }

  markError(): void {
    this.hasError = true;
    this.sampled = true;
    const ctx = getCurrentSpanContext();
    if (ctx && !ctx.sampled) setCurrentSpanContext({ ...ctx, sampled: true });
  }

  startTransaction(
    name: string,
    opts?: StartSpanOptions & { parent?: SpanContext | null },
  ): Span {
    this.endRoot();
    if (this.ended.length > 0) void this.flush();
    const parent = opts?.parent ?? null;
    const traceId = parent?.traceId ?? createTraceId();
    const spanId = createSpanId();
    this.sampled = parent?.sampled ?? headSample(this.options.sampleRate);
    this.hasError = false;
    this.spanCount = 0;
    this.sqlCount = 0;
    this.droppedCount = 0;
    this.queryGroups.clear();
    this.ended.length = 0;
    const ctx: SpanContext = { traceId, spanId, sampled: this.sampled };
    setCurrentSpanContext(ctx);
    const span = this.createSpan(name, { ...opts, parent, context: ctx });
    this.root = span instanceof RecordingSpan ? span : null;
    return span;
  }

  startSpan(name: string, opts?: StartSpanOptions): Span | null {
    const parent = opts?.parent === undefined ? getCurrentSpanContext() : opts.parent;
    if (!parent) return null;
    return this.createSpan(name, { ...opts, parent });
  }

  startInactiveSpan(name: string, opts?: StartSpanOptions): Span | null {
    return this.startSpan(name, opts);
  }

  endRoot(): void {
    if (!this.root || this.root.isEnded()) return;
    if (this.droppedCount > 0) {
      this.root.setAttribute('dropped_span_count', String(this.droppedCount));
    }
    if (this.root.data.status === 'unset' && this.isSampled() && !this.hasError) {
      this.root.setStatus('ok');
    }
    this.root.end();
    this.recordQuerySpans = true;
  }

  resetRequestState(): void {
    this.endRoot();
    void this.flush();
    setCurrentSpanContext(null);
    this.root = null;
    this.ended.length = 0;
    this.spanCount = 0;
    this.sqlCount = 0;
    this.droppedCount = 0;
    this.queryGroups.clear();
    this.recordQuerySpans = true;
  }

  /**
   * Snapshot the ended spans now, then send them in order.
   *
   * The snapshot is synchronous on purpose: resetRequestState() and
   * startTransaction() clear per-request state right after calling this, so
   * reading `ended` later on the async chain would find it empty and drop
   * the request's spans.
   */
  flush(opts?: { keepalive?: boolean }): Promise<void> {
    const batch = this.takeReadyBatch();
    this.flushChain = this.flushChain.then(
      () => this.send(batch, opts),
      () => this.send(batch, opts),
    );
    return this.flushChain;
  }

  async shutdown(): Promise<void> {
    this.endRoot();
    await this.flush();
    setCurrentSpanContext(null);
  }

  private createSpan(
    name: string,
    opts: StartSpanOptions & { parent?: SpanContext | null; context?: SpanContext },
  ): Span {
    const parent = opts.parent;
    const attributes = opts.attributes ? stringifyAttrMap(opts.attributes) : {};
    const queryText = attributes['db.query.text'];
    const isQuery = typeof queryText === 'string' && queryText.length > 0;
    const isRoot = !parent;
    if (this.disabled || (!isRoot && isQuery && !this.recordQuerySpans)) {
      return new NoopSpan(
        opts.context ?? {
          traceId: parent?.traceId ?? createTraceId(),
          spanId: createSpanId(),
          sampled: false,
        },
      );
    }
    if (!isRoot && !isQuery && this.spanCount >= MAX_SPANS) {
      this.droppedCount += 1;
      return new NoopSpan(
        opts.context ?? {
          traceId: parent?.traceId ?? createTraceId(),
          spanId: createSpanId(),
          sampled: false,
        },
      );
    }
    const ctx =
      opts.context ??
      ({
        traceId: parent?.traceId ?? createTraceId(),
        spanId: createSpanId(),
        sampled: this.isSampled(),
      } satisfies SpanContext);
    if (!isQuery) {
      this.spanCount += 1;
    }
    return new RecordingSpan(
      {
        context: ctx,
        parentSpanId: parent && parent.spanId !== ctx.spanId ? parent.spanId : undefined,
        name,
        kind: opts.kind ?? 'internal',
        startTime: opts.startTime ?? new Date(),
        status: 'unset' as SpanStatus,
        attributes,
        events: [],
        links: [],
        ended: false,
        flushed: false,
      },
      (span) => {
        this.onSpanEnd(span, isQuery);
      },
    );
  }

  private onSpanEnd(span: RecordingSpan, isQuery: boolean): void {
    if (!isQuery) {
      this.ended.push(span);
      return;
    }
    const text = span.data.attributes['db.query.text'] ?? '';
    const duration = spanDurationMs(span);
    const failed = span.data.status === 'error';
    const key = `${span.data.parentSpanId ?? ''}\0${text}`;
    const group = this.queryGroups.get(key);
    if (!failed && duration < SLOW_QUERY_MS && group && !group.data.flushed) {
      absorbQuery(group, span, duration);
      return;
    }
    if (!this.canAdmitSql()) {
      this.droppedCount += 1;
      return;
    }
    this.spanCount += 1;
    this.sqlCount += 1;
    if (!failed && duration < SLOW_QUERY_MS && text) {
      this.queryGroups.set(key, span);
    }
    this.ended.push(span);
  }

  private canAdmitSql(): boolean {
    if (this.sqlCount >= MAX_SQL_SPANS || this.spanCount >= MAX_SPANS) return false;
    const nonSql = this.spanCount - this.sqlCount;
    const reserve = Math.max(0, RESERVED_NON_SQL - nonSql);
    return this.spanCount + reserve < MAX_SPANS;
  }

  private takeReadyBatch(): PendingSpanBatch | null {
    if (this.disabled) {
      this.ended.length = 0;
      this.retryEnded.length = 0;
      return null;
    }
    const ready: RecordingSpan[] = [];
    const seen = new Set<RecordingSpan>();
    for (const span of this.retryEnded) {
      if (!span.isEnded() || span.data.flushed || seen.has(span)) continue;
      seen.add(span);
      ready.push(span);
    }
    this.retryEnded.length = 0;
    if (shouldKeepTransaction(this.sampled, this.hasError)) {
      for (const span of this.ended) {
        if (!span.isEnded() || span.data.flushed || seen.has(span)) continue;
        seen.add(span);
        ready.push(span);
      }
    }
    if (ready.length === 0) return null;
    const extras = {
      resource: {
        ...this.options.resource,
        ...(this.options.getResourceExtras?.() ?? {}),
      },
      release: this.options.release,
      userId: this.options.getUserId(),
      anonymousId: this.options.getAnonymousId() ?? undefined,
      sessionId: this.options.getSessionId() ?? undefined,
    };
    const payload = ready.map((span) => {
      span.data.flushed = true;
      return toIngestSpan(span.data, extras);
    });
    return { ready, payload };
  }

  private async send(
    batch: PendingSpanBatch | null,
    opts?: { keepalive?: boolean },
  ): Promise<void> {
    if (!batch || this.disabled) return;
    try {
      const body = await ingestSpanBatch(this.options.transport, batch.payload, opts);
      // Spans refused for a temporary reason inside a 200 are sent again on
      // a later flush (at most MAX_PARTIAL_RETRIES times per span).
      const refused = temporaryRefusedIndexes(body, batch.ready.length);
      if (refused) {
        for (const index of refused) {
          const span = batch.ready[index]!;
          if (takePartialRetry(span)) {
            span.data.flushed = false;
            if (!this.disabled && !this.retryEnded.includes(span)) {
              this.retryEnded.push(span);
            }
          }
        }
      }
    } catch (error) {
      // Spans still in `ended` are retried on the next flush; spans from a
      // request that was already reset are dropped (bounded, never re-queued).
      for (const span of batch.ready) span.data.flushed = false;
      logRateLimited('@newtalaria/node:POST /v1/spans failed', '@newtalaria/node: POST /v1/spans failed', error);
      if (IngestError.fromUnknown(error).isPermanent) {
        this.disabled = true;
        this.options.onPermanentIngestError?.(error);
      }
    }
  }
}

function spanDurationMs(span: RecordingSpan): number {
  const end = span.data.endTime ?? span.data.startTime;
  return Math.max(0, end.getTime() - span.data.startTime.getTime());
}

function absorbQuery(group: RecordingSpan, execution: RecordingSpan, extraMs: number): void {
  const own = spanDurationMs(group);
  const count = Number(group.data.attributes['db.query.count'] ?? '1') || 1;
  const sum =
    group.data.attributes['db.query.duration_sum_ms'] != null
      ? Number(group.data.attributes['db.query.duration_sum_ms'])
      : own;
  group.setAttribute('db.query.count', String(count + 1));
  group.setAttribute('db.query.duration_sum_ms', formatMs(sum + extraMs));
  if (extraMs > own && execution.data.endTime) {
    group.data.startTime = execution.data.startTime;
    group.data.endTime = execution.data.endTime;
  }
}

function formatMs(ms: number): string {
  const rounded = Math.round(ms * 1000) / 1000;
  if (Math.abs(rounded - Math.round(rounded)) < 0.0005) return String(Math.round(rounded));
  return String(rounded);
}
