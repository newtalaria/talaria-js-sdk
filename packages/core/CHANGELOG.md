# Changelog

## 0.7.1 - 2026-12-31

- Fixed: when ingest answers HTTP 200 but refuses some items of a batch (for example `Ingest queue is full` while the ingest queue is full), the refused items were treated as sent and lost. The events queue now reads `failedCount` and `failures[].index` and resends only the items refused for a temporary reason, after an exponential backoff with jitter (1 s doubling to 5 min), at most 5 times per item. Permanent refusals (invalid payload, quota, paused workspace) are dropped as before, and a missing or malformed failure list keeps the old behaviour. Retries wait in the same bounded buffer (1000 events) and are dropped on `disable()`. A partial refusal does not pause newer events. An explicit `flush()` or `close()` (and page hide in the browser) makes one attempt at retries still waiting on their backoff. A retry timer that fires slightly early no longer leaves refused items waiting until a later flush. Analytics events refused for a temporary reason are retried the same way, and spans refused for a temporary reason are sent again on a later flush.
- Changed: every event now carries a client `eventId` (UUID), assigned once per enqueue and kept on retries, so the same object queued twice is stored twice, so the server acknowledges a resend without storing or billing it twice.

## 0.7.0 - 2026-12-31

- Added (K-1): `serviceName`/`serviceVersion` on event and analytics wire payloads, cleaned by `normalizeServiceField` (trim, invalid characters to `-`, max 128) so the server never rejects an event for them.
- Added: `setScrubFields` and the `scrubFields` init option (extra scrubber key names; the defaults always stay on).
- Added: default key-name scrubber (C30). Values under credential-like keys in tags, extra and breadcrumbs are sent as `[Filtered]`.
- **Breaking:** Removed: `sampleRate` and `releaseRefKind` from the init options (sampling comes from the project policy; the release kind is resolved from CI).
- Docs: `remoteConfig` defaults to `true`; `false` skips the policy fetch.
- Added: `IngestEventParams.sdkVersion`, an `EventIngestQueue.forTransport` stamp option, and `ServerpodTransport` `requestTimeoutMs`.
- **Breaking:** Removed: deprecated `ingestEvent` (use `ingestEventBatch`) and the `enforceDefaultLevel` option type.
- `EventIngestQueue` keeps the in-flight batch when ingest returns HTTP 429 / `rate_limited`, pauses sends for `retryAfterSeconds` (or 1 second when omitted, with capped exponential backoff and jitter), then retries the retained events before anything enqueued during the pause. `flush()`, timer-driven flush, and keepalive sends are ignored until the pause ends. Non-rate-limit failures still drop the batch; `disable()` clears the buffer and cancels a pending retry.
- OpenAPI contract types: vendored `contract/v1.yaml` with `contract/SOURCE.json` pin, generated `openapi.g.ts`, and `./contract` export (`@newtalaria/core/contract`) with schema aliases and `SuccessResponse` / `RequestBody` / `QueryParams` / `PathParams` helpers. Drift gate: `npm run contract:check` at the repo root.
- IB3 ingest control: `ingest_blocked` is not a permanent failure. The SDK backs off for `retryAfterSeconds` (clamped 15 minutes to 24 hours), logs one warning, drops the current batch and does not retry in between. After the wait it probes again, and `GET /v1/sdk-config` `ingestBlock` (`state`, `reason`, `retryAfterSeconds`) can pause or resume earlier. `forbidden_origin` is a permanent, in-process stop (not persisted across a reload).
- New `IngestBlockGate`, `clampIngestBlockRetry`, `parseIngestBlock`. `IngestError` reads `reason` and `retryAfterSeconds`. `ServerpodTransport` skips ingest POSTs while the gate is paused; `sdk-config` is never skipped.


## 0.6.1

- Fail safe (Talaria D19): new `keyPreview`, `warnDisabledOnce`, `logRateLimited`, `guard`, `guardAsync` and `resetFailSafe` helpers. SDKs log one "Talaria is disabled" warning per process (per page in the browser), showing at most the key's first 8 characters, and log transport faults at most once per channel per minute.
- `EventIngestQueue` keeps draining when an error callback throws or an earlier flush failed. Analytics and flag transport failures are logged rate-limited.

## 0.6.0

### TIS v0.2 Naming Lock (Breaking Changes)

**MIGRATION NOTE:** This release implements the Talaria Integration Standard v0.2 naming lock as a hard cut with no backwards compatibility.

