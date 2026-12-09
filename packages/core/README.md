# `@newtalaria/core`

Shared ingest types, Serverpod transport, sampling, and scope for Talaria JavaScript SDKs.

Do **not** install this package directly. Use [`@newtalaria/browser`](https://www.npmjs.com/package/@newtalaria/browser), [`@newtalaria/react`](https://www.npmjs.com/package/@newtalaria/react), [`@newtalaria/nextjs`](https://www.npmjs.com/package/@newtalaria/nextjs), or [`@newtalaria/node`](https://www.npmjs.com/package/@newtalaria/node). The API key decides the environment.

Docs: [JavaScript SDK](https://www.newtalaria.com/docs/sdk/javascript)

## OpenAPI contract types

Vendored [OpenAPI 3.1](https://www.openapis.org/) types for the Talaria public REST API. Generated output lives in `src/contract/openapi.g.ts` (committed; do not edit by hand). The hand-written `src/contract/index.ts` re-exports `paths`, `components`, `operations`, schema aliases (for example `Incident`, `Project`, `Problem`), and helpers: `OperationId`, `SuccessResponse`, `RequestBody`, `QueryParams`, `PathParams`, and `ProblemDetails`.

Import from the dedicated subpath — not the package root entry — so `Event` does not clash with the DOM `Event` type:

```ts
import type { SuccessResponse, Incident } from '@newtalaria/core/contract';

type IncidentCreated = SuccessResponse<'createIncident'>;
```

Pinning is recorded in the repo root `contract/SOURCE.json` (upstream `dunatron/new_talaria` → `api/openapi/v1.yaml`, `sha256`, `info.version`, and `openapi-typescript` version). The vendored spec is `contract/v1.yaml`.

### Refresh after an API change

1. Copy the new `api/openapi/v1.yaml` from `new_talaria` into `contract/v1.yaml`.
2. Update `contract/SOURCE.json`: `commit`, `info.version`, and `sha256` of the vendored file (`shasum -a 256 contract/v1.yaml` on macOS).
3. From the monorepo root: `npm run contract:generate`, then `npm run contract:check`.

`contract:check` verifies the generator version pin, spec `sha256`, and that `openapi.g.ts` matches a fresh generation (byte compare). CI runs the same check plus `tsc` on `@newtalaria/core`.
