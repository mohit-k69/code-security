import { isEnvFile } from "./ReviewFiles.ts";
import { jwtPayload, variableBefore } from "./SecretNames.ts";

export interface DetectionPattern {
  id: string;
  name: string;
  category: string;
  regex: RegExp;
  description: string;
  examples: string[];
  enabled: boolean;
  /** Only scan files this returns true for. Omit to scan every file. */
  appliesTo?: (path: string) => boolean;
  /**
   * Keep a match only when this returns true (e.g. a JWT whose role is service_role).
   * `context` holds the match's line and the lines around it, for shapes that are
   * only a secret near a service's name (a Twilio auth token is 32 hex characters).
   */
  accept?: (value: string, context: MatchContext) => boolean;
}

export interface MatchContext {
  lineText: string;
  /** Where the match starts on its line (0-indexed). */
  startIndex: number;
  /** Up to 6 lines before and after the match's line, with it. */
  nearbyText: string;
}

export class PatternRegistry {
  public readonly version: string = "2.1";

  // High precision patterns to minimize false positives.
  // Order matters: when two matches overlap on a line, the earlier pattern wins, so
  // the patterns that name a service come before the broad ones (40-character AWS
  // secret, named variables, .env lines). Every category here must have a
  // placeholder in PlaceholderRegistry, or the match would not be hidden.
  private readonly patterns: DetectionPattern[] = [
    {
      id: "private-key",
      name: "Private Key",
      category: "Private Keys",
      // Any PEM private key: RSA, EC, DSA, OPENSSH, PGP, ENCRYPTED or plain PKCS #8
      // (the one in Google/Firebase service-account files). On a JSON line the key's
      // escaped body (\n...) and END marker are part of the match, so all of it is
      // hidden; in a .pem file the detector also hides the body lines that follow.
      regex: /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----(?:\\[nr](?:\\[nr]|[A-Za-z0-9+\/=: \t-])*)?/g,
      description: "Detects private key blocks of every type.",
      examples: ["-----BEGIN PRIVATE KEY-----", "-----BEGIN OPENSSH PRIVATE KEY-----"],
      enabled: true,
    },
    {
      id: "supabase-service-role-key",
      name: "Supabase service_role Key",
      category: "API Keys",
      // A JWT whose payload says role "service_role": full access to the database,
      // past every row-level rule. The public anon key (role "anon") is left alone.
      regex: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
      accept: (value) => jwtPayload(value)?.role === "service_role",
      description: "Detects Supabase service_role keys.",
      examples: ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig"],
      enabled: true,
    },
    {
      id: "supabase-token",
      name: "Supabase Token",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9])(?:sbp_(?:v0_)?[A-Za-z0-9]{32,}|sb_secret_[A-Za-z0-9_-]{20,})/g,
      description: "Detects Supabase personal access tokens and secret keys.",
      examples: ["sbp_<40 hex>", "sb_secret_<key>"],
      enabled: true,
    },
    {
      id: "anthropic-api-key",
      name: "Anthropic API Key",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9])sk-ant-[a-z]{2,8}\d{0,2}-[A-Za-z0-9_-]{32,}/g,
      description: "Detects Anthropic (Claude) API keys.",
      examples: ["sk-ant-api03-<key>"],
      enabled: true,
    },
    {
      id: "openrouter-api-key",
      name: "OpenRouter API Key",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9])sk-or-v1-[A-Za-z0-9]{32,}/g,
      description: "Detects OpenRouter API keys.",
      examples: ["sk-or-v1-<64 hex>"],
      enabled: true,
    },
    {
      id: "openai-api-key",
      name: "OpenAI API Key",
      category: "API Keys",
      // Project, service-account, admin and older user keys; the old 48-character
      // form only when nothing but letters and digits follow "sk-".
      regex: /(?<![A-Za-z0-9])sk-(?:(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}|[A-Za-z0-9]{48}(?![A-Za-z0-9_-]))/g,
      description: "Detects OpenAI API keys.",
      examples: ["sk-proj-<key>"],
      enabled: true,
    },
    {
      id: "google-api-key",
      name: "Google API Key",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
      description: "Detects Google API keys (Gemini, Maps, Firebase...).",
      examples: ["AIza<35 chars>"],
      enabled: true,
    },
    {
      id: "groq-api-key",
      name: "Groq API Key",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{40,}/g,
      description: "Detects Groq API keys.",
      examples: ["gsk_<52 chars>"],
      enabled: true,
    },
    {
      id: "huggingface-token",
      name: "Hugging Face Token",
      category: "Authentication Tokens",
      regex: /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{30,}/g,
      description: "Detects Hugging Face access tokens.",
      examples: ["hf_<34 chars>"],
      enabled: true,
    },
    {
      id: "replicate-api-token",
      name: "Replicate API Token",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9])r8_[A-Za-z0-9]{30,}/g,
      description: "Detects Replicate API tokens.",
      examples: ["r8_<37 chars>"],
      enabled: true,
    },
    {
      id: "slack-token",
      name: "Slack Token",
      category: "Authentication Tokens",
      // Bot (xoxb-), user (xoxp-), legacy (xoxa-, xoxr-, xoxo-, xoxs-) tokens: numeric ids, then the
      // secret part. Configuration (xoxe.xoxp-), refresh (xoxe-) and app-level (xapp-) tokens.
      // "xoxb-your-token" has no ids, so it is no match.
      regex: /(?<![A-Za-z0-9-])(?:xox[bpaors]-(?:\d+-)+[A-Za-z0-9]{16,}(?:-[A-Za-z0-9]+)*|xoxe\.xox[bp]-\d-[A-Za-z0-9]{100,}|xoxe-\d-[A-Za-z0-9]{100,}|xapp-\d-[A-Z0-9]{8,}-\d{8,}-[a-f0-9]{32,})/g,
      description: "Detects Slack bot, user, app-level and configuration tokens.",
      examples: ["xoxb-<team id>-<bot id>-<24 chars>", "xapp-1-<app id>-<id>-<64 hex>"],
      enabled: true,
    },
    {
      id: "slack-webhook-url",
      name: "Slack Webhook URL",
      category: "Webhook URLs",
      // hooks.slack.com/services/T…/B…/<secret> (and /workflows/, /triggers/). Only the part after
      // the path is hidden, so the code still reads as a Slack webhook.
      regex: /(?<=hooks\.slack\.com\/(?:services|workflows|triggers)\/)[A-Z][A-Z0-9]{6,}(?:\/[A-Za-z0-9]{6,}){0,2}\/[A-Za-z0-9]{16,}/g,
      description: "Detects Slack incoming webhook URLs.",
      examples: ["https://hooks.slack.com/services/T…/B…/…"],
      enabled: true,
    },
    {
      id: "discord-webhook-url",
      name: "Discord Webhook URL",
      category: "Webhook URLs",
      // discord.com/api/webhooks/<id>/<token> (also discordapp.com, ptb./canary., /api/v10/).
      // The id and token are hidden; the address before them stays.
      regex: /(?<=discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)\d{16,21}\/[A-Za-z0-9_-]{50,}/g,
      description: "Detects Discord webhook URLs.",
      examples: ["https://discord.com/api/webhooks/<id>/<token>"],
      enabled: true,
    },
    {
      id: "discord-bot-token",
      name: "Discord Bot Token",
      category: "Authentication Tokens",
      // <bot id in base64>.<timestamp>.<signature>. The first part must decode to a numeric id,
      // so dotted code names of the same length are no match.
      regex: /(?<![A-Za-z0-9_.-])[MNO][A-Za-z0-9_-]{22,27}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}(?![A-Za-z0-9_.-])/g,
      accept: (value) => isDiscordBotId(value.split(".")[0]),
      description: "Detects Discord bot tokens.",
      examples: ["<base64 id>.<6 chars>.<27-38 chars>"],
      enabled: true,
    },
    {
      id: "telegram-bot-token",
      name: "Telegram Bot Token",
      category: "Authentication Tokens",
      // <bot id>:<35 characters starting with A>, also right after "bot" in api.telegram.org/bot<token>/.
      // The check on what comes before the id is in accept: a regex that starts with it is slow.
      regex: /(?<!\d)\d{6,12}:A[A-Za-z0-9_-]{34}(?![A-Za-z0-9_-])/g,
      accept: (_value, { lineText, startIndex }) => {
        const before = lineText.slice(Math.max(0, startIndex - 3), startIndex);
        return before.endsWith("bot") || !/[A-Za-z_:-]$/.test(before);
      },
      description: "Detects Telegram bot tokens.",
      examples: ["123456789:AA<33 chars>"],
      enabled: true,
    },
    {
      id: "sendgrid-api-key",
      name: "SendGrid API Key",
      category: "API Keys",
      regex: /(?<![A-Za-z0-9_-])SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
      description: "Detects SendGrid API keys.",
      examples: ["SG.<22 chars>.<43 chars>"],
      enabled: true,
    },
    {
      id: "resend-api-key",
      name: "Resend API Key",
      category: "API Keys",
      // re_<id>_<secret>. A snake_case code name such as re_compile_patternForSomething has the
      // same outline, so a secret part made only of words is no match.
      regex: /(?<![A-Za-z0-9_])re_[A-Za-z0-9]{6,12}_[A-Za-z0-9]{16,40}(?![A-Za-z0-9_])/g,
      accept: (value) => !value.split("_").slice(1).every((part) => /^(?:[A-Z]?[a-z]+)+$/.test(part)),
      description: "Detects Resend API keys.",
      examples: ["re_<8 chars>_<24 chars>"],
      enabled: true,
    },
    {
      id: "mailgun-api-key",
      name: "Mailgun API Key",
      category: "API Keys",
      // key-<32 hex> (older keys; "pubkey-" is the public one and is no match), and the newer
      // <32 hex>-<8 hex>-<8 hex> keys, which count only near the word Mailgun.
      regex: /(?<![A-Za-z0-9-])(?:key-[0-9a-f]{32}|[0-9a-f]{32}-[0-9a-f]{8}-[0-9a-f]{8})(?![A-Za-z0-9-])/g,
      accept: (value, { nearbyText }) => value.startsWith("key-") || /mailgun/i.test(nearbyText),
      description: "Detects Mailgun API keys.",
      examples: ["key-<32 hex>"],
      enabled: true,
    },
    {
      id: "twilio-auth-token",
      name: "Twilio Auth Token",
      category: "Authentication Tokens",
      // 32 hex characters: a Twilio auth token only next to Twilio. On a line that names Twilio;
      // in a variable named like a token near Twilio code; or as a bare argument near it
      // (twilio(accountSid, "<token>")). Another 32-hex value nearby (an md5, a session secret
      // in TWILIO's .env neighbour) keeps its own name.
      regex: /(?<![A-Za-z0-9])[0-9a-f]{32}(?![A-Za-z0-9])/g,
      accept: (_value, { lineText, startIndex, nearbyText }) => {
        if (/twilio/i.test(lineText)) return true;
        if (!/twilio/i.test(nearbyText)) return false;
        const variable = variableBefore(lineText, startIndex);
        return variable ? /auth_?token|^token$/i.test(variable) : true;
      },
      description: "Detects Twilio auth tokens.",
      examples: ["twilio(accountSid, \"<32 hex>\")"],
      enabled: true,
    },
    {
      id: "gitlab-token",
      name: "GitLab Token",
      category: "Authentication Tokens",
      // glpat- (personal), gldt- (deploy), glrt- (runner), glptt- (pipeline trigger), gloas- (OAuth
      // app secret), glcbt- (CI job), glft- (feed), glimt- (incoming mail), glagent-, glsoat-, glffct-.
      regex: /(?<![A-Za-z0-9_-])gl(?:pat|dt|rt|ptt|oas|cbt|ft|imt|agent|soat|ffct)-[A-Za-z0-9_.-]{20,}/g,
      description: "Detects GitLab tokens.",
      examples: ["glpat-<20+ chars>"],
      enabled: true,
    },
    {
      id: "npm-access-token",
      name: "npm Access Token",
      category: "Authentication Tokens",
      regex: /(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
      description: "Detects npm access tokens anywhere (not only in .npmrc).",
      examples: ["npm_<36 chars>"],
      enabled: true,
    },
    {
      id: "pypi-token",
      name: "PyPI API Token",
      category: "Authentication Tokens",
      // A macaroon: pypi-AgEIcHlwaS5vcmc... (pypi.org) or pypi-AgENdGVzdC5weXBp... (test.pypi.org).
      regex: /(?<![A-Za-z0-9_-])pypi-Ag[A-Za-z0-9_-]{70,}/g,
      description: "Detects PyPI API tokens.",
      examples: ["pypi-AgEIcHlwaS5vcmc<…>"],
      enabled: true,
    },
    {
      id: "digitalocean-token",
      name: "DigitalOcean Token",
      category: "Authentication Tokens",
      // dop_v1_ (personal access), doo_v1_ (OAuth), dor_v1_ (refresh): 64 hex.
      regex: /(?<![A-Za-z0-9_])do[por]_v1_[a-f0-9]{64}(?![A-Za-z0-9])/g,
      description: "Detects DigitalOcean tokens.",
      examples: ["dop_v1_<64 hex>"],
      enabled: true,
    },
    {
      id: "shopify-token",
      name: "Shopify Token",
      category: "API Keys",
      // shpat_ (Admin API), shpca_ (custom app), shppa_ (private app), shpss_ (shared secret): 32 hex.
      regex: /(?<![A-Za-z0-9_])shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?![A-Za-z0-9])/g,
      description: "Detects Shopify access tokens and shared secrets.",
      examples: ["shpat_<32 hex>"],
      enabled: true,
    },
    {
      id: "azure-storage-key",
      name: "Azure Storage Account Key",
      category: "Cloud Credentials",
      // 64 bytes in base64: 86 characters and "==". In a connection string (AccountKey=...), or
      // in a variable named like a key near the word Azure or storage (AZURE_STORAGE_KEY=...).
      // sha512- hashes in lockfiles have the same shape and sit next to @azure/... packages.
      regex: /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{86}==(?![A-Za-z0-9+/=])/g,
      accept: (_value, { lineText, startIndex, nearbyText }) => {
        const before = lineText.slice(Math.max(0, startIndex - 11), startIndex);
        if (/AccountKey=$/i.test(before)) return true;
        if (/sha\d{3}-$/i.test(before)) return false;
        const variable = variableBefore(lineText, startIndex) ?? "";
        return /key|secret|credential/i.test(variable) && /azure|storage|accountkey/i.test(variable + "\n" + nearbyText);
      },
      description: "Detects Azure storage account keys.",
      examples: ["AccountKey=<86 chars>=="],
      enabled: true,
    },
    {
      id: "azure-shared-access-key",
      name: "Azure Shared Access Key",
      category: "Cloud Credentials",
      // Service Bus, Event Hubs and IoT Hub connection strings: SharedAccessKey=<32 bytes in base64>.
      regex: /(?<=SharedAccessKey=)[A-Za-z0-9+/]{42,43}=/g,
      description: "Detects Azure Service Bus, Event Hubs and IoT Hub shared access keys.",
      examples: ["SharedAccessKey=<43 chars>="],
      enabled: true,
    },
    {
      id: "azure-sas-signature",
      name: "Azure SAS Token",
      category: "Cloud Credentials",
      // The signature of a shared access signature link (...?sv=2022-11-02&...&sig=<signature>):
      // only near Azure's own parts of it (sv=<date>, core.windows.net, SharedAccessSignature).
      regex: /(?<=[?&;]sig=)[A-Za-z0-9%+/=]{40,120}/g,
      accept: (_value, { lineText, nearbyText }) =>
        /[?&;]sv=\d{4}-\d{2}-\d{2}|\.core\.windows\.net|SharedAccessSignature/i.test(lineText) ||
        /\.core\.windows\.net|SharedAccessSignature/i.test(nearbyText),
      description: "Detects Azure shared access signature (SAS) tokens.",
      examples: ["?sv=2022-11-02&ss=b&sig=<signature>"],
      enabled: true,
    },
    {
      id: "azure-client-secret",
      name: "Azure App Client Secret",
      category: "Cloud Credentials",
      // Microsoft Entra (Azure AD) app secrets: three characters, a digit, "Q~", then 31-34 more.
      regex: /(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![A-Za-z0-9_~.-])/g,
      description: "Detects Microsoft Entra (Azure AD) application client secrets.",
      examples: ["abc8Q~<34 chars>"],
      enabled: true,
    },
    {
      id: "github-token",
      name: "GitHub Token",
      category: "Authentication Tokens",
      // Classic (ghp_), fine-grained (github_pat_), OAuth (gho_), app (ghu_, ghs_) and refresh (ghr_) tokens.
      regex: /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g,
      description: "Detects GitHub tokens of every kind.",
      examples: ["ghp_<36 chars>", "github_pat_<82 chars>"],
      enabled: true,
    },
    {
      id: "stripe-secret-key",
      name: "Stripe Secret Key",
      category: "API Keys",
      // Secret (sk_) and restricted (rk_) keys, live or test mode.
      regex: /(?<![A-Za-z0-9])(?:sk|rk)_(?:live|test)_[0-9a-zA-Z_\-]{14,}/g,
      description: "Detects Stripe secret and restricted keys.",
      examples: ["sk_live_1234567890abcdefghijklmn", "sk_live_TEST_SECRET_123456789"],
      enabled: true,
    },
    {
      id: "webhook-signing-secret",
      name: "Webhook Signing Secret",
      category: "App Secrets",
      // whsec_: Stripe, and Svix (which Clerk and Resend use).
      regex: /(?<![A-Za-z0-9])whsec_[A-Za-z0-9+\/=]{24,}/g,
      description: "Detects webhook signing secrets (whsec_).",
      examples: ["whsec_<32 chars>"],
      enabled: true,
    },
    {
      id: "aws-access-key",
      name: "AWS Access Key ID",
      category: "Cloud Credentials",
      regex: /(A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}/g,
      description: "Detects standard AWS Access Key IDs.",
      examples: ["AKIAIOSFODNN7EXAMPLE"],
      enabled: true,
    },
    {
      id: "aws-secret-access-key",
      name: "AWS Secret Access Key",
      category: "Cloud Credentials",
      // Requires exactly 40 base64 chars, and at least one non-hex char to avoid matching git hashes.
      // The lookahead checks the 40 chars first and reads the rest of the line only when they are all
      // hex: the same matches as (?=.*[g-zG-Z/+]), which took ~40 s on one long minified line.
      regex: /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]{0,39}[g-zG-Z/+]|[A-Za-z0-9/+=]{40}.*[g-zG-Z/+])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g,
      description: "Detects standard AWS Secret Access Keys.",
      examples: ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"],
      enabled: true,
    },
    {
      id: "generic-api-key",
      name: "Hardcoded API Key",
      category: "API Keys",
      regex: /(?<=(?:api_key|apikey|api-key|secret_key|secretkey|secret-key|auth_token|access_token|private_token)\s*[:=]\s*["'])(?:[a-zA-Z0-9_\-\.]{16,})(?=["'])/gi,
      description: "Detects explicitly assigned hardcoded API keys and credentials.",
      examples: ['const API_KEY = "sk_live_TEST_SECRET_123456789"'],
      enabled: true,
    },
    {
      id: "generic-db-uri-password",
      name: "Database URI with Password",
      category: "Database Credentials",
      // Connection strings with a password: postgres://user:password@host...,
      // mongodb+srv://, rediss://, postgresql+psycopg2:// (a driver after +), and
      // redis://:password@host (no user name). Ends at a quote, so the code around it stays.
      regex: /(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?|mssql|sqlserver|cockroachdb|clickhouse)(?:\+[a-z0-9]+)?:\/\/[^:\s\/@"'`]*:([^@\s"'`]+)@[^\s"'`]+/g,
      description: "Detects embedded passwords in database connection URIs.",
      examples: ["postgres://admin:secret123@localhost:5432/db"],
      enabled: true,
    },
    {
      id: "url-password",
      name: "Password in a Web Address",
      category: "Passwords",
      // scheme://user:password@host for any scheme the database rule above does not cover
      // (https, smtp, ftp, ssh, git+https...). Only the password is hidden: the user and host stay.
      // A password holds no "/" or "@" (they must be %-encoded), which keeps out host:port/path@x.
      // ${VAR}, <placeholder> and %s are not values.
      regex: /(?<=\b[a-z][a-z0-9+.-]{1,20}:\/\/[^:\s/@"'`<>]{0,64}:)(?![$<{%])[^@\s/"'`<>]{3,}(?=@[A-Za-z0-9[])/gi,
      description: "Detects passwords written into web addresses.",
      examples: ["https://user:…@host"],
      enabled: true,
    },
    {
      id: "hardcoded-password",
      name: "Hardcoded Password",
      category: "Passwords",
      // A password written into code: `password = "…"`, `dbPassword: '…'`, `pwd := "…"`,
      // and `password === "…"` (a login that compares with a fixed password).
      // Not in .env files (their own rule covers them). Hashes ($2b$...),
      // placeholders (<...>) and text with spaces are not values.
      regex: /(?<=(?:password|passwd|passphrase|pwd)[A-Za-z0-9_]*["']?\s*(?:===?|!==?|:=|[:=])\s*["'`])(?![<$])[^"'`\s<>]{6,}(?=["'`])/gi,
      description: "Detects passwords written into code.",
      examples: ['const password = "…"'],
      enabled: true,
      appliesTo: (path) => !isEnvFile(path),
    },
    {
      id: "hardcoded-secret",
      name: "Hardcoded Secret",
      category: "App Secrets",
      // A secret written into code by name: JWT_SECRET, clientSecret, SESSION_SECRET,
      // encryptionKey, signingKey, PRIVATE_KEY (a wallet's hex key)... Values of 8+ characters.
      regex: /(?<=(?:secret|encryption_?key|signing_?key|master_?key|private_?key)[A-Za-z0-9_]*["']?\s*(?:===?|!==?|:=|[:=])\s*["'`])(?![<$])[^"'`\s<>]{8,}(?=["'`])/gi,
      description: "Detects secrets written into code by name.",
      examples: ['const JWT_SECRET = "…"'],
      enabled: true,
      appliesTo: (path) => !isEnvFile(path),
    },
    {
      id: "env-bearer-token",
      name: "Generic Bearer Token",
      category: "Authentication Tokens",
      regex: /Bearer\s+[a-zA-Z0-9\-\._~+/]+=*/g,
      description: "Detects Bearer authorization tokens.",
      examples: ["Bearer eyJhbGciOiJIUzI1NiIsIn..."],
      enabled: true,
    },
    {
      id: "env-file-secret",
      name: "Secret in .env File",
      category: "Environment Secrets",
      // NAME=value lines whose name says secret. .env files only: in code the same
      // shape is usually `KEY = process.env.KEY`, which is not a secret. Placeholder
      // values (your-key-here, xxx, changeme, <...>) and local addresses are skipped.
      regex: /(?<=^\s*(?:export\s+)?[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|SERVICE_ROLE|CREDENTIALS?|DATABASE_URL|DB_URL|DSN)[A-Za-z0-9_]*\s*=\s*["']?)(?![^\s"'#]*(?:your|xxx|change_?me|replace|placeholder|example|dummy|sample|localhost|127\.0\.0\.1|<|\$\{))[^\s"'#]{8,}/gi,
      description: "Detects secret values written in committed .env files.",
      examples: ["OPENAI_API_KEY=sk-proj-abc123...", "SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOi..."],
      enabled: true,
      appliesTo: isEnvFile,
    },
    {
      id: "config-file-secret",
      name: "Secret in a Config File",
      category: "App Secrets",
      // Unquoted values in YAML (docker-compose included), .properties, .ini, .cfg, .conf and
      // .cnf files, by the setting's name: `password: …`, `spring.datasource.password=…`,
      // `  - POSTGRES_PASSWORD=…` (a compose list), `api_key = …`. Quoted values are left to the
      // rules for code. Not values: templates (${VAR}, {{ }}, %(name)s, <…>), YAML tags (!secret,
      // !Ref), anchors and aliases (&name, *name), block markers (|, >) and lists ([…]).
      // The name starts with a letter (a --flag in help text is no setting), and a colon needs a
      // space after it, as YAML asks (module.api_key.hooks:Name is one plain value).
      // The first character is checked before the look back, and every part of the name has a
      // length cap, so a long line costs a fixed amount per character.
      regex: /(?=[^$<{%!&*|>"'`\[\s])(?<=^[\t ]{0,40}(?:-[\t ]{1,4})?["']?(?:[A-Za-z_][A-Za-z0-9_.-]{0,80})?(?:password|passwd|passphrase|pwd|secret|token|api[_.-]?key|apikey|access[_.-]?key|private[_.-]?key|credentials?)[A-Za-z0-9_.-]{0,80}["']?[\t ]{0,20}(?:=[\t ]{0,20}|:[\t ]{1,20}))[^\s"'`]{6,}/gi,
      description: "Detects secret values written unquoted in YAML, .properties and .ini-style config files.",
      examples: ["password: …", "spring.datasource.password=…", "- POSTGRES_PASSWORD=…"],
      enabled: true,
      appliesTo: isConfigFile,
    },
    {
      id: "npm-auth-token",
      name: "npm Registry Token",
      category: "Authentication Tokens",
      regex: /(?<=_authToken\s*=\s*)(?![$<])[^\s"'<>]{8,}/g,
      // Skips ${VAR} references and <REDACTED_...> placeholders, so a redacted file scans clean.
      description: "Detects npm registry auth tokens, usually in .npmrc.",
      examples: ["//registry.npmjs.org/:_authToken=npm_abc123..."],
      enabled: true,
    }
  ];

  /**
   * Exposes only the enabled patterns.
   * The detector must not know how or where patterns are stored.
   */
  public getEnabledPatterns(): DetectionPattern[] {
    return this.patterns.filter(p => p.enabled);
  }
}

/** YAML (docker-compose included), .properties and .ini-style settings files. */
export function isConfigFile(path: string): boolean {
  return /\.(?:ya?ml|properties|ini|cfg|conf|cnf)$/i.test(path.split("?")[0]);
}

/** A Discord token's first part: the bot's numeric id, base64-encoded. */
function isDiscordBotId(part: string): boolean {
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return /^\d{16,21}$/.test(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    return false;
  }
}
