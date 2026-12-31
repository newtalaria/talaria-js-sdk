import type {
  Breadcrumb,
  DebugMeta,
  ExceptionData,
  ExceptionMechanism,
  ExceptionValue,
  SeverityLevel,
  StackFrame,
  StackTrace,
} from '../types.js';
import type { ServerpodTransport } from './serverpod.js';
import { scrubJson, scrubValue } from '../utils/scrub.js';
import { normalizeServiceField } from '../utils/service.js';
import { createId } from '../utils/id.js';

export interface IngestEventParams {
  message: string;
  /** SDK package version; stored as `events.sdk_version`. */
  sdkVersion?: string;
  level?: SeverityLevel;
  eventType?: 'error' | 'warning' | 'info' | 'debug';
  title?: string;
  stackTrace?: string;
  exception?: ExceptionData;
  debugMeta?: DebugMeta;
  platform?: string;
  release?: string;
  /** OTel service.name; top-level `serviceName` on the wire (K-1). */
  serviceName?: string;
  /** OTel service.version; top-level `serviceVersion` on the wire. */
  serviceVersion?: string;
  commitSha?: string;
  releaseRefKind?: 'branch' | 'tag';
  userId?: string;
  anonymousId?: string;
  sessionId?: string;
  replayId?: string | null;
  requestId?: string;
  url?: string;
  tags?: Record<string, string>;
  extraJson?: string;
  userAgent?: string;
  timestamp?: string;
  /** Client event id; the queue sets it once per enqueue so retries keep it. */
  eventId?: string;
  keepalive?: boolean;
  traceId?: string;
  spanId?: string;
  breadcrumbs?: Breadcrumb[];
}

function serializeEvent(params: IngestEventParams): Record<string, unknown> {
  const input: Record<string, unknown> = {
    // Stable across retries so a resend is deduplicated by the server.
    eventId: params.eventId ?? createId(),
    message: params.message,
  };

  if (params.level) input.level = params.level;
  if (params.eventType) input.eventType = params.eventType;
  if (params.title) input.title = params.title;
  if (params.stackTrace) input.stackTrace = params.stackTrace;
  if (params.exception) input.exception = serializeException(params.exception);
  if (params.debugMeta) input.debugMeta = serializeDebugMeta(params.debugMeta);
  if (params.platform) input.platform = params.platform;
  if (params.sdkVersion) input.sdkVersion = params.sdkVersion;
  if (params.release) input.release = params.release;
  const serviceName = normalizeServiceField(params.serviceName);
  if (serviceName) input.serviceName = serviceName;
  const serviceVersion = normalizeServiceField(params.serviceVersion);
  if (serviceVersion) input.serviceVersion = serviceVersion;
  if (params.commitSha) input.commitSha = params.commitSha;
  if (params.releaseRefKind) input.releaseRefKind = params.releaseRefKind;
  if (params.userId) input.userId = params.userId;
  if (params.anonymousId) input.anonymousId = params.anonymousId;
  if (params.sessionId) input.sessionId = params.sessionId;
  if (params.replayId) input.replayId = params.replayId;
  if (params.requestId) input.requestId = params.requestId;
  if (params.url) input.url = params.url;
  if (params.tags) input.tags = scrubValue(params.tags);
  if (params.extraJson) input.extraJson = scrubJson(params.extraJson);
  if (params.userAgent) input.userAgent = params.userAgent;
  if (params.timestamp) input.timestamp = params.timestamp;
  if (params.traceId) input.traceId = params.traceId;
  if (params.spanId) input.spanId = params.spanId;
  if (params.breadcrumbs && params.breadcrumbs.length) {
    input.breadcrumbs = scrubValue(params.breadcrumbs.map(serializeBreadcrumb));
  }
  return input;
}

/**
 * Batch-ingest events. The normal path — a single leftover item is still a batch of one.
 *
 * `POST {baseUrl}/v1/events` with `{"events":[…]}`.
 */
