import { errorMessage, logRateLimited, normalizeServiceField, setScrubFields, warnDisabledOnce } from '@newtalaria/core';
import {
  AnalyticsFacade,
  createMemoryStorage,
  disabledSignal,
  documentIsFresh,
  EventIngestQueue,
  fetchSdkConfig,
  IdentityStore,
  IngestError,
  mergeTags,
  BreadcrumbBuffer,
  normalizeBreadcrumb,
  normalizeSeverity,
  readPolicyCache,
  Scope,
  ServerpodTransport,
  severityAtLeast,
  TalariaFlags,
  tombstoneFromError,
  tombstoneIsQuiet,
  writePolicyCache,
  assertServerCredential,
  resolveIngestUrl,
  resolveReleaseIdentity,
  type Breadcrumb,
  type CaptureContext,
  type SdkConfigDocument,
  type SdkPolicyStorage,
  type SeverityLevel,
  type Span,
  type UserContext,
  NoopSpan,
} from '@newtalaria/core';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { SDK_NAME, SDK_VERSION } from './sdk_meta.js';
import { readModelErrorStamp } from './model_http.js';
import { NodeTracer } from './tracer.js';
import type { CheckInSchedule, CheckInStatus, TalariaNodeInitOptions } from './types.js';

const PLATFORM = 'node';
const LOG_LABEL = '@newtalaria/node';

function rawKey(raw: unknown): string | undefined {
  try {
    const key = (raw as { apiKey?: unknown } | null | undefined)?.apiKey;
    return typeof key === 'string' ? key : undefined;
  } catch {
    return undefined;
  }
}

/** Throws on a missing key or bad options. `init` catches it (D19). */
function readApiKey(raw: TalariaNodeInitOptions): string {
  if (!raw || typeof raw !== 'object') throw new Error('init options must be an object');
  if (raw.apiKey !== undefined && raw.apiKey !== null && typeof raw.apiKey !== 'string') {
    throw new Error('`apiKey` must be a string');
  }
  const env = typeof process !== 'undefined' ? process.env : {};
  const apiKey = (raw.apiKey || env.TALARIA_API_KEY || '').trim();
  if (!apiKey) throw new Error('no API key (pass `apiKey` or set TALARIA_API_KEY)');
  return apiKey;
}

export class TalariaNodeClient {
  private options: (TalariaNodeInitOptions & {
    apiKey: string;
    baseUrl: string;
    minLevel: SeverityLevel;
    tracingEnabled: boolean;
    tracesSampleRate: number;
    sampleRate: number;
    releaseRefKind?: 'branch' | 'tag';
    disableDefaultIntegrations: boolean;
    remoteConfig: boolean;
  }) | null = null;
  private transport: ServerpodTransport | null = null;
  private tracer: NodeTracer | null = null;
  private readonly scope = new Scope();
  private eventQueue: EventIngestQueue | null = null;
  private sessionId: string | null = null;
  private identity: IdentityStore | null = null;
  private analyticsFacade: AnalyticsFacade | null = null;
  private flagsClient: TalariaFlags | null = null;
  private ingestDisabled = false;
  private enableFlags = false;
  private teardowns: Array<() => void> = [];
  /** Set when init disabled Talaria (bad key or option). */
  private disabledReason: string | null = null;
  private breadcrumbs = new BreadcrumbBuffer();

  /**
   * Never throws (D19). A missing or invalid key, a bad option, or any other
   * init fault leaves a disabled client: no network, no process handlers, and
   * every public method is a no-op. One warning per process.
   */
  init(raw: TalariaNodeInitOptions): void {
    if (this.options) {
      console.warn('@newtalaria/node: already initialized');
      return;
    }
    let apiKey = '';
    try {
      apiKey = readApiKey(raw);
      this.start(raw, apiKey);
      this.disabledReason = null;
    } catch (error) {
      this.abandonInit();
      this.disabledReason = errorMessage(error);
      warnDisabledOnce(LOG_LABEL, this.disabledReason, apiKey || rawKey(raw));
    }
  }

