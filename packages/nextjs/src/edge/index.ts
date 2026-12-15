import { errorMessage, logRateLimited, warnDisabledOnce } from '@newtalaria/core';
import {
  BreadcrumbBuffer,
  ingestEventBatch,
  mergeTags,
  normalizeBreadcrumb,
  Scope,
  ServerpodTransport,
  assertServerCredential,
  resolveIngestUrl,
  resolveReleaseIdentity,
  readProcessReleaseEnv,
  setScrubFields,
  normalizeServiceField,
  type Breadcrumb,
  type CaptureContext,
  type CoreInitOptions,
  type SeverityLevel,
  type UserContext,
} from '@newtalaria/core';
import { SDK_VERSION } from '../sdk_meta.js';

const PLATFORM = 'javascript';

const scope = new Scope();
const breadcrumbs = new BreadcrumbBuffer();

let transport: ServerpodTransport | null = null;
let release: string | undefined;
let commitSha: string | undefined;
let releaseRefKind: 'branch' | 'tag' | undefined;
let serviceName = 'edge';
let serviceVersion: string | undefined;

/**
 * The edge SDK sends errors and messages only. Options it would ignore
 * (beforeSend, ignoreErrors, minLevel, loggers, remoteConfig) are not offered.
 */
export interface EdgeInitOptions
  extends Pick<CoreInitOptions, 'apiKey' | 'url' | 'release' | 'commitSha' | 'tags' | 'userId' | 'scrubFields'> {
  /**
   * `service.name` on edge events. Falls back to `TALARIA_SERVICE_NAME`, then
   * `OTEL_SERVICE_NAME`, then `edge`.
   */
  serviceName?: string;
  /** `service.version` on edge events. Default: the release. */
  serviceVersion?: string;
}

function envVar(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env?.[name] : undefined;
}

/**
 * Never throws (D19). A missing or invalid key, or a bad option, leaves the
 * edge SDK disabled: nothing is sent and every call is a no-op. One warning.
 */
export function initEdge(options: EdgeInitOptions): void {
  let apiKey = '';
  try {
    if (!options || typeof options !== 'object') throw new Error('init options must be an object');
    if (options.apiKey !== undefined && options.apiKey !== null && typeof options.apiKey !== 'string') {
      throw new Error('`apiKey` must be a string');
    }
    apiKey = (options.apiKey || '').trim();
    if (!apiKey) throw new Error('no API key (pass `apiKey`)');
    assertServerCredential(apiKey);
    const envUrl =
      typeof process !== 'undefined' ? process.env.TALARIA_URL : undefined;
    const baseUrl = resolveIngestUrl({ apiKey, url: options.url || envUrl });
    const identity = resolveReleaseIdentity({
      release: options.release,
      commitSha: options.commitSha,
      env: readProcessReleaseEnv(),
    });
    const next = new ServerpodTransport({ baseUrl, apiKey });
    scope.clear();
    if (options.userId) scope.setUser({ id: options.userId });
    if (options.tags) scope.setTags(options.tags);
    serviceName =
      normalizeServiceField(options.serviceName) ??
      normalizeServiceField(envVar('TALARIA_SERVICE_NAME')) ??
      normalizeServiceField(envVar('OTEL_SERVICE_NAME')) ??
      'edge';
    serviceVersion =
      normalizeServiceField(options.serviceVersion) ?? normalizeServiceField(identity.release);
    setScrubFields(options.scrubFields);
    release = identity.release;
    commitSha = identity.commitSha;
    releaseRefKind = identity.releaseRefKind;
    transport = next;
  } catch (error) {
    transport = null;
    warnDisabledOnce(
      '@newtalaria/nextjs/edge',
      errorMessage(error),
      apiKey || (typeof options?.apiKey === 'string' ? options.apiKey : undefined),
    );
  }
}

/** False before init and after a failed init (bad key or option). */
export function isEnabled(): boolean {
  return transport !== null;
}

export function setUser(user: UserContext | null): void {
  scope.setUser(user);
}

export function setTags(tags: Record<string, string>): void {
  scope.setTags(tags);
}

export function setTag(key: string, value: string): void {
  scope.setTag(key, value);
}

export function setExtra(key: string, value: unknown): void {
  scope.setExtra(key, value);
}

