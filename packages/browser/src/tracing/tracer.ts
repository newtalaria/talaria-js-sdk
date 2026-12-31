import {
  logRateLimited,
  takePartialRetry,
  temporaryRefusedIndexes,
} from '@newtalaria/core';
import type { NetworkMeta } from '../replay/hooks.js';
import { networkUrlParts } from '../replay/hooks.js';
import type { ServerpodTransport } from '../transport/serverpod.js';
import { IngestError } from '../transport/ingest_error.js';
import {
  ingestSpanBatch,
  type IngestSpanParams,
  type SpanKind,
} from '../transport/spans.js';
import {
  getCurrentSpanContext,
  setCurrentSpanContext,
  type SpanContext,
} from './context.js';
import { createSpanId, createTraceId } from './ids.js';
import { headSample, shouldKeepTransaction } from './sampling.js';
import {
  NoopSpan,
  RecordingSpan,
  stringifyAttrMap,
  toIngestSpan,
  type Span,
} from './span.js';
import type { SpanStatus } from '../transport/spans.js';
import {
  rateWebVital,
  type WebVital,
} from '../integrations/web_vitals.js';

/** Server rejects more than 200 spans in one transaction. */
export const MAX_SPANS_PER_TRANSACTION = 200;
const AUTO_FLUSH_ENDED = 16;
const WEB_VITAL_SPAN = 'browser.web_vital';

interface DocumentLoad {
  traceId: string;
  spanId: string;
  sampled: boolean;
  path: string;
  startTime: Date;
  endTime?: Date;
}

export interface TracerOptions {
  transport: ServerpodTransport;
  sampleRate: number;
  resource: Record<string, string>;
  /** Merged into `resource` at flush (e.g. flag stamps). */
  getResourceExtras?: () => Record<string, string>;
  release?: string;
  userId?: string;
  getSessionId: () => string | null;
  getAnonymousId: () => string | null;
  getReplayId: () => string | null;
  onPermanentIngestError?: (error: unknown) => void;
}

export interface StartSpanOptions {
  kind?: SpanKind;
  parent?: SpanContext | null;
  attributes?: Record<string, string | number | boolean>;
  startTime?: Date;
}

export class Tracer {
  private readonly options: TracerOptions;
  private sampled = false;
  private hasError = false;
  private spanCount = 0;
  private droppedCount = 0;
  private pageload: RecordingSpan | null = null;
  private documentLoad: DocumentLoad | null = null;
  private readonly emittedVitalNames = new Set<string>();
  private readonly pendingVitals = new Map<string, WebVital>();
  private lastActivity: Date | null = null;
  private readonly ended: RecordingSpan[] = [];
  /**
   * Spans refused for a temporary reason after `ended` was cleared
   * (navigation / shutdown snapshot). A later flush still sends them.
   */
  private readonly retryEnded: RecordingSpan[] = [];
  private flushChain: Promise<void> = Promise.resolve();
  private disabled = false;

  constructor(options: TracerOptions) {
    this.options = options;
  }

  disable(): void {
    this.disabled = true;
    this.ended.length = 0;
    this.retryEnded.length = 0;
  }

  setSampleRate(sampleRate: number): void {
    this.options.sampleRate = sampleRate;
  }

  isSampled(): boolean {
    return shouldKeepTransaction(this.sampled, this.hasError);
  }

  getTraceId(): string | null {
    return getCurrentSpanContext()?.traceId ?? this.pageload?.context.traceId ?? null;
  }

  getSpanId(): string | null {
    return getCurrentSpanContext()?.spanId ?? this.pageload?.context.spanId ?? null;
  }

  getActiveContext(): SpanContext | null {
    return getCurrentSpanContext();
  }

  isTransactionOpen(): boolean {
    return !!this.pageload && !this.pageload.isEnded();
  }

  noteActivity(at = new Date()): void {
    this.lastActivity = at;
  }

  markError(): void {
    this.hasError = true;
    const ctx = getCurrentSpanContext();
    if (ctx && !ctx.sampled) {
      setCurrentSpanContext({ ...ctx, sampled: true });
    }
    if (this.pageload) {
      this.pageload.data.context = {
        ...this.pageload.data.context,
        sampled: true,
      };
      // Open roots must become error even if idle already stamped ok.
      // Ended roots stay as-is — late errors only correlate via last ids.
      if (!this.pageload.isEnded()) {
        this.pageload.setStatus('error');
      }
    }
    this.sampled = true;
    if (
      this.documentLoad &&
      this.pageload?.context.traceId === this.documentLoad.traceId
    ) {
      this.documentLoad.sampled = true;
      this.flushPendingVitals();
    }
  }