  /** True after a successful `init` and until `close`. */
  isEnabled(): boolean {
    return this.options !== null && !this.ingestDisabled;
  }

  /** Why init left Talaria disabled, or null. */
  getDisabledReason(): string | null {
    return this.disabledReason;
  }

  /** Undo a half-finished `init`. Never throws. */
  private abandonInit(): void {
    for (const undo of this.teardowns.splice(0).reverse()) {
      try {
        undo();
      } catch {
        /* ignore */
      }
    }
    try {
      this.flagsClient?.close();
    } catch {
      /* ignore */
    }
    this.options = null;
    this.transport = null;
    this.eventQueue = null;
    this.tracer = null;
    this.flagsClient = null;
    this.analyticsFacade = null;
    this.identity = null;
    this.sessionId = null;
  }

  private start(raw: TalariaNodeInitOptions, apiKey: string): void {
    assertServerCredential(apiKey);
    const baseUrl = resolveIngestUrl({
      apiKey,
      url: raw.url || process.env.TALARIA_URL,
    });
    const identity = resolveReleaseIdentity({
      release: raw.release,
      commitSha: raw.commitSha,
      env: process.env,
    });
    // N3: Read OTEL_* vars with precedence: code > TALARIA_* > OTEL_* > default
    const serviceName =
      normalizeServiceField(raw.serviceName) ||
      normalizeServiceField(process.env.TALARIA_SERVICE_NAME) ||
      normalizeServiceField(process.env.OTEL_SERVICE_NAME) ||
      'node';
    const serviceVersion =
      normalizeServiceField(raw.serviceVersion) ||
      normalizeServiceField(process.env.TALARIA_SERVICE_VERSION) ||
      normalizeServiceField(identity.release);
    setScrubFields(raw.scrubFields);

    this.options = {
      ...raw,
      apiKey,
      baseUrl,
      serviceName,
      serviceVersion,
      release: identity.release,
      commitSha: identity.commitSha,
      releaseRefKind: identity.releaseRefKind,
      minLevel: raw.minLevel ?? 'debug',
      tracingEnabled: false,
      tracesSampleRate: 0,
      sampleRate: 1,
      remoteConfig: raw.remoteConfig !== false,
      disableDefaultIntegrations: raw.disableDefaultIntegrations === true,
    };
    this.transport = new ServerpodTransport({
      baseUrl,
      apiKey,
      requestTimeoutMs: this.options.requestTimeoutMs ?? 10_000,
    });
    this.eventQueue = EventIngestQueue.forTransport(this.transport, (error) => {
      logRateLimited('@newtalaria/node:event ingest failed', '@newtalaria/node: event ingest failed', error);
      if (IngestError.fromUnknown(error).isPermanent) {
        this.disable(error, 'events');
      }
    }, {
      sdkVersion: SDK_VERSION,
      service: () => ({
        serviceName: this.options?.serviceName,
        serviceVersion: this.options?.serviceVersion,
      }),
    });
    const flushQueuedEvents = () => {
      void this.eventQueue?.flush();
    };
    process.on('beforeExit', flushQueuedEvents);
    this.teardowns.push(() => process.off('beforeExit', flushQueuedEvents));
    this.identity = new IdentityStore(createMemoryStorage(), {
      initialAnonymousId: raw.anonymousId,
    });
    this.sessionId = this.identity.touchSession();
    this.analyticsFacade = this.createAnalyticsFacade();
    this.flagsClient = this.createFlagsClient();
    this.enableFlags = false;
    if (raw.userId) this.scope.setUser({ id: raw.userId });
    if (raw.tags) this.scope.setTags(raw.tags);

    if (!this.options.disableDefaultIntegrations) {
      this.installProcessHandlers();
    }
    this.bootstrapPolicy();
  }

