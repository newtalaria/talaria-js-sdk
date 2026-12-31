# Changelog

## 0.7.1 - 2026-12-31

- Fixed: when ingest answers HTTP 200 but refuses some items of a batch (for example `Ingest queue is full` while the ingest queue is full), the refused items were treated as sent and lost. The events queue now reads `failedCount` and `failures[].index` and resends only the items refused for a temporary reason, after an exponential backoff with jitter (1 s doubling to 5 min), at most 5 times per item. Permanent refusals (invalid payload, quota, paused workspace) are dropped as before, and a missing or malformed failure list keeps the old behaviour. Retries wait in the same bounded buffer (1000 events) and are dropped on `disable()`. Analytics events refused for a temporary reason are retried the same way, and spans refused for a temporary reason are sent again on a later flush.
- Changed: every event now carries a client `eventId` (UUID), assigned once per enqueue and kept on retries, so the server acknowledges a resend without storing or billing it twice.
- Changed: depends on `@newtalaria/core` ^0.7.1, so upgrading node alone cannot keep core 0.7.0.

## 0.7.0 - 2026-12-31

- Added (K-1): every event and analytics event carries top-level `serviceName` (option, then `TALARIA_SERVICE_NAME`, `OTEL_SERVICE_NAME`, `node`) and `serviceVersion` (option, then `TALARIA_SERVICE_VERSION`, then the release), also on the span resource.
- Added: `scrubFields` init option.
- Added: `Talaria.logger()` with `debug`, `info`, `warning`, `error` and `fatal` (C05).
- Added: `serviceName` falls back to `TALARIA_SERVICE_NAME`, then `OTEL_SERVICE_NAME`.
- Added: the default scrubber from core.
- Added: `Talaria.checkIn(slug, status, schedule)` and `Talaria.withMonitor(slug, job, schedule)` for job check-ins (`POST /v1/monitors/{slug}/check-ins`, the environment comes from the key).
- Changed: `flush()` and `close()` never wait longer than `flushTimeoutMs` (default 2000 ms), and each ingest request aborts after `requestTimeoutMs` (default 10000 ms). Before this, a hung ingest socket held `close()` for about 60 s.
- Changed: `startSpan`, `startInactiveSpan` and `startTransaction` never return null. A disabled client (bad key) returns a no-op span, so `root.context` is always safe.
- Added: every event carries `sdkVersion`, stored as `events.sdk_version`.
- **Breaking:** Removed: `wrapDuckDB` and the optional `@duckdb/node-api` peer dependency, and the deprecated `ingestEvent` export. pg, mysql2 and ioredis wrappers stay.
- Fixed: HTTP request spans were never sent. `resetRequestState()` started an async flush and then cleared the ended spans before it ran, so every request trace was dropped (0.6.1). `flush()` now snapshots the ended spans synchronously, and starting a new transaction flushes the previous one first.
- IB3 ingest control: on `ingest_blocked`, back off for `retryAfterSeconds` (15 minutes to 24 hours), log one warning and stop sending until the next check. `sdk-config.ingestBlock` can pause or resume earlier. `forbidden_origin` is a permanent in-process stop.


## 0.6.1

- Fail safe (Talaria D19): `Talaria.init` never throws. A missing or invalid key (including a bad `TALARIA_API_KEY`), a monitor token, or bad options leave a disabled client: no network, no `uncaughtException` / `unhandledRejection` / `beforeExit` handlers, no outgoing HTTP patch, and every public method is a no-op. One warning per process, with at most 8 key characters.
- `Talaria.isEnabled()` and `TalariaNodeClient.getDisabledReason()`. `Talaria.flags` and `Talaria.analytics` before init are disabled no-ops.
- Capture, flush and close never reject. Transport errors are logged at most once per minute per kind.
- Depends on `@newtalaria/core` ^0.6.1.

## 0.6.0