  startPageload(opts?: { name?: string; url?: string }): Span {
    if (this.disabled) {
      return new NoopSpan({
        traceId: createTraceId(),
        spanId: createSpanId(),
        sampled: false,
      });
    }
    const traceId = createTraceId();
    const spanId = createSpanId();
    this.sampled = headSample(this.options.sampleRate);
    this.hasError = false;
    this.spanCount = 0;
    this.droppedCount = 0;
    this.ended.length = 0;
    this.lastActivity = new Date();

    const ctx: SpanContext = {
      traceId,
      spanId,
      sampled: this.sampled,
    };
    setCurrentSpanContext(ctx);

    const attributes: Record<string, string | number | boolean> = {
      'talaria.transaction': 'pageload',
    };
    if (opts?.url) attributes['url.full'] = opts.url;
    if (opts?.name) attributes['url.path'] = opts.name;

    const span = this.createSpan(opts?.name || 'pageload', {
      kind: 'internal',
      parent: null,
      attributes,
      startTime: pageloadStartTime(),
      context: ctx,
    });
    this.pageload = span instanceof RecordingSpan ? span : null;
    if (this.pageload) {
      this.documentLoad = {
        traceId,
        spanId,
        sampled: this.sampled,
        path: opts?.name || '/',
        startTime: this.pageload.data.startTime,
      };
      this.emittedVitalNames.clear();
      this.pendingVitals.clear();
    }
    return span;
  }

  startSpan(name: string, opts?: StartSpanOptions): Span | null {
    const parent = opts?.parent === undefined ? getCurrentSpanContext() : opts.parent;
    if (!parent) return null;
    return this.createSpan(name, { ...opts, parent });
  }

  /**
   * Start a child span without changing the active context
   * (does not become the parent of later automatic HTTP spans).
   */
  startInactiveSpan(name: string, opts?: StartSpanOptions): Span | null {
    const parent = opts?.parent === undefined ? getCurrentSpanContext() : opts.parent;
    if (!parent) return null;
    return this.createSpan(name, { ...opts, parent });
  }

  /**
   * End the current pageload/navigation transaction and start a new one
   * for an SPA / App Router pathname change.
   */
  startNavigation(opts?: { name?: string; url?: string }): Span {
    this.endPageload();
    void this.flush();
    if (this.disabled) {
      return new NoopSpan({
        traceId: createTraceId(),
        spanId: createSpanId(),
        sampled: false,
      });
    }
    const traceId = createTraceId();
    const spanId = createSpanId();
    this.sampled = headSample(this.options.sampleRate);
    this.hasError = false;
    this.spanCount = 0;
    this.droppedCount = 0;
    this.ended.length = 0;
    this.lastActivity = new Date();
    if (this.documentLoad && !this.documentLoad.sampled) {
      this.pendingVitals.clear();
    }

    const ctx: SpanContext = {
      traceId,
      spanId,
      sampled: this.sampled,
    };
    setCurrentSpanContext(ctx);

    const attributes: Record<string, string | number | boolean> = {
      'talaria.transaction': 'navigation',
    };
    if (opts?.url) attributes['url.full'] = opts.url;
    if (opts?.name) attributes['url.path'] = opts.name;

    const span = this.createSpan(opts?.name || 'navigation', {
      kind: 'internal',
      parent: null,
      attributes,
      context: ctx,
    });
    this.pageload = span instanceof RecordingSpan ? span : null;
    return span;
  }