  applySdkConfig(document: SdkConfigDocument): void {
    if (!this.options || !this.transport || document.schemaVersion !== 1) return;
    if (document.unchanged) return;
    if (document.active === false) {
      this.ingestDisabled = true;
      this.enableFlags = false;
      this.eventQueue?.disable();
      this.tracer?.disable();
      this.analyticsFacade?.disable();
      this.flagsClient?.onPolicyUpdated();
      return;
    }
    const eventsRate = document.events?.sampleRate;
    this.options.sampleRate =
      eventsRate === null || eventsRate === undefined ? 1 : Math.min(1, Math.max(0, eventsRate));
    const tracingOn = Boolean(document.tracing?.enabled);
    this.options.tracingEnabled = tracingOn;
    this.options.tracesSampleRate = tracingOn
      ? Math.min(1, Math.max(0, document.tracing?.tracesSampleRate ?? 0))
      : 0;
    this.enableFlags = Boolean(document.flags?.enabled);
    if (tracingOn && !this.tracer) {
      // N3: Build resource with OTEL_RESOURCE_ATTRIBUTES support
      const resource: Record<string, string> = {
        'service.name': this.options.serviceName || 'node',
        'telemetry.sdk.name': SDK_NAME,
        'telemetry.sdk.version': SDK_VERSION,
      };
      if (this.options.serviceVersion) resource['service.version'] = this.options.serviceVersion;
      
      // Parse OTEL_RESOURCE_ATTRIBUTES (k1=v1,k2=v2 format)
      const otelAttrs = process.env.OTEL_RESOURCE_ATTRIBUTES;
      if (otelAttrs) {
        const pairs = otelAttrs.split(',');
        for (const pair of pairs) {
          const eq = pair.indexOf('=');
          if (eq > 0) {
            const key = pair.slice(0, eq).trim();
            const value = pair.slice(eq + 1).trim();
            if (key && value && !resource[key]) {
              resource[key] = value;
            }
          }
        }
      }
      
      this.tracer = new NodeTracer({
        transport: this.transport,
        sampleRate: this.options.tracesSampleRate,
        resource,
        getResourceExtras: () => this.flagsClient?.stampTags() ?? {},
        release: this.options.release,
        getUserId: () => this.scope.getUserId(),
        getSessionId: () => this.sessionId,
        getAnonymousId: () => this.identity?.getAnonymousId() ?? null,
        onPermanentIngestError: (error) => this.disable(error, 'spans'),
      });
      this.notifyTracerReady();
    } else if (!tracingOn) {
      this.tracer?.disable();
    }
    if (document.analytics?.enabled) this.analyticsFacade?.optIn();
    else this.analyticsFacade?.disable();
    const ttlSeconds = Math.min(
      3600,
      Math.max(60, Math.floor(document.ttlSeconds ?? 300)),
    );
    this.flagsClient?.onPolicyUpdated({ pollIntervalMs: ttlSeconds * 1000 });
    this.transport?.blockGate.applyFromDocument(document.ingestBlock);
  }

