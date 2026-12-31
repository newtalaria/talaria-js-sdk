# Changelog

## 0.7.1 - 2026-12-31

- Fixed: when ingest answers HTTP 200 but refuses some items of a batch (for example `Ingest queue is full` while the ingest queue is full), the refused items were treated as sent and lost. The events queue now reads `failedCount` and `failures[].index` and resends only the items refused for a temporary reason, after an exponential backoff with jitter (1 s doubling to 5 min), at most 5 times per item. Permanent refusals (invalid payload, quota, paused workspace) are dropped as before, and a missing or malformed failure list keeps the old behaviour. Retries wait in the same bounded buffer (1000 events) and are dropped on `disable()`. Analytics events refused for a temporary reason are retried the same way, and spans refused for a temporary reason are sent again on a later flush.
- Changed: every event now carries a client `eventId` (UUID), assigned once per enqueue and kept on retries, so the server acknowledges a resend without storing or billing it twice.
- Changed: depends on `@newtalaria/browser` ^0.7.1.

## 0.7.0 - 2026-12-31

- **Breaking:** Removed: `Profiler` / `withProfiler` and the deprecated `ingestEvent` export.
- IB3 ingest control: inherited from `@newtalaria/browser` / `@newtalaria/core`. `ingest_blocked` backs off; one warning; the host app is never blocked.


## 0.6.1

- Fail safe (Talaria D19): `ErrorBoundary`, `reactErrorHandler`, `Profiler` and `instrumentReactRouter` catch their own Talaria errors, so a Talaria fault never breaks a render, and `onError` / `after` always run.
- Depends on `@newtalaria/browser` ^0.6.1.

## 0.6.0

- **Breaking:** `dsn` is removed. `Talaria.init` takes `url` and a `tal_pk_<env>_<cell>_<43><6>` key (CRC32 base62 checksum). `tal_sk_` and `tal_mon_` are refused. When `url` is omitted, the host is `https://ingest-<cell>.newtalaria.com` from the key cell. `url` (from `TALARIA_URL` / `NEXT_PUBLIC_TALARIA_URL` / `VITE_TALARIA_URL`) overrides that host.
- **Breaking:** Ingest is v1 REST with `Authorization: Bearer` and plain JSON batches. Errors are `application/problem+json`.
- Depends on `@newtalaria/browser` ^0.6.0.

## 0.5.4

- Depends on `@newtalaria/browser` ^0.5.4. No API changes.

## 0.5.3

- Depends on `@newtalaria/browser` ^0.5.3 (`setContext`, `setExtra`).

## 0.5.2

- Depends on `@newtalaria/browser` ^0.5.2, which records Web Vitals.

## 0.5.1

- Release aligned with `@newtalaria/browser` 0.5.1. No API changes.

## 0.5.0

- **Breaking:** `Talaria.init` no longer accepts `environment`. The API key decides the environment.

## 0.4.2

- Feature flags client parity with Dart (`Talaria.flags`).

## 0.4.1

- Package docs point at the marketing guides.

## 0.4.0

- Project policy from `POST /sdk/getConfig` controls tracing, replay, analytics, heatmaps, and the event sample rate.
- Init no longer accepts `enableTracing`, `tracesSampleRate`, `enableAnalytics`, replay sample rates, or `sampleRate`.
- With no cached policy, the SDK sends errors only. A removed project stays quiet for 24 hours.

## 0.3.1

- Depend on `@newtalaria/browser` 0.3.1 so React apps pick up remote SDK config and the shared event queue.

## 0.2.1

- Depend on `@newtalaria/browser` 0.2.2 so `Talaria.analytics` and durable identity are available from React apps.

## 0.2.0

- Initial React adapter: `ErrorBoundary`, `reactErrorHandler`, `Profiler` / `withProfiler`, and `instrumentReactRouter`.
