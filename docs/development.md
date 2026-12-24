# Development

How to work on Aether: commands, test layout, conventions. When to read it: before your first PR.

## Commands

| Command | Does |
| --- | --- |
| `npm run dev` | Start Express + the Vite dev-server middleware on <http://localhost:3000> |
| `AETHER_FAKE_PROVIDER=1 npm run dev` | Same, but defaulting to the deterministic Fake provider (no API keys needed) |
| `npm run lint` | Type-check (`tsc --noEmit`) — this **is** the lint step; there is no ESLint |
| `npm run build` | `node scripts/build.mjs` — Vite build + esbuild bundle of the server to `dist/server.cjs` |
| `npm start` | Run the production bundle (`node dist/server.cjs`; expects `NODE_ENV=production`) |
| `npm test` | Vitest, watch mode |
| `npm run test:run` | Vitest, single run |
| `npm run test:coverage` | Vitest with v8 coverage (thresholds enforced — see below) |
| `npm run test:ui` | Vitest with the interactive UI |
| `npm run test:e2e` | Playwright e2e (`e2e/`), auto-starts the dev server |
| `npm run test:e2e:ui` | Playwright e2e with the Playwright UI |
| `npm run smoke:prod` | `node scripts/smoke-prod.mjs` |
| `npm run clean` | `node scripts/clean.mjs` |

## Test layout

Vitest runs **two projects**, defined in `vitest.config.ts`:

- **`frontend`** — `environment: 'jsdom'`, matches `src/**/*.{test,spec}.{ts,tsx}`, setup file `src/test/setup.ts`.
- **`backend`** — `environment: 'node'`, matches `server/**/*.{test,spec}.ts` and `cli/**/*.{test,spec}.ts`, setup file `server/test/setup.ts`.

Tests are colocated next to source as `*.test.ts(x)`. Vitest `globals` are on, so `describe`/`it`/`expect` need no import.

Coverage thresholds of **80%** (branches/functions/lines/statements) are enforced on: `server/domain/**`, `server/lib/**`, `cli/**`, `src/hooks/**`, `src/stores/**`, `src/lib/**`. Set `COVERAGE_NO_THRESHOLDS=1` to generate the coverage report (e.g. for the Codecov `lcov` upload in CI) without enforcing these thresholds — real test failures still fail the build.

### Focused-test recipes

```bash
npx vitest run server/domain/dispatch/dispatch.service.test.ts   # one file
npx vitest run -t "rejects unsupported MIME"                     # by test name
npx vitest run --project backend                                 # only the backend project
npx vitest run --project frontend                                # only the frontend project
```

## Import paths

`@/*` aliases the repo root (configured in `tsconfig.json`, `vite.config.ts`, and `vitest.config.ts`). Imports are written from the root, e.g. `@/server/domain/...`, `@/src/stores/...`. TypeScript is strict, with `noUnusedLocals`/`noUnusedParameters` on; `noEmit` is set because Vite/esbuild — not `tsc` — produce the actual build output.

## Slice workflow

Work is organized as numbered **slices** on `feat/slice-N-*` branches (see `docs/superpowers/roadmap.md`); migration comments and tests reference slice numbers. New features go through the superpowers brainstorming → writing-plans → subagent-driven-development flow.

## `DISABLE_HMR`

`DISABLE_HMR=true` disables both Vite HMR and file watching. The conditional that implements this lives in `vite.config.ts`:

```ts
hmr: process.env.DISABLE_HMR !== 'true',
watch: process.env.DISABLE_HMR === 'true' ? null : {},
```

This exists so agent edits don't trigger a reload/flicker loop — it's intentional, not a bug to "fix".

## Confinement check

The `confine (lgw)` CI job shows that Aether, set up with an OpenAI-compatible endpoint pointing at an [LLM Enterprise Gateway](https://github.com/MichelePolo/LLMEnterpriseGateway), talks to the gateway and nothing else. It uses the gateway's `lgw confine` command, which runs Aether in a container on a Docker network with no way out except the gateway, records every other connection attempt, and reads the gateway's receipts for the key.

| Script | What it does |
| --- | --- |
| `scripts/ci/gateway-up.sh` | Downloads the released `lgw`, pinned in `ci.yml` by `LGW_VERSION` and checked against `LGW_SHA256` (the `lgw` line of the release's `SHA256SUMS`; update both together). Then it installs a throwaway gateway on the runner with its published images. It puts `fake-ollama.mjs` behind it as a local model, then creates a key for Aether and an Admin API token that reads the key's receipts. The secrets stay in files with mode 600 outside the checkout. |
| `scripts/ci/confine-dir.sh` | The folder for the downloaded `lgw`, the secrets and `confine.env`: `$CONFINE_DIR`, else `$RUNNER_TEMP/aether-confine` in CI, else `~/.cache/aether-confine`. Both scripts refuse a folder that is not yours or that others can write in. |
| `scripts/ci/confine-check.sh` | Runs `confine-app.mjs` inside `lgw confine` twice. Through the gateway with `--require-local`, the check passes only if Aether gets its answer, tries nothing else, and every receipt says a local model served the request. The control run uses an endpoint that reaches a provider directly: the check must fail with exit code 7 and name `api.provider.example:443`. |
| `scripts/ci/confine-app.mjs` | The Aether side, in the container: it starts the built server, adds the endpoint through the REST API with the `x-gateway-constraints: local` header, and sends one prompt with the CLI. |
| `scripts/ci/fake-ollama.mjs` | The model behind the gateway: Ollama's API for the gateway's provider test, and OpenAI chat completions (streaming too) that always answer `ok`. |

The check runs Aether with `AETHER_ANTHROPIC_OAUTH=0` ([configuration](reference/configuration.md)). Without it, Aether probes the Claude login on boot, and that probe is a request to Anthropic. A gateway-only deployment needs the same setting.

When the check fails with exit code 7, the report names the host and port Aether tried to reach. Find what opens that connection and fix it. If the connection is wanted, allow it with `lgw confine --allow` and write down why.

To run it locally (Linux amd64, Docker, jq), from the checkout:

```bash
npm run build
# the same values as the confine job in .github/workflows/ci.yml
export LGW_VERSION=0.7.0 LGW_SHA256=51f4fe54eb972d5b6cb2c217cc8e30173c150599d23a04485883b8caf2d24e8a
scripts/ci/gateway-up.sh && scripts/ci/confine-check.sh
# remove the throwaway gateway and its data
~/.cache/aether-confine/download/lgw --dir ~/.cache/aether-confine/aether-ci-gateway uninstall --purge-data --confirm
```

`gateway-up.sh` uses ports 18480 (the gateway) and 11500 (the fake Ollama): set `LGW_PORT` and `OLLAMA_PORT` if they are taken. The fake Ollama keeps running after the script ends, so stop it when you are done.

## Language of comments and docs

Some code comments and the audits under `docs/archive/` are written in Italian. This is expected and not a signal to translate.

## Sending a PR

See [`../CONTRIBUTING.md`](../CONTRIBUTING.md) for how changes land (PR-only, squash merge).