  private bootstrapPolicy(): void {
    if (!this.options || !this.transport || !this.options.remoteConfig) return;
    const storage = nodePolicyStorage();
    const now = Date.now();
    const cached = readPolicyCache(storage, this.options.apiKey);
    if (cached && tombstoneIsQuiet(cached, now)) {
      this.ingestDisabled = true;
      this.eventQueue?.disable();
      this.transport.blockGate.markPolicyChecked();
      return;
    }
    if (cached?.kind === 'document' && cached.document) {
      this.applySdkConfig(cached.document);
      if (documentIsFresh(cached, now)) {
        this.transport.blockGate.markPolicyChecked();
        return;
      }
    }
    this.transport.blockGate.beginPolicyCheck();
    void fetchSdkConfig(this.transport, {
      sdkName: SDK_NAME,
      sdkVersion: SDK_VERSION,
      platform: 'node',
      revision: cached?.document?.revision,
    })
      .then((document) => {
        if (!this.options) return;
        if (!document.unchanged) this.applySdkConfig(document);
        const stored = document.unchanged && cached?.document ? cached.document : document;
        writePolicyCache(storage, this.options.apiKey, {
          kind: 'document',
          fetchedAt: Date.now(),
          document: stored,
        });
      })
      .catch((error: unknown) => {
        const tombstone = tombstoneFromError(error, Date.now());
        if (!tombstone || !this.options) return;
        writePolicyCache(storage, this.options.apiKey, tombstone);
        this.ingestDisabled = true;
        this.eventQueue?.disable();
      })
      .catch((error: unknown) => {
        logRateLimited(`${LOG_LABEL}:policy`, '@newtalaria/node: sdk-config failed (ignored)', error);
      })
      .finally(() => {
        this.transport?.blockGate.markPolicyChecked();
      });
  }

  setUser(user: UserContext | null): void {
    this.scope.setUser(user);
    void this.flagsClient?.setContext({ userId: user?.id ?? null });
  }

  setExtra(key: string, value: unknown): void {
    this.scope.setExtra(key, value);
  }

  setContext(name: string, context: Record<string, unknown> | null): void {
    this.scope.setContext(name, context);
  }

  get analytics(): AnalyticsFacade {
    if (!this.analyticsFacade) {
      this.analyticsFacade = this.createAnalyticsFacade();
      // Before init or after a failed init: a kill-switched no-op facade.
      if (!this.options) this.analyticsFacade.disable();
    }
    return this.analyticsFacade;
  }

  get flags(): TalariaFlags {
    if (!this.flagsClient) {
      this.flagsClient = this.createFlagsClient();
    }
    return this.flagsClient;
  }

  private createAnalyticsFacade(): AnalyticsFacade {
    return new AnalyticsFacade({
      getTransport: () => this.transport,
      getIdentity: () => this.identity,
      getUserId: () => this.scope.getUserId(),
      setUser: (user) => this.setUser(user),
      getReplayId: () => null,
      getTraceId: () => this.getTraceId(),
      getSpanId: () => this.getSpanId(),
      getPlatform: () => PLATFORM,
      getRelease: () => this.options?.release,
      getService: () => ({
        serviceName: this.options?.serviceName,
        serviceVersion: this.options?.serviceVersion,
      }),
      getPageContext: () => ({}),
      getExtraProperties: () => this.flagsClient?.stampTags(),
      mapScreenToPage: false,
      requireIdentityOnTrack: true,
      logLabel: '@newtalaria/node',
      onPermanentError: (error) => this.disable(error, 'analytics'),
    });
  }

  /** Before init or after a failed init this is a disabled no-op client. */
  private createFlagsClient(): TalariaFlags {
    return new TalariaFlags({
      apiKey: this.options?.apiKey ?? '',
      identity: this.identity ?? new IdentityStore(createMemoryStorage()),
      storage: createMemoryStorage(),
      getTransport: () => this.transport,
      isEnabled: () => this.enableFlags,
      getUserId: () => this.scope.getUserId(),
      analytics: this.analyticsFacade,
      logLabel: '@newtalaria/node',
    });
  }

  addBreadcrumb(crumb: Partial<Breadcrumb> & { type?: string; message?: string }): void {
    if (!this.options) return;
    this.breadcrumbs.add(normalizeBreadcrumb(crumb));
  }

  /** Never null: a disabled client (bad key, tracing off) returns a no-op span. */
  startSpan(name: string, opts?: Parameters<NodeTracer['startSpan']>[1]): Span {
    return this.tracer?.startSpan(name, opts) ?? noopSpan();
  }

  startInactiveSpan(name: string, opts?: Parameters<NodeTracer['startInactiveSpan']>[1]): Span {
    return this.tracer?.startInactiveSpan(name, opts) ?? noopSpan();
  }