export function setContext(name: string, context: Record<string, unknown> | null): void {
  scope.setContext(name, context);
}

export function addBreadcrumb(
  crumb: Partial<Breadcrumb> & { type?: string; message?: string },
): void {
  breadcrumbs.add(normalizeBreadcrumb(crumb));
}

export async function captureException(
  error: unknown,
  context?: CaptureContext,
): Promise<void> {
  const err = error instanceof Error ? error : new Error(String(error));
  await send({
    message: err.message || String(error),
    level: 'error',
    title: err.name,
    stackTrace: err.stack,
    context,
  });
}

export async function captureMessage(
  message: string,
  level: SeverityLevel = 'info',
  context?: CaptureContext,
): Promise<void> {
  await send({ message, level, context });
}

async function send(args: {
  message: string;
  level: SeverityLevel;
  title?: string;
  stackTrace?: string;
  context?: CaptureContext;
}): Promise<void> {
  if (!transport) return;
  try {
    await sendUnsafe(transport, args);
  } catch (fault) {
    logRateLimited('@newtalaria/nextjs/edge:capture', '@newtalaria/nextjs/edge: capture failed (ignored)', fault);
  }
}

async function sendUnsafe(
  transport: ServerpodTransport,
  args: {
    message: string;
    level: SeverityLevel;
    title?: string;
    stackTrace?: string;
    context?: CaptureContext;
  },
): Promise<void> {
  const extra = scope.mergeCaptureExtra(args.context?.extra);
  const tags = mergeTags(scope.getTags(), args.context?.tags);
  const isError = args.level === 'error' || args.level === 'fatal';
  const trail = isError ? breadcrumbs.snapshot() : undefined;
  try {
    await ingestEventBatch(transport, [
      {
        message: args.message,
        level: args.level,
        eventType:
          args.level === 'fatal' || args.level === 'error'
            ? 'error'
            : args.level === 'warning'
              ? 'warning'
              : args.level === 'debug'
                ? 'debug'
                : 'info',
        title: args.title ?? args.context?.title,
        stackTrace: args.stackTrace,
        platform: PLATFORM,
        sdkVersion: SDK_VERSION,
        serviceName,
        serviceVersion,
        release,
        commitSha,
        releaseRefKind,
        userId: args.context?.userId ?? scope.getUserId(),
        extraJson: extra ? JSON.stringify(extra) : undefined,
        tags: Object.keys(tags).length ? tags : undefined,
        breadcrumbs: trail && trail.length ? trail : undefined,
      },
    ]);
  } catch (ingestError) {
    logRateLimited('@newtalaria/nextjs/edge:event ingest failed', '@newtalaria/nextjs/edge: event ingest failed', ingestError);
  }
}

/**
 * Next.js `onRequestError` hook for the edge runtime. Never throws.
 */
export function captureRequestError(
  error: unknown,
  request: { path?: string; method?: string },
): void {
  try {
    void captureException(error, {
      mechanism: { type: 'auto.function.nextjs.on_request_error', handled: false },
      extra: { path: request?.path ?? '', method: request?.method ?? '', runtime: 'edge' },
    });
  } catch {
    /* never breaks the request (D19) */
  }
}

export { captureRequestError as onRequestError };

/**
 * Wrap an edge route handler or middleware: a thrown error is sent (awaited,
 * so it is not lost when the isolate ends) and then rethrown.
 */
export function withRouteHandler<T extends (...args: never[]) => Promise<unknown> | unknown>(
  name: string,
  handler: T,
): T {
  return (async (...args: never[]) => {
    try {
      return await handler(...args);
    } catch (error) {
      await captureException(error, {
        mechanism: { type: 'auto.function.nextjs.edge_handler', handled: false },
        extra: { route: name, runtime: 'edge' },
      });
      throw error;
    }
  }) as T;
}

/** `withRouteHandler('middleware', handler)`. */
export function withMiddleware<T extends (...args: never[]) => Promise<unknown> | unknown>(handler: T): T {
  return withRouteHandler('middleware', handler);
}

export const Talaria = {
  init: initEdge,
  isEnabled,
  captureException,
  captureMessage,
  setUser,
  setTag,
  setTags,
  setExtra,
  setContext,
  addBreadcrumb,
  captureRequestError,
  withRouteHandler,
  withMiddleware,
};

export default Talaria;