- **Configuration:** `dsn` is removed. Init takes `url` only. When `url` and `TALARIA_URL` are both unset, the host is `https://ingest-<cell>.newtalaria.com`, derived from the key cell. A `self` cell fails fast.
- **Environment variables:** 
  - Public prefixes (`NEXT_PUBLIC_` / `VITE_`) only for `TALARIA_URL`, `TALARIA_BROWSER_API_KEY`, `TALARIA_RELEASE`, and `TALARIA_COMMIT_SHA`
  - Server: unprefixed `TALARIA_URL`, `TALARIA_API_KEY` (`tal_sk_`), `TALARIA_RELEASE_KEY` (`tal_sk_`), plus `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`
- **API keys:** `tal_pk_<env>_<cell>_<43><6>` and `tal_sk_<env>_<cell>_<43><6>` with a CRC32 base62 checksum. Monitor tokens are `tal_mon_<cell>_…`. Browser builds refuse `sk` and `mon`. Node warns once on a `pk` key. Auth is `Authorization: Bearer` only. Bodies are plain JSON (`{"events":[…]}` and the other plural batches). Errors are `application/problem+json`.
- **Ingest paths:** `POST /v1/events`, `/v1/spans`, `/v1/analytics`, `/v1/flags/evaluate`, `/v1/replays`, `/v1/replays/segments`, `/v1/replays/{replayId}/finish`, `/v1/heatmaps`, `/v1/heatmaps/snapshots`, `/v1/releases`, `/v1/source-maps`; `GET /v1/flags` (definitions, sk); `GET /v1/sdk-config`; `POST /v1/client-reports`.
- **OpenTelemetry:** Node SDK reads `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` with precedence: code > TALARIA_* > OTEL_* > CI > default

### Other Changes

- `POST /v1/client-reports` sends `{"discards":[{"signal","reason","count"}]}`.
- `ServerpodTransport` gzips JSON bodies of 1 KB and up (`Content-Encoding: gzip`, via `CompressionStream`) once `GET /v1/sdk-config` returns `capabilities.gzipRequests: true`. `fetchSdkConfig` applies the capabilities, and a response without them turns them off. Keepalive (page-close) sends are never gzipped. A 415 on a gzipped body resends it plain and stops compressing.
- `ServerpodTransport.capabilities`, `setCapabilities`, `disableBinaryUploads` and `callBinary` (raw bytes to a binary upload route) are new.
- `ServerpodTransport` now supports PUT via `CallOptions.method`
- `readProcessReleaseEnv` also reads literal `process.env.NEXT_PUBLIC_TALARIA_RELEASE` / `NEXT_PUBLIC_TALARIA_COMMIT_SHA`, so bundler-inlined values tag browser events.

## 0.5.5

- Resolve a release from GitHub Actions or GitLab when `TALARIA_RELEASE` is unset. The source map CLI uses this.

## 0.5.4

- Release aligned with `@newtalaria/node` 0.5.4. No API changes.

## 0.5.3

- Named context and extra on the scope (`setContext`, `setExtra`). Call-site extra still wins.

## 0.5.2

- Release aligned with `@newtalaria/browser` 0.5.2. No API changes.

## 0.5.1

- Release aligned with `@newtalaria/browser` 0.5.1. No API changes.

## 0.5.0

- **Breaking:** `init` no longer accepts `environment`. The API key decides the environment. Events, spans, and analytics omit the `environment` field. `normalizeEnvironment` and the `Environment` type are removed.

## 0.4.2

- Add `Talaria.flags` (`boolVariation` / `stringVariation` / `jsonVariation`, `setContext`) via `POST /flags/evaluate`.
- Apply `flags.enabled` from `sdk/getConfig`. Stamp up to 20 `flag.<key>` tags on events, spans, and analytics.
- Cache evaluations in localStorage (browser) / memory (Node); poll on the policy TTL.

## 0.4.1

- Package docs point at the marketing guides.

## 0.4.0

- Project policy from `POST /sdk/getConfig` controls tracing, replay, analytics, heatmaps, and the event sample rate.
- Init no longer accepts `enableTracing`, `tracesSampleRate`, `enableAnalytics`, replay sample rates, or `sampleRate`.
- With no cached policy, the SDK sends errors only. A removed project stays quiet for 24 hours.

## 0.3.1

- Fetch and cache remote SDK config, and report client discards.
- Share one event ingest queue (50 events or 2 seconds) across browser and Node.

## 0.2.1

- Stamp durable `anonymousId` + rotating `sessionId` (30 min idle or midnight UTC) on events and spans.
- Add `Talaria.analytics` (`identify` / `track` / `page` / `screen` / `reset` / `optIn` / `optOut`) posting `analytics/ingestBatch`. Consent defaults off.

## 0.2.0

- Initial shared package: Serverpod transport, event/span batch ingest, sampling, W3C `traceparent`, and mutable scope (`setUser`, tags).
