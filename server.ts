import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { checkAuthEmailExists, getSupabaseAdmin } from "./src/lib/authCheck";
import { handleRecoveryVerification, resolveClientIp, handlePasswordResetWithTicket } from "./src/lib/recoveryVerification";
import recoveryPhraseHandler from "./api/auth/recovery-phrase";
import githubCallbackHandler from "./api/auth/github/callback";
import gitlabInitHandler from "./api/auth/gitlab/init";
import gitlabCallbackHandler from "./api/auth/gitlab/callback";
import bitbucketInitHandler from "./api/auth/bitbucket/init";
import bitbucketCallbackHandler from "./api/auth/bitbucket/callback";
import vercelFunctionsHandler from "./api/functions/[name]";

dotenv.config({ path: '.env.local' });
dotenv.config();

export { checkAuthEmailExists };

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Securely evaluate trusted proxy hops (Cloud Run / reverse proxy)
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // Mirror Vercel's 4.5 MB request-body limit so oversized uploads fail the same way locally.
  app.use(express.json({ limit: "4.5mb" }));

  // Health check API
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Check if an email already belongs to an existing Supabase Auth user (authoritative duplicate check)
  app.all("/api/auth/check-email", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }

    const hasUrl = Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
    const hasServiceRoleKey = Boolean(
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ADMIN_KEY
    );
    const hasAnonKey = Boolean(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
    const match = url.match(/https?:\/\/([^.]+)\.supabase\.co/);
    const projectRef = match ? match[1] : (url ? "custom-url" : "missing");

    if (req.method === "GET") {
      return res.json({
        status: "ready",
        service: "check-email",
        env: {
          hasUrl,
          projectRef,
          hasServiceRoleKey,
          hasAnonKey,
        },
      });
    }

    const reqStart = Date.now();
    try {
      const email = req.body?.email || req.query?.email;
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ error: "Email is required" });
      }
      const normalizedEmail = email.trim().toLowerCase();
      console.log("[check-email] starting Supabase lookup");
      const exists = await checkAuthEmailExists(normalizedEmail, 4500);
      console.log(`[check-email] lookup completed in ${Date.now() - reqStart}ms: exists=${exists}`);
      return res.json({ exists, email: normalizedEmail });
    } catch (err: any) {
      const errorDuration = Date.now() - reqStart;
      if (err?.name === 'AuthCheckError') {
        if (err.code === 'ADMIN_CLIENT_UNAVAILABLE') {
          console.warn(`[check-email] service unavailable (${errorDuration}ms): ${err.message}`);
          return res.status(503).json({ error: "EMAIL_CHECK_UNAVAILABLE", reason: "ADMIN_CLIENT_UNAVAILABLE" });
        }
        if (err.code === 'LOOKUP_TIMEOUT') {
          console.warn(`[check-email] lookup timed out (${errorDuration}ms): ${err.message}`);
          return res.status(504).json({ error: "EMAIL_CHECK_TIMEOUT", reason: "LOOKUP_TIMEOUT" });
        }
      }
      console.error(`[check-email] error in /api/auth/check-email (${errorDuration}ms):`, err);
      return res.status(500).json({ error: "EMAIL_CHECK_FAILED" });
    }
  });

  // The signed-in person's recovery phrase: status, create (shown once), confirm (Done).
  app.all("/api/auth/recovery-phrase", (req, res) => recoveryPhraseHandler(req, res));

  // Account recovery, step 1: email + recovery phrase (trusted server backend)
  app.all("/api/auth/recovery/verify", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      return res.status(503).json({ error: "ADMIN_SERVICE_UNAVAILABLE" });
    }

    // Secure client IP extraction: Express evaluates trust proxy correctly from the right,
    // preventing attackers from spoofing X-Forwarded-For headers to bypass rate limits.
    const ip = req.ip || resolveClientIp(req.socket?.remoteAddress, req.headers["x-forwarded-for"], 1);

    const email = req.body?.email || req.body?.identifier;
    const phrase = req.body?.phrase;

    try {
      const result = await handleRecoveryVerification(admin, {
        identifier: email,
        phrase,
        ip,
      });

      // CRITICAL: Deliver the recovery ticket ONLY via secure HttpOnly cookie.
      // Plaintext recovery ticket is NEVER included in the response body.
      if (result.success && result.ticket) {
        const isProduction = process.env.NODE_ENV === "production";
        const isSecure = isProduction || req.secure || req.headers["x-forwarded-proto"] === "https";

        res.cookie("recovery_ticket", result.ticket, {
          httpOnly: true,
          secure: isSecure,
          sameSite: "strict",
          path: "/api/auth/recovery",
          maxAge: 15 * 60 * 1000, // 15 minutes
        });
      }

      // Response body contains ONLY non-secret fields: { success: true, expires_at: "..." }
      return res.status(result.status).json(result.body);
    } catch (err: any) {
      console.error("[recovery-verification] endpoint error");
      return res.status(500).json({ error: "RECOVERY_VERIFICATION_FAILED" });
    }
  });

  // Helper to extract cookie from request header
  function getCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
    if (!cookieHeader) return undefined;
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      // A malformed value (e.g. a stray "%") must not throw outside the handler's try block.
      return match[1];
    }
  }

  // Password reset endpoint using restricted recovery ticket (Phase 3)
  app.all("/api/auth/recovery/reset-password", async (req, res) => {
    // 1. Mandatory POST: reject GET and other methods
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      return res.sendStatus(204);
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed. POST is required." });
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      return res.status(503).json({ error: "ADMIN_SERVICE_UNAVAILABLE" });
    }

    // 2. Recovery ticket MUST come exclusively from HttpOnly cookie
    // The React application must NOT receive, read, store, or send plaintext recovery ticket
    const ticketFromCookie = getCookieValue(req.headers.cookie, "recovery_ticket");

    // Do NOT accept ticket as JSON field, query param, URL path, or Authorization header
    const ip = req.ip || resolveClientIp(req.socket?.remoteAddress, req.headers["x-forwarded-for"], 1);

    try {
      const result = await handlePasswordResetWithTicket(admin, {
        ticket: ticketFromCookie,
        newPassword: req.body?.newPassword,
        confirmPassword: req.body?.confirmPassword,
        ip,
        origin: req.headers["origin"] as string,
        referer: req.headers["referer"] as string,
        secFetchSite: req.headers["sec-fetch-site"] as string,
        method: req.method,
      });

      if (
        result.success ||
        (result.status === 400 && result.body?.error === "INVALID_RECOVERY_TICKET") ||
        (result.status === 500 && result.body?.error === "RECOVERY_TRANSACTION_UNCERTAIN")
      ) {
        // Clear recovery_ticket cookie immediately upon reset or when invalid/consumed
        const isProduction = process.env.NODE_ENV === "production";
        const isSecure = isProduction || req.secure || req.headers["x-forwarded-proto"] === "https";

        res.clearCookie("recovery_ticket", {
          path: "/api/auth/recovery",
          httpOnly: true,
          secure: isSecure,
          sameSite: "strict",
        });
      }

      return res.status(result.status).json(result.body);
    } catch (err: any) {
      console.error("[recovery-reset-password] endpoint error");
      return res.status(500).json({ error: "PASSWORD_RESET_FAILED" });
    }
  });

  // OAuth init & callback routes (GitHub, GitLab, Bitbucket): the same handlers Vercel deploys.
  app.all("/api/auth/github/callback", (req, res) => githubCallbackHandler(req, res));
  app.all("/api/auth/gitlab/init", (req, res) => gitlabInitHandler(req, res));
  app.all("/api/auth/gitlab/callback", (req, res) => gitlabCallbackHandler(req, res));
  app.all("/api/auth/bitbucket/init", (req, res) => bitbucketInitHandler(req, res));
  app.all("/api/auth/bitbucket/callback", (req, res) => bitbucketCallbackHandler(req, res));

  // Provider operations (fetch repos/PRs, store-provider-token, check/disconnect, github-init,
  // upload-ocr) all go through the Vercel dispatcher, so dev and production share one implementation.
  app.all(["/api/functions/:name", "/functions/v1/:name"], (req, res) => {
    req.query = { ...req.query, name: req.params.name };
    return vercelFunctionsHandler(req, res);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