  startTransaction(name: string, opts?: Parameters<NodeTracer['startTransaction']>[1]): Span {
    return this.tracer?.startTransaction(name, opts) ?? noopSpan();
  }

  /**
   * Job check-in: `POST /v1/monitors/{slug}/check-ins` with the secret key.
   * A schedule upserts the monitor; the environment comes from the key.
   * Never throws; resolves false when nothing was recorded.
   */
  async checkIn(slug: string, status: CheckInStatus = 'ok', schedule: CheckInSchedule = {}): Promise<boolean> {
    try {
      if (!this.transport || !this.isEnabled() || !slug) return false;
      const body: Record<string, unknown> = { status };
      for (const [key, value] of Object.entries(schedule)) {
        if (value !== undefined && value !== null && value !== '') body[key] = value;
      }
      await this.transport.call('v1/monitors/' + encodeURIComponent(slug), 'check-ins', body);
      return true;
    } catch (error) {
      logRateLimited(LOG_LABEL + ':checkin', '@newtalaria/node: check-in failed (ignored)', error);
      return false;
    }
  }

  /** Run `job`, then check in ok or error with its duration. The job's own error is rethrown. */
  async withMonitor<T>(slug: string, job: () => Promise<T> | T, schedule: CheckInSchedule = {}): Promise<T> {
    const started = Date.now();
    try {
      const result = await job();
      await this.checkIn(slug, 'ok', { ...schedule, durationSeconds: (Date.now() - started) / 1000 });
      return result;
    } catch (error) {
      await this.checkIn(slug, 'error', { ...schedule, durationSeconds: (Date.now() - started) / 1000 });
      throw error;
    }
  }

  get recordsQuerySpans(): boolean {
    return this.tracer?.recordsQuerySpans ?? true;
  }

  setRecordQuerySpans(record: boolean): void {
    this.tracer?.setRecordQuerySpans(record);
  }

  withoutQuerySpans<T>(fn: () => T | Promise<T>): Promise<T> {
    if (!this.tracer) return Promise.resolve(fn());
    return this.tracer.withoutQuerySpans(fn);
  }

  resetRequestState(): void {
    this.breadcrumbs.clear();
    this.tracer?.resetRequestState();
  }

  getTraceId(): string | null {
    return this.tracer?.getTraceId() ?? null;
  }

  getSpanId(): string | null {
    return this.tracer?.getSpanId() ?? null;
  }

  private tracerReadyListeners: Array<(tracer: NodeTracer) => void> = [];

  /** Runs [listener] now if a tracer exists, and again when one is created. */
  onTracerReady(listener: (tracer: NodeTracer) => void): void {
    this.tracerReadyListeners.push(listener);
    if (this.tracer) listener(this.tracer);
  }

  private notifyTracerReady(): void {
    if (!this.tracer) return;
    for (const listener of this.tracerReadyListeners) listener(this.tracer);
  }

  getTracer(): NodeTracer | null {
    return this.tracer;
  }

  addTeardown(undo: () => void): void {
    this.teardowns.push(undo);
  }

  getHttpInstrumentOptions(): {
    baseUrl: string;
    ignoreUrls?: string[];
  } | null {
    if (!this.options?.tracingEnabled) return null;
    return {
      baseUrl: this.options.baseUrl,
      ignoreUrls: this.options.failedRequestIgnoreUrls,
    };
  }

  /** Never rejects (D19). */
  async captureException(error: unknown, context?: CaptureContext): Promise<void> {
    if (!this.options || this.ingestDisabled) return;
    try {
      await this.captureExceptionUnsafe(error, context);
    } catch (fault) {
      logRateLimited(`${LOG_LABEL}:capture`, '@newtalaria/node: capture failed (ignored)', fault);
    }
  }