export async function ingestEventBatch(
  transport: ServerpodTransport,
  events: IngestEventParams[],
  opts?: { keepalive?: boolean },
): Promise<unknown> {
  if (events.length === 0) return undefined;
  const keepalive = opts?.keepalive ?? events.some((event) => event.keepalive);
  return transport.call(
    'v1',
    'events',
    { events: events.map(serializeEvent) },
    { keepalive },
  );
}


function serializeBreadcrumb(crumb: Breadcrumb): Record<string, unknown> {
  const out: Record<string, unknown> = {
    timestamp: crumb.timestamp,
    type: crumb.type,
  };
  if (crumb.category) out.category = crumb.category;
  if (crumb.message) out.message = crumb.message;
  if (crumb.level) out.level = crumb.level;
  if (crumb.data && Object.keys(crumb.data).length) out.data = crumb.data;
  return out;
}

function serializeException(data: ExceptionData): Record<string, unknown> {
  return {
    values: data.values.map(serializeExceptionValue),
  };
}

function serializeExceptionValue(
  value: ExceptionValue,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
  };
  if (value.type != null) out.type = value.type;
  if (value.value != null) out.value = value.value;
  if (value.module != null) out.module = value.module;
  if (value.threadId != null) out.threadId = value.threadId;
  if (value.code != null) out.code = value.code;
  if (value.mechanism) out.mechanism = serializeMechanism(value.mechanism);
  if (value.stacktrace) out.stacktrace = serializeStackTrace(value.stacktrace);
  return out;
}

function serializeMechanism(
  mechanism: ExceptionMechanism,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: mechanism.type,
  };
  if (mechanism.handled != null) out.handled = mechanism.handled;
  if (mechanism.synthetic != null) out.synthetic = mechanism.synthetic;
  return out;
}

function serializeStackTrace(stack: StackTrace): Record<string, unknown> {
  const out: Record<string, unknown> = {
    frames: stack.frames.map(serializeStackFrame),
  };
  if (stack.registers) out.registers = stack.registers;
  return out;
}

function serializeStackFrame(frame: StackFrame): Record<string, unknown> {
  const out: Record<string, unknown> = {
  };
  if (frame.filename != null) out.filename = frame.filename;
  if (frame.absPath != null) out.absPath = frame.absPath;
  if (frame.functionName != null) out.functionName = frame.functionName;
  if (frame.rawFunction != null) out.rawFunction = frame.rawFunction;
  if (frame.module != null) out.module = frame.module;
  if (frame.package != null) out.package = frame.package;
  if (frame.platform != null) out.platform = frame.platform;
  if (frame.lineno != null) out.lineno = frame.lineno;
  if (frame.colno != null) out.colno = frame.colno;
  if (frame.inApp != null) out.inApp = frame.inApp;
  if (frame.instructionAddr != null) out.instructionAddr = frame.instructionAddr;
  if (frame.symbolAddr != null) out.symbolAddr = frame.symbolAddr;
  if (frame.imageAddr != null) out.imageAddr = frame.imageAddr;
  if (frame.addrMode != null) out.addrMode = frame.addrMode;
  if (frame.contextLine != null) out.contextLine = frame.contextLine;
  if (frame.preContext != null) out.preContext = frame.preContext;
  if (frame.postContext != null) out.postContext = frame.postContext;
  if (frame.vars != null) out.vars = frame.vars;
  if (frame.stackStart != null) out.stackStart = frame.stackStart;
  return out;
}

function serializeDebugMeta(meta: DebugMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {
  };
  if (meta.images) {
    out.images = meta.images.map((image) => {
      const img: Record<string, unknown> = {
      };
      if (image.type != null) img.type = image.type;
      if (image.imageAddr != null) img.imageAddr = image.imageAddr;
      if (image.imageSize != null) img.imageSize = image.imageSize;
      if (image.debugId != null) img.debugId = image.debugId;
      if (image.debugFile != null) img.debugFile = image.debugFile;
      if (image.codeId != null) img.codeId = image.codeId;
      if (image.codeFile != null) img.codeFile = image.codeFile;
      if (image.arch != null) img.arch = image.arch;
      return img;
    });
  }
  return out;
}