  recordHttpSpan(
    meta: NetworkMeta,
    opts?: { includeQuery?: boolean; pageOrigin?: string },
  ): void {
    if (this.pageload?.isEnded()) return;
    const parent = getCurrentSpanContext();
    if (!parent) return;

    const includeQuery = opts?.includeQuery ?? false;
    const parts = {
      url: meta.url,
      hostname: meta.hostname,
      pathname: meta.pathname,
      origin: meta.origin,
    };
    if (!parts.pathname && meta.url) {
      const parsed = networkUrlParts(meta.url, includeQuery, opts?.pageOrigin);
      parts.url = parsed.url;
      parts.hostname = parsed.hostname;
      parts.pathname = parsed.pathname;
      parts.origin = parsed.origin;
    }

    const method = (meta.method || 'GET').toUpperCase();
    const path = parts.pathname || '/';
    const startTime =
      typeof meta.durationMs === 'number'
        ? new Date(Date.now() - Math.max(0, meta.durationMs))
        : new Date();

    const span = this.createSpan(`${method} ${path}`, {
      kind: 'client',
      parent,
      startTime,
      attributes: httpSpanAttributes(meta, parts),
    });
    if (!span) return;

    if (meta.failureKind === 'network' || meta.failureKind === 'timeout') {
      span.setStatus('error', meta.errorMessage || meta.failureKind);
      this.markError();
    } else if (typeof meta.status === 'number' && meta.status >= 500) {
      span.setStatus('error', `HTTP ${meta.status}`);
      this.markError();
    } else if (meta.ok) {
      span.setStatus('ok');
    } else if (meta.aborted || meta.failureKind === 'abort') {
      span.setStatus('unset', 'aborted');
    } else {
      span.setStatus('unset');
    }
    span.end();
    this.noteActivity();
  }

  recordWebVital(vital: WebVital): void {
    const doc = this.documentLoad;
    if (!doc || this.disabled) return;
    if (this.emittedVitalNames.has(vital.name)) return;
    if (!doc.sampled) {
      this.pendingVitals.set(vital.name, vital);
      return;
    }
    this.emitVitalSpan(doc, vital);
  }

  private flushPendingVitals(): void {
    const doc = this.documentLoad;
    if (!doc?.sampled) return;
    for (const vital of this.pendingVitals.values()) {
      this.emitVitalSpan(doc, vital);
    }
  }

  private emitVitalSpan(doc: DocumentLoad, vital: WebVital): void {
    if (this.emittedVitalNames.has(vital.name)) return;
    this.emittedVitalNames.add(vital.name);
    this.pendingVitals.delete(vital.name);
    const stamp = doc.endTime ?? doc.startTime;
    const rating = vital.rating ?? rateWebVital(vital.name, vital.value);
    const child = this.createSpan(WEB_VITAL_SPAN, {
      kind: 'internal',
      parent: { traceId: doc.traceId, spanId: doc.spanId, sampled: true },
      context: {
        traceId: doc.traceId,
        spanId: createSpanId(),
        sampled: true,
      },
      startTime: stamp,
      attributes: {
        'browser.web_vital.name': vital.name,
        'browser.web_vital.value': vital.value,
        'browser.web_vital.delta': vital.delta ?? vital.value,
        'browser.web_vital.id': vital.id ?? `${vital.name}-${stamp.getTime()}`,
        'browser.web_vital.rating': rating,
        'browser.web_vital.navigation_type': vital.navigationType ?? 'navigate',
        'http.route': doc.path,
        'url.path': doc.path,
      },
    });
    child.end(stamp);
    void this.flush({ keepalive: true });
  }

  endPageload(endTime?: Date): void {
    if (!this.pageload || this.pageload.isEnded()) return;
    if (this.droppedCount > 0) {
      this.pageload.setAttribute('dropped_span_count', String(this.droppedCount));
    }
    if (this.pageload.data.status === 'unset' && this.isSampled() && !this.hasError) {
      this.pageload.setStatus('ok');
    }
    const start = this.pageload.data.startTime;
    let end = endTime ?? this.lastActivity ?? new Date();
    if (end.getTime() < start.getTime()) end = start;
    const ending = this.pageload;
    ending.end(end);
    if (
      this.documentLoad &&
      ending.context.traceId === this.documentLoad.traceId
    ) {
      this.documentLoad.endTime = ending.data.endTime;
    }
  }