  private async captureExceptionUnsafe(error: unknown, context?: CaptureContext): Promise<void> {
    const err = error instanceof Error ? error : new Error(String(error));
    const stamp = readModelErrorStamp(error) ?? readModelErrorStamp(err);
    const tags = { ...context?.tags };
    const extra = { ...context?.extra };
    if (stamp) {
      if (stamp.model) tags['gen_ai.request.model'] = stamp.model;
      tags['gen_ai.operation.name'] = stamp.operation;
      tags['gen_ai.provider.name'] = stamp.provider;
      if (stamp.statusCode != null) extra.status_code = stamp.statusCode;
    }
    await this.send({
      message: err.message || String(error),
      level: 'error',
      title: err.name || 'Error',
      stackTrace: err.stack,
      context: {
        ...context,
        tags: Object.keys(tags).length ? tags : context?.tags,
        extra: Object.keys(extra).length ? extra : context?.extra,
      },
    });
  }

  async captureMessage(
    message: string,
    level: SeverityLevel = 'info',
    context?: CaptureContext,
  ): Promise<void> {
    if (!this.options || this.ingestDisabled) return;
    try {
      await this.send({ message, level, context });
    } catch (fault) {
      logRateLimited(`${LOG_LABEL}:capture`, '@newtalaria/node: capture failed (ignored)', fault);
    }
  }

