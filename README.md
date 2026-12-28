# Cody: code security review

Cody reviews code for security vulnerabilities. Users paste code, upload files or
screenshots, or connect GitHub, GitLab or Bitbucket and review pull requests.
Findings come from a checkpoint-based LLM review pipeline.

Live: https://codyreview.vercel.app

## Architecture

| Layer | Where | Notes |
| --- | --- | --- |
| React SPA | `src/` | Vite + Tailwind. Supabase Auth for sign-in. |
| Vercel functions | `api/` | OAuth flows, provider proxy (`api/functions/[name].ts`), recovery phrase + account recovery. |
| Shared server code | `api/_lib/` | Not deployed as functions (the `_` prefix), bundled into the functions that import it. |
| Supabase edge functions | `supabase/functions/` | Review pipeline (`analyze-repository`, `analyze-snippet`), picture reading (`read-picture`) and provider fetchers. All AI calls go through OpenRouter with the `OPENROUTER_API_KEY` secret. |
| Local dev server | `server.ts` | Express + Vite middleware. Mounts the same `api/` handlers that Vercel deploys. |

### Provider proxy

`supabase.functions.invoke(...)` in the client first calls the Supabase edge
function and, if that fails, falls back to `/api/functions/<name>` (see
`src/lib/supabase.ts`). Every `/api/functions/*` operation requires a Supabase
access token.

### Rules for code in `api/`

- **Relative imports must end in `.js`** (`import { sendJson } from "../_lib/http.js"`).
  The project is `"type": "module"`, so Vercel runs functions as native ESM, which
  does not resolve extensionless paths. TypeScript maps `.js` to the `.ts` source.
- Keep the function count within the Vercel plan limit: add operations to
  `api/functions/[name].ts` rather than new files, and shared code to `api/_lib/`.
- Origins used for redirects must go through `api/_lib/origins.ts`, never straight
  from a request header.

## Run locally

Prerequisites: Node.js 20+.

1. `npm ci`
2. Copy `.env.example` to `.env.local` and fill in the values.
3. `npm run dev` serves the app and API on http://localhost:3000.

## Checks

- `npm run lint` type-checks the app and, in strict mode, the server code in `api/`.
- `npm test` runs every test script. `npm run test:server-api` runs the behavioural
  tests for the provider API and OAuth flows.
