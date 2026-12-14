/**
 * Shared HTTP helpers for the Vercel serverless functions (and the local
 * Express dev server, which mounts the same handlers).
 *
 * Folder note: Vercel does not deploy files inside `_`-prefixed folders as
 * functions, so everything under `api/_lib` is bundled into the functions that
 * import it without counting toward the Hobby-plan function limit.
 *
 * Import note: the project is `"type": "module"`, so Vercel runs functions as
 * native ESM. Relative imports therefore MUST carry a `.js` extension
 * (TypeScript resolves `./http.js` to `./http.ts` at type-check time).
 */
import type { IncomingMessage, ServerResponse } from "node:http";

export interface ApiRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, unknown>;
}

export type ApiResponse = ServerResponse;

export type JsonBody = Record<string, unknown> | unknown[];

const DEFAULT_ALLOWED_HEADERS = "authorization, x-client-info, apikey, content-type";

/** Writes a JSON response. Never cached: these payloads are per-user. */
export function sendJson(res: ApiResponse, status: number, body: JsonBody): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

/** Issues a 302 redirect. */
export function redirect(res: ApiResponse, location: string): void {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

/**
 * Sets permissive CORS headers. Authentication on these endpoints uses a
 * bearer token (never cookies), so a wildcard origin does not enable CSRF.
 */
export function applyCors(res: ApiResponse, methods: string): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", methods);
  res.setHeader("Access-Control-Allow-Headers", DEFAULT_ALLOWED_HEADERS);
}

/** Answers a CORS preflight. Returns true when the request was handled. */
export function handlePreflight(req: ApiRequest, res: ApiResponse): boolean {
  if (req.method !== "OPTIONS") return false;
  res.statusCode = 204;
  res.end();
  return true;
}

/** Returns the request body as a plain object, whatever form the runtime left it in. */
export function parseBody(req: ApiRequest): Record<string, unknown> {
  let body: unknown = req.body;
  if (typeof body === "string" || body instanceof Uint8Array) {
    try {
      body = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
    } catch {
      return {};
    }
  }
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/**
 * Reads a scalar parameter from the JSON body, falling back to the query
 * string. Arrays and objects are rejected so that callers can never be handed
 * an unexpected type (e.g. `?owner[]=a&owner[]=b`).
 */
export function readParam(req: ApiRequest, body: Record<string, unknown>, name: string): string | undefined {
  const candidates = [body[name], req.query?.[name]];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/** Extracts the bearer token from the Authorization header, if any. */
export function getBearerToken(req: ApiRequest): string | null {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return null;
  const token = header.replace(/^Bearer\s+/i, "").trim();
  return token || null;
}

/** Returns a single header value as a string. */
export function getHeader(req: ApiRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** Returns a message that is safe to log (never the raw error object, which may carry request config). */
export function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return typeof err === "string" ? err : "Unknown error";
}