  /**
   * Never rejects and never waits longer than `timeoutMs` (default
   * `flushTimeoutMs`, 2000). Sends still in flight finish or abort on their own.
   */
  async flush(timeoutMs?: number): Promise<void> {
    const limit = timeoutMs ?? this.options?.flushTimeoutMs ?? 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const all = Promise.all([
        this.eventQueue?.flush({ finalAttempt: true }) ?? Promise.resolve(),
        this.tracer?.flush() ?? Promise.resolve(),
        this.analyticsFacade?.flush({ finalAttempt: true }) ?? Promise.resolve(),
      ]);
      const deadline = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), Math.max(0, limit));
        (timer as { unref?: () => void }).unref?.();
      });
      const outcome = await Promise.race([all, deadline]);
      if (outcome === 'timeout') {
        all.catch(() => undefined);
        logRateLimited(LOG_LABEL + ':flush', '@newtalaria/node: flush timed out after ' + limit + ' ms; unsent data stays queued', undefined);
      }
    } catch (error) {
      logRateLimited(LOG_LABEL + ':flush', '@newtalaria/node: flush failed (ignored)', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    try {
      this.flagsClient?.close();
    } catch {
      /* ignore */
    }
    this.flagsClient = null;
    await this.flush();
    this.analyticsFacade?.disable();
    for (const undo of this.teardowns.splice(0)) {
      try {
        undo();
      } catch {
        /* ignore */
      }
    }
    try {
      await this.tracer?.shutdown();
    } catch (error) {
      logRateLimited(`${LOG_LABEL}:flush`, '@newtalaria/node: tracer shutdown failed (ignored)', error);
    }
  }

  private installProcessHandlers(): void {
    const onException = (error: unknown) => {
      void this.captureException(error, {
        mechanism: { type: 'uncaughtException', handled: false },
      });
    };
    const onRejection = (reason: unknown) => {
      void this.captureException(reason, {
        mechanism: { type: 'unhandledRejection', handled: false },
      });
    };
    process.on('uncaughtException', onException);
    process.on('unhandledRejection', onRejection);
    this.teardowns.push(() => {
      process.off('uncaughtException', onException);
      process.off('unhandledRejection', onRejection);
    });
  }

  private async send(args: {
    message: string;
    level: SeverityLevel;
    title?: string;
    stackTrace?: string;
    context?: CaptureContext;
  }): Promise<void> {
    if (!this.options || !this.transport || this.ingestDisabled) return;
    const level = normalizeSeverity(args.level) ?? args.level;
    if (!severityAtLeast(level, this.options.minLevel)) return;
    if ((this.options.sampleRate ?? 1) < 1 && Math.random() >= (this.options.sampleRate ?? 1)) {
      return;
    }
    if (level === 'error' || level === 'fatal') this.tracer?.markError();

    this.sessionId = this.identity?.touchSession() ?? this.sessionId;
    const userId = args.context?.userId ?? this.scope.getUserId();
    const tags = mergeTags(
      this.options.tags,
      this.scope.getTags(),
      this.flagsClient?.stampTags(),
      args.context?.tags,
    );
    const extra = this.scope.mergeCaptureExtra(args.context?.extra);
    try {
      await this.eventQueue?.enqueue({
          message: args.message,
          level,
          eventType:
            level === 'fatal' || level === 'error'
              ? 'error'
              : level === 'warning'
                ? 'warning'
                : level === 'debug'
                  ? 'debug'
                  : 'info',
          title: args.title ?? args.context?.title,
          stackTrace: args.stackTrace,
          exception: args.stackTrace
            ? {
                values: [
                  {
                    type: args.title,
                    value: args.message,
                    mechanism: args.context?.mechanism ?? { type: 'generic', handled: true },
                    stacktrace: undefined,
                  },
                ],
              }
            : undefined,
          platform: PLATFORM,
          release: this.options.release,
          commitSha: this.options.commitSha,
          releaseRefKind: this.options.releaseRefKind,
          userId,
          anonymousId: this.identity?.getAnonymousId() ?? undefined,
          sessionId: this.sessionId ?? undefined,
          tags: Object.keys(tags).length ? tags : undefined,
          extraJson: extra ? JSON.stringify(extra) : undefined,
          traceId: this.tracer?.getTraceId() ?? undefined,
          spanId: this.tracer?.getSpanId() ?? undefined,
          breadcrumbs: this.breadcrumbs.size ? this.breadcrumbs.snapshot() : undefined,
        });
    } catch (error) {
      logRateLimited('@newtalaria/node:event ingest failed', '@newtalaria/node: event ingest failed', error);
      if (IngestError.fromUnknown(error).isPermanent) {
        this.disable(error, 'events');
      }
    }
  }

  private disable(error: unknown, signal: 'events' | 'spans' | 'analytics'): void {
    const parsed = IngestError.fromUnknown(error);
    const signalOff = disabledSignal(error);
    if (signalOff === 'spans') {
      this.tracer?.disable();
      return;
    }
    if (signalOff === 'analytics') {
      this.analyticsFacade?.disable();
      return;
    }
    if (signalOff === 'events') {
      this.ingestDisabled = true;
      this.eventQueue?.disable();
      return;
    }
    if (parsed.isScopeOnly) {
      if (signal === 'spans') this.tracer?.disable();
      else if (signal === 'analytics') this.analyticsFacade?.disable();
      else {
        this.ingestDisabled = true;
        this.eventQueue?.disable();
      }
      return;
    }
    if (signal === 'analytics' && !parsed.isGlobalCredentialFailure) {
      this.analyticsFacade?.disable();
      return;
    }
    this.ingestDisabled = true;
    this.eventQueue?.disable();
    this.tracer?.disable();
    this.analyticsFacade?.disable();
    console.warn(
      '@newtalaria/node: ingest disabled after permanent client error',
      error,
    );
  }
}

function nodePolicyStorage(): SdkPolicyStorage {
  return {
    get: (key) => {
      try {
        return readFileSync(nodePolicyPath(key), 'utf8');
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        const path = nodePolicyPath(key);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, value);
      } catch {
        /* read-only filesystem */
      }
    },
    remove: () => {},
  };
}

function nodePolicyPath(key: string): string {
  return `${tmpdir()}/talaria/${key.replace(/[^\w.-]/g, '_')}.json`;
}

const NOOP_CONTEXT = { traceId: '00000000000000000000000000000000', spanId: '0000000000000000', sampled: false };

function noopSpan(): Span {
  return new NoopSpan({ ...NOOP_CONTEXT });
}
