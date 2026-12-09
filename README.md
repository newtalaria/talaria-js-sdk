# Talaria JavaScript SDKs

Official npm packages for [Talaria](https://www.newtalaria.com) — exceptions, session replay, and optional APM traces.

| If you are building… | Package | Docs |
| --- | --- | --- |
| A vanilla browser app or script tag | [`@newtalaria/browser`](https://www.npmjs.com/package/@newtalaria/browser) | [Guide](https://www.newtalaria.com/docs/sdk/javascript) |
| A React SPA | [`@newtalaria/react`](https://www.npmjs.com/package/@newtalaria/react) | [Guide](https://www.newtalaria.com/docs/sdk/react) |
| Next.js 14 / 15 / 16 | [`@newtalaria/nextjs`](https://www.npmjs.com/package/@newtalaria/nextjs) | [Guide](https://www.newtalaria.com/docs/sdk/nextjs) |
| A Node.js service | [`@newtalaria/node`](https://www.npmjs.com/package/@newtalaria/node) | [Guide](https://www.newtalaria.com/docs/sdk/node) |

Each adapter depends on shared packages. You do not need to install `@newtalaria/core` yourself.

```bash
npm install @newtalaria/browser
npm install @newtalaria/react
npm install @newtalaria/nextjs
npm install @newtalaria/node
```

Source: [github.com/newtalaria/talaria-js-sdk](https://github.com/newtalaria/talaria-js-sdk) · Dashboard: [one.newtalaria.com](https://one.newtalaria.com)

## What you get

- Batched ingest to `POST /v1/events` and (when tracing is on) `POST /v1/spans`
- `Authorization: Bearer` with `tal_pk_` / `tal_sk_` keys (CRC32 checksum)
- Server-side fingerprinting — the SDK never computes issue groups
- Tracing **off** until you opt in (`enableTracing` / `tracesSampleRate`)
- Browser session replay (rrweb) on `@newtalaria/browser` and the React / Next client surfaces

## Examples

Clone this repo and install one app. Each example installs the published npm packages.

```bash
git clone https://github.com/newtalaria/talaria-js-sdk.git
cd talaria-js-sdk/examples/vanilla   # or examples/react or examples/next
cp .env.example .env                 # Next: .env.local
npm install
npm run dev
```

See [examples/README.md](examples/README.md).

## Develop

```bash
npm install
npm test
npm run test:browser
npm run build
npm run contract:generate   # regenerate OpenAPI types (after updating contract/v1.yaml)
npm run contract:check      # drift gate: spec pin + openapi.g.ts byte compare
```

## License

MIT
