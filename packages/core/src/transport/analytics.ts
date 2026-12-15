import type { ServerpodTransport } from './serverpod.js';

export type AnalyticsEventKind = 'track' | 'page' | 'screen' | 'identify';

export const ANALYTICS_DEFAULT_NAMES: Record<AnalyticsEventKind, string> = {
  track: '',
  page: '$pageview',
  screen: '$screen',
  identify: '$identify',
};

/** Server rejects more than 200 analytics events in one batch. */
export const MAX_ANALYTICS_BATCH = 200;

import { normalizeServiceField } from '../utils/service.js';

export interface IngestAnalyticsEventParams {
  eventId?: string;
  name: string;
  kind: AnalyticsEventKind;
  anonymousId: string;
  sessionId: string;
  timestamp: string;
  userId?: string;
  replayId?: string;
  traceId?: string;
  spanId?: string;
  requestId?: string;
  platform?: string;
  release?: string;
  serviceName?: string;
  serviceVersion?: string;
  url?: string;
  path?: string;
  title?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  propertiesJson?: string;
  browserName?: string;
  browserVersion?: string;
  browserEngine?: string;
  osName?: string;
  osVersion?: string;
  device?: string;
  locale?: string;
  timezone?: string;
  webview?: boolean;
  webviewHost?: string;
  bot?: boolean;
  botName?: string;
  botKind?: string;
  webdriver?: boolean;
  userAgent?: string;
}

export function serializeAnalyticsEvent(
  params: IngestAnalyticsEventParams,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: params.name,
    kind: params.kind,
    anonymousId: params.anonymousId,
    sessionId: params.sessionId,
    timestamp: params.timestamp,
  };
  if (params.eventId) out.eventId = params.eventId;
  if (params.userId) out.userId = params.userId;
  if (params.replayId) out.replayId = params.replayId;
  if (params.traceId) out.traceId = params.traceId;
  if (params.spanId) out.spanId = params.spanId;
  if (params.requestId) out.requestId = params.requestId;
  if (params.platform) out.platform = params.platform;
  if (params.release) out.release = params.release;
  const serviceName = normalizeServiceField(params.serviceName);
  if (serviceName) out.serviceName = serviceName;
  const serviceVersion = normalizeServiceField(params.serviceVersion);
  if (serviceVersion) out.serviceVersion = serviceVersion;
  if (params.url) out.url = params.url;
  if (params.path) out.path = params.path;
  if (params.title) out.title = params.title;
  if (params.referrer) out.referrer = params.referrer;
  if (params.utmSource) out.utmSource = params.utmSource;
  if (params.utmMedium) out.utmMedium = params.utmMedium;
  if (params.utmCampaign) out.utmCampaign = params.utmCampaign;
  if (params.utmTerm) out.utmTerm = params.utmTerm;
  if (params.utmContent) out.utmContent = params.utmContent;
  if (params.propertiesJson) out.propertiesJson = params.propertiesJson;
  if (params.browserName) out.browserName = params.browserName;
  if (params.browserVersion) out.browserVersion = params.browserVersion;
  if (params.browserEngine) out.browserEngine = params.browserEngine;
  if (params.osName) out.osName = params.osName;
  if (params.osVersion) out.osVersion = params.osVersion;
  if (params.device) out.device = params.device;
  if (params.locale) out.locale = params.locale;
  if (params.timezone) out.timezone = params.timezone;
  if (params.webview === true) out.webview = true;
  if (params.webviewHost) out.webviewHost = params.webviewHost;
  if (params.bot === true) out.bot = true;
  if (params.botName) out.botName = params.botName;
  if (params.botKind) out.botKind = params.botKind;
  if (params.webdriver === true) out.webdriver = true;
  if (params.userAgent) out.userAgent = params.userAgent;
  return out;
}

/**
 * Batch-ingest product analytics. Parallel path — never mix with events/spans.
 *
 * `POST {baseUrl}/v1/analytics` with `{"events":[…]}`.
 */
export async function ingestAnalyticsEventBatch(
  transport: ServerpodTransport,
  events: IngestAnalyticsEventParams[],
  opts?: { keepalive?: boolean },
): Promise<unknown> {
  if (events.length === 0) return undefined;
  return transport.call(
    'v1',
    'analytics',
    { events: events.map(serializeAnalyticsEvent) },
    { keepalive: opts?.keepalive },
  );
}
