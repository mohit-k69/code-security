/**
 * AI provider time limits. The first limit covers the reply starting; the total limit also
 * covers reading the reply, so a reply that stalls after its headers ends as a TIMEOUT (that
 * one check "couldn't finish") instead of holding the scan until the platform stops it.
 * Uses a fake fetch; no network.
 */
import { assertEquals } from "https://deno.land/std@0.220.0/assert/mod.ts";
import { OpenRouterProvider } from "../providers/OpenRouterProvider.ts";
import { GeminiProvider } from "../providers/GeminiProvider.ts";
import { ProviderError } from "../providers/ProviderError.ts";

type FakeFetch = (init: RequestInit) => Promise<Response>;

function withFetch(fake: FakeFetch, fn: () => Promise<void>) {
  return async () => {
    const original = globalThis.fetch;
    const keys = ["OPENROUTER_API_KEY", "GEMINI_API_KEY"];
    const saved = keys.map((k) => Deno.env.get(k));
    keys.forEach((k) => Deno.env.set(k, "test-key"));
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => fake(init ?? {})) as typeof fetch;
    try {
      await fn();
    } finally {
      globalThis.fetch = original;
      keys.forEach((k, i) => (saved[i] === undefined ? Deno.env.delete(k) : Deno.env.set(k, saved[i]!)));
    }
  };
}

const encoder = new TextEncoder();

/** A reply with this status whose body sends `first`, then `rest` after `restAfterMs` (never, if null). */
function replyWithBody(status: number, first: string, rest: string, restAfterMs: number | null): FakeFetch {
  return (init) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(first));
        const timer = restAfterMs === null ? undefined : setTimeout(() => {
          controller.enqueue(encoder.encode(rest));
          controller.close();
        }, restAfterMs);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          controller.error(new DOMException("The signal has been aborted", "AbortError"));
        });
      },
    });
    return Promise.resolve(new Response(body, { status, headers: { "content-type": "application/json" } }));
  };
}

/** Headers never arrive; the request only ends when it is aborted. */
const noReply: FakeFetch = (init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("The signal has been aborted", "AbortError")));
  });

async function errorOf(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ProviderError) return e;
    throw e;
  }
  throw new Error("expected the call to fail");
}

const openRouterReply = JSON.stringify({ choices: [{ message: { content: '{"verdict":"PASS"}' } }] });
const geminiReply = JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"verdict":"PASS"}' }] } }] });

function shortLimits<T extends { timeoutMs: number; totalTimeoutMs: number }>(p: T): T {
  p.timeoutMs = 40;
  p.totalTimeoutMs = 80;
  return p;
}

Deno.test("OpenRouter: a reply that stalls after its headers ends as a timeout", withFetch(
  replyWithBody(200, '{"choices":', "", null),
  async () => {
    const err = await errorOf(shortLimits(new OpenRouterProvider("m")).generateContent("s", "u"));
    assertEquals(err.type, "TIMEOUT");
  },
));

Deno.test("OpenRouter: a reply that never starts ends as a timeout", withFetch(noReply, async () => {
  const err = await errorOf(shortLimits(new OpenRouterProvider("m")).generateContent("s", "u"));
  assertEquals(err.type, "TIMEOUT");
}));

Deno.test("OpenRouter: a reply that finishes within the total limit is read as before", withFetch(
  replyWithBody(200, openRouterReply.slice(0, 10), openRouterReply.slice(10), 10),
  async () => {
    const res = await shortLimits(new OpenRouterProvider("m")).generateContent("s", "u");
    assertEquals(res.text, '{"verdict":"PASS"}');
  },
));

Deno.test("OpenRouter: a stalled error body keeps the status's error type", withFetch(
  replyWithBody(429, "slow", "", null),
  async () => {
    const err = await errorOf(shortLimits(new OpenRouterProvider("m")).generateContent("s", "u"));
    assertEquals(err.type, "RATE_LIMIT");
  },
));

Deno.test("OpenRouter: a broken reply is still an invalid response, not a timeout", withFetch(
  replyWithBody(200, "{not json", "", 0),
  async () => {
    const err = await errorOf(shortLimits(new OpenRouterProvider("m")).generateContent("s", "u"));
    assertEquals(err.type, "INVALID_RESPONSE");
  },
));

Deno.test("Gemini: a reply that stalls after its headers ends as a timeout", withFetch(
  replyWithBody(200, '{"candidates":', "", null),
  async () => {
    const err = await errorOf(shortLimits(new GeminiProvider("m")).generateContent("s", "u"));
    assertEquals(err.type, "TIMEOUT");
  },
));

Deno.test("Gemini: a reply that finishes within the total limit is read as before", withFetch(
  replyWithBody(200, geminiReply.slice(0, 10), geminiReply.slice(10), 10),
  async () => {
    const res = await shortLimits(new GeminiProvider("m")).generateContent("s", "u");
    assertEquals(res.text, '{"verdict":"PASS"}');
  },
));