- **Breaking:** `dsn` is removed. Init takes `url` or `TALARIA_URL`. When both are unset, the host is `https://ingest-<cell>.newtalaria.com` from the key cell. A `self` cell requires `url` or `TALARIA_URL`.
- **Breaking:** `apiKey` / `TALARIA_API_KEY` must be `tal_sk_<env>_<cell>_<43><6>` (CRC32 base62 checksum). A `tal_pk_` key warns once. `tal_mon_` is refused. Auth is `Authorization: Bearer`. Errors are `application/problem+json`.
- **Breaking:** Ingest is v1 REST: `POST /v1/events`, `/v1/spans`, `/v1/analytics`, `/v1/flags/evaluate`; `GET /v1/flags` (definitions); `GET /v1/sdk-config`; `POST /v1/client-reports`. Bodies are plain JSON batches.
- Reads `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` (code, then `OTEL_*`, then the default).
- Depends on `@newtalaria/core` ^0.6.0.

## 0.5.4

- Optional `wrapDuckDB` records a CLIENT span and a query breadcrumb for `@duckdb/node-api` (`run`, `stream`, `prepare`, `runAndRead*`, and pending `start`). Bound parameter values and result rows stay in the app. A thrown query calls `captureException` with the sanitized statement.
- Database wrappers live in `src/db/` (`pg`, `mysql`, `redis`, `duckdb`). `wrapPg`, `wrapMysql2`, `wrapRedis`, `wrapQueryable`, and `wrapDuckDB` are unchanged.
- `wrapRedis` reads the command name from an ioredis `Command` (`name`) as well as from a `node-redis` argument array.
- Importing `@newtalaria/node` no longer reads `flags` before `Talaria.init`.

## 0.5.3

- `setContext` and `setExtra` on the Node client.
- Outgoing `http`, `https`, and `fetch` get a client span and `traceparent` when project config turns tracing on. The patch waits for that config, including calls that start before it arrives. Talaria ingest URLs are skipped.

## 0.5.2

- Release aligned with `@newtalaria/browser` 0.5.2. No API changes.

## 0.5.1

- Release aligned with `@newtalaria/browser` 0.5.1. No API changes.

## 0.5.0

- **Breaking:** `Talaria.init` no longer accepts `environment`. The API key decides the environment. Events, spans, and analytics omit the `environment` field.

## 0.4.2

- Identical SQL under one parent is one span with `db.query.count` and `db.query.duration_sum_ms`. Queries of 200ms or more, and failed queries, stay their own spans.
- A transaction stores at most 200 spans and keeps 32 slots for non-SQL spans. The root records `dropped_span_count` when a span is dropped.
- `withoutQuerySpans` and `setRecordQuerySpans(false)` turn automatic SQL spans off for one run.
- Query breadcrumbs use at most 15 of the 50 breadcrumb slots.
- Add `Talaria.flags` (`boolVariation` / `stringVariation` / `jsonVariation`, `setContext`). Honors `flags.enabled` from `sdk/getConfig` and stamps `flag.<key>` on events, spans, and analytics.

## 0.4.1

- Package docs point at the marketing guides.

## 0.4.0

- Project policy from `POST /sdk/getConfig` controls tracing, replay, analytics, heatmaps, and the event sample rate.
- Init no longer accepts `enableTracing`, `tracesSampleRate`, `enableAnalytics`, replay sample rates, or `sampleRate`.
- With no cached policy, the SDK sends errors only. A removed project stays quiet for 24 hours.

## 0.3.1

- Apply remote SDK config (`remoteConfig`, on by default) for sampling, tracing, and analytics.
- Send events through the shared ingest queue.

## 0.2.1

- Per-process `anonymousId` (or init `anonymousId`) stamped on events/spans; session rotation matches the browser SDK.
- Add `Talaria.analytics.track` / `identify` / `page` / `screen` (no autocapture). Consent defaults off; callers should pass `userId` and/or `anonymousId`.

## 0.2.0

- Initial Node SDK: process handlers, `events/ingestBatch`, incoming/outgoing HTTP with `traceparent`, `resetRequestState`, and optional `pg` / `mysql2` / `ioredis` wrappers.
