# Changelog

## 0.7.1 - 2026-12-31

- Fixed: when ingest answers HTTP 200 but refuses some items of a batch (for example `Ingest queue is full` while the ingest queue is full), the refused items were treated as sent and lost. The events queue now reads `failedCount` and `failures[].index` and resends only the items refused for a temporary reason, after an exponential backoff with jitter (1 s doubling to 5 min), at most 5 times per item. Permanent refusals (invalid payload, quota, paused workspace) are dropped as before, and a missing or malformed failure list keeps the old behaviour. Retries wait in the same bounded buffer (1000 events) and are dropped on `disable()`. Analytics events refused for a temporary reason are retried the same way, and spans refused for a temporary reason are sent again on a later flush.
- Changed: every event now carries a client `eventId` (UUID), assigned once per enqueue and kept on retries, so the server acknowledges a resend without storing or billing it twice.
- Changed: depends on `@newtalaria/core`, `@newtalaria/node`, `@newtalaria/react` and `@newtalaria/cli` ^0.7.1.

## 0.7.0 - 2026-12-31

- Changed (K-1): edge `serviceName` (default `edge`) and new `serviceVersion` (default: the release) are sent as top-level fields, not the `service` tag.
- Added (edge): `serviceName` (with `TALARIA_SERVICE_NAME` / `OTEL_SERVICE_NAME`), `scrubFields`, `sdkVersion` on every event, `withRouteHandler` / `withMiddleware` wrappers, and `captureRequestError` (also exported as `onRequestError`).
- Changed (edge): the init type is `EdgeInitOptions` and only offers options the edge SDK uses.
- Added (server): `onRequestError` export (alias of `captureRequestError`).
- **Breaking:** Removed: the `Profiler` / `withProfiler` re-exports from `@newtalaria/nextjs/client`.
- IB3 ingest control: inherited from `@newtalaria/browser`, `@newtalaria/node` and `@newtalaria/core`. `ingest_blocked` backs off; one warning; the host app is never blocked.
- **Breaking:** `initEdge` now takes `EdgeInitOptions`; options the edge runtime ignores are no longer accepted by its types.

## 0.6.1

- Fail safe (Talaria D19): `initClient`, `initServer` and `initEdge` never throw. A missing or invalid key leaves Talaria disabled with one warning; `initClient` then adds no listeners and `initServer` no HTTP patch. `withServerAction`, `withRouteHandler` and `captureRequestError` never let a Talaria fault change the handler's result.
- The build never fails because of Talaria: `withTalariaConfig` and `finalizeTalariaRelease` warn and continue on a missing, malformed or wrong-checksum release key, an unreachable Talaria, a failed upload or any internal fault, and still delete public source maps.
- `talaria-nextjs upload` exits 0 in those cases and prints a warning. Only a usage error exits non-zero (2).
- Depends on `@newtalaria/*` ^0.6.1.

## 0.6.0

- **Breaking:** `dsn` is removed. Client, server, and edge init take `url` only. When `url` and `TALARIA_URL` are unset, the host is `https://ingest-<cell>.newtalaria.com` from the key cell. `TALARIA_URL` (client: `NEXT_PUBLIC_TALARIA_URL`) overrides that host. A `self` cell requires a URL.
- **Breaking:** Browser keys are `tal_pk_<env>_<cell>_<43><6>` and server keys are `tal_sk_<env>_<cell>_<43><6>`, both with a CRC32 base62 checksum. Auth is `Authorization: Bearer`. Ingest is v1 REST with plain JSON batches. Errors are `application/problem+json`.
- **Breaking:** Source-map upload uses `TALARIA_RELEASE_KEY`, which must be a `tal_sk_` key (`releases:write`). It is never the browser key.
- Depends on `@newtalaria/core`, `@newtalaria/node`, `@newtalaria/react`, and `@newtalaria/cli` ^0.6.0.
- `withTalariaConfig` tags every event with the release and commit (from options, `TALARIA_RELEASE`, Vercel/GitHub/GitLab/Cloudflare/Render/Netlify/Heroku/Bitbucket/CircleCI env, or git).
- After `next build` (`compiler.runAfterProductionCompile`), with a `tal_sk_` `TALARIA_RELEASE_KEY`: `POST /v1/releases` creates the release and its commits (max 250); `.next/static` maps are uploaded to `POST /v1/source-maps` as `_next/static/...`, then the public `.map` files are deleted.
- `POST /v1/releases` always sends `commitSha` as the trimmed 7–40 hex SHA. A value outside that pattern is not posted.
- New `talaria-nextjs upload` CLI for the same step at deploy time.
- Adds an empty `turbopack` config so Next 16 builds with Turbopack accept the wrapper.

## 0.5.4

- Depends on `@newtalaria/node` ^0.5.4 (`wrapDuckDB`, database wrappers split by driver).

## 0.5.3

- Server init continues traces on outgoing Node HTTP and `fetch` once tracing is on.
- Edge runtime: `captureMessage`, breadcrumbs on errors, and `setUser`, `setTag`, `setTags`, `setExtra`, and `setContext`.

## 0.5.2

- Release aligned with `@newtalaria/browser` 0.5.2. The client still records Web Vitals through `@newtalaria/browser`.

## 0.5.1

- Release aligned with `@newtalaria/browser` 0.5.1. No API changes.

## 0.5.0

- **Breaking:** Client, server, and edge init no longer accept `environment`. The edge runtime no longer defaults it to production. The API key decides the environment.

## 0.4.2

- Feature flags client parity with Dart (`Talaria.flags`).

## 0.4.1

- Package docs point at the marketing guides.

## 0.4.0

- Project policy from `POST /sdk/getConfig` controls tracing, replay, analytics, heatmaps, and the event sample rate.
- Init no longer accepts `enableTracing`, `tracesSampleRate`, `enableAnalytics`, replay sample rates, or `sampleRate`.
- With no cached policy, the SDK sends errors only. A removed project stays quiet for 24 hours.

## 0.3.1

- Depend on `@newtalaria/core`, `@newtalaria/node`, and `@newtalaria/react` 0.3.1 so App Router apps pick up remote SDK config and the shared event queue.

## 0.2.2

- Pull `@newtalaria/node` 0.2.1 and `@newtalaria/react` 0.2.1 so App Router apps get product analytics and identity stamping.

## 0.2.1

- Also listen for Navigation API `currentchange` so App Router route changes still start a new transaction if History is wrapped by Next.js.

## 0.2.0

- Initial Next.js adapter with `/client`, `/server`, `/edge`, and `/config` entrypoints.
- `initClient`, `initServer`, `captureRequestError`, `withServerAction`, `withRouteHandler`, `withTalariaConfig`.