  /**
   * Snapshot the ended spans now, then send them in order.
   *
   * Synchronous on purpose: startNavigation() resets sampling and clears
   * `ended` right after calling this, so reading it later on the async
   * chain would drop the previous navigation's spans.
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
    this.endPageload();
    await this.flush({ keepalive: false });
    setCurrentSpanContext(null);
    this.pageload = null;
    this.ended.length = 0;
    this.retryEnded.length = 0;
    this.spanCount = 0;
    this.droppedCount = 0;
  }

  private createSpan(
    name: string,
    opts: StartSpanOptions & { parent?: SpanContext | null; context?: SpanContext },
  ): Span {
    if (this.disabled) {
      return new NoopSpan(
        opts.context ?? {
          traceId: opts.parent?.traceId ?? createTraceId(),
          spanId: createSpanId(),
          sampled: false,
        },
      );
    }
    if (this.spanCount >= MAX_SPANS_PER_TRANSACTION) {
      this.droppedCount += 1;
      return new NoopSpan(
        opts.context ?? {
          traceId: opts.parent?.traceId ?? createTraceId(),
          spanId: createSpanId(),
          sampled: this.isSampled(),
        },
      );
    }

    const parent = opts.parent;
    const ctx =
      opts.context ??
      ({
        traceId: parent?.traceId ?? createTraceId(),
        spanId: createSpanId(),
        sampled: this.isSampled(),
      } satisfies SpanContext);

    this.spanCount += 1;
    const data = {
      context: ctx,
      parentSpanId: parent && parent.spanId !== ctx.spanId ? parent.spanId : undefined,
      name,
      kind: opts.kind ?? 'internal',
      startTime: opts.startTime ?? new Date(),
      status: 'unset' as SpanStatus,
      attributes: opts.attributes ? stringifyAttrMap(opts.attributes) : {},
      events: [],
      links: [],
      ended: false,
      flushed: false,
    };
    return new RecordingSpan(data, (span) => this.onSpanEnd(span));
  }

  private onSpanEnd(span: RecordingSpan): void {
    this.ended.push(span);
    if (this.ended.length >= AUTO_FLUSH_ENDED && this.isSampled()) {
      void this.flush();
    }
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

    const keepCurrent = shouldKeepTransaction(this.sampled, this.hasError);
    const keepDocument = this.documentLoad?.sampled === true;
    if (keepCurrent || keepDocument) {
      for (const span of this.ended) {
        if (!span.isEnded() || span.data.flushed || seen.has(span)) continue;
        if (span.data.name === WEB_VITAL_SPAN) {
          if (!keepDocument) continue;
        } else if (!keepCurrent) {
          continue;
        }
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
      userId: this.options.userId,
      anonymousId: this.options.getAnonymousId() ?? undefined,
      sessionId: this.options.getSessionId() ?? undefined,
      replayId: this.options.getReplayId() ?? undefined,
    };

    const payload: IngestSpanParams[] = ready.map((span) => {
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
    const { ready, payload } = batch;
    try {
      const body = await ingestSpanBatch(this.options.transport, payload, {
        keepalive: opts?.keepalive,
      });
      // Spans refused for a temporary reason inside a 200 are sent again on
      // a later flush (at most MAX_PARTIAL_RETRIES times per span).
      const refused = temporaryRefusedIndexes(body, ready.length);
      if (refused) {
        for (const index of refused) {
          const span = ready[index]!;
          if (takePartialRetry(span)) {
            span.data.flushed = false;
            if (!this.disabled && !this.retryEnded.includes(span)) {
              this.retryEnded.push(span);
            }
          }
        }
      }
    } catch (error) {
      for (const span of ready) span.data.flushed = false;
      logRateLimited('@newtalaria/browser:v1/spans failed', '@newtalaria/browser: v1/spans failed', error);
      if (IngestError.fromUnknown(error).isPermanent) {
        this.disabled = true;
        this.ended.length = 0;
        console.warn(
          '@newtalaria/browser: span ingest disabled after permanent client error',
          error,
        );
        this.options.onPermanentIngestError?.(error);
      }
    }
  }
}

interface PendingSpanBatch {
  ready: RecordingSpan[];
  payload: IngestSpanParams[];
}

function pageloadStartTime(): Date {
  if (typeof performance === 'undefined') return new Date();
  const origin =
    typeof performance.timeOrigin === 'number' ? performance.timeOrigin : Date.now();
  try {
    const entries = performance.getEntriesByType?.('navigation');
    const nav = entries?.[0] as { startTime?: number } | undefined;
    if (nav && typeof nav.startTime === 'number') {
      return new Date(origin + nav.startTime);
    }
  } catch {
    // ignore
  }
  return new Date(origin);
}

function httpSpanAttributes(
  meta: NetworkMeta,
  parts: { url?: string; hostname?: string; pathname?: string; origin?: string },
): Record<string, string | number | boolean> {
  const attrs: Record<string, string | number | boolean> = {
    'http.request.method': (meta.method || 'GET').toUpperCase(),
  };
  if (parts.url) attrs['url.full'] = parts.url;
  if (parts.pathname) attrs['url.path'] = parts.pathname;
  if (parts.hostname) attrs['server.address'] = parts.hostname;
  if (typeof meta.status === 'number' && meta.status > 0) {
    attrs['http.response.status_code'] = meta.status;
  }
  if (meta.failureKind) attrs['error.type'] = meta.failureKind;
  return attrs;
}

