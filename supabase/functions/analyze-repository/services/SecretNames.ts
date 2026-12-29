// ─── Secret names ────────────────────────────────────────────────
// Says what a detector match is and whose it is, in plain words, so the report
// can say "OpenAI API key, ends in …x7Qa, in apiKey" instead of "API Keys".
// Never returns the secret itself: at most its last 4 characters, and only for
// long random keys (never for passwords).

/** How the owner makes the leaked secret useless, which decides the "Do this yourself" step. */
export type RotateKind =
  | "service" // a key a service issued: make a new one there, delete the old one
  | "database" // a database password: change it at the database host
  | "own" // a value the app made up itself (JWT/session/encryption secret): pick a new random one
  | "password" // a password: change it everywhere it is used
  | "privateKey" // a private key: make a new key pair
  | "unknown"; // unclear where it came from

export interface SecretIdentity {
  /** Plain name, written to sit inside a sentence: "OpenAI API key", "password", "npm token". */
  name: string;
  /** Whose it is: the service or host that issued it, when known ("OpenAI", "Neon"). */
  owner?: string;
  /** The variable or setting it is assigned to, when the line shows one ("apiKey", "OPENAI_API_KEY"). */
  variable?: string;
  /** Its last 4 characters, for long random keys only, to tell two keys apart in a dashboard. */
  ending?: string;
  /** Other harmless detail that pins it down: "project abcdefghij", "host db.example.com". */
  detail?: string;
  rotate: RotateKind;
}

/** Services named in variable names (OPENAI_API_KEY, stripeSecret, GITHUB_TOKEN...). First match wins. */
const SERVICES: [RegExp, string][] = [
  [/openrouter/i, "OpenRouter"],
  [/openai/i, "OpenAI"],
  [/anthropic|claude/i, "Anthropic"],
  [/gemini|genai|generative_?ai|google_?ai|aistudio/i, "Google AI Studio"],
  [/firebase/i, "Firebase"],
  [/google|gcp|gmaps|youtube/i, "Google Cloud"],
  [/groq/i, "Groq"],
  [/hugging_?face|^hf_|_hf_|_hf$/i, "Hugging Face"],
  [/replicate/i, "Replicate"],
  [/mistral/i, "Mistral"],
  [/cohere/i, "Cohere"],
  [/deepseek/i, "DeepSeek"],
  [/perplexity|pplx/i, "Perplexity"],
  [/elevenlabs|eleven_labs|xi_api/i, "ElevenLabs"],
  [/pinecone/i, "Pinecone"],
  [/(?:^|_|[a-z])x_?ai(?:_|$|[A-Z])|grok/i, "xAI"],
  [/stripe/i, "Stripe"],
  [/paypal/i, "PayPal"],
  [/lemon_?squeezy/i, "Lemon Squeezy"],
  [/supabase/i, "Supabase"],
  [/clerk/i, "Clerk"],
  [/auth0/i, "Auth0"],
  [/github|^gh_|_gh_/i, "GitHub"],
  [/gitlab/i, "GitLab"],
  [/bitbucket/i, "Bitbucket"],
  [/vercel/i, "Vercel"],
  [/netlify/i, "Netlify"],
  [/cloudflare|^cf_/i, "Cloudflare"],
  [/(?:^|_|[a-z])aws(?:_|$|[A-Z])|amazon|^s3_|_s3_/i, "AWS"],
  [/azure/i, "Azure"],
  [/twilio/i, "Twilio"],
  [/sendgrid/i, "SendGrid"],
  [/resend/i, "Resend"],
  [/mailgun/i, "Mailgun"],
  [/postmark/i, "Postmark"],
  [/brevo|sendinblue/i, "Brevo"],
  [/slack/i, "Slack"],
  [/discord/i, "Discord"],
  [/telegram/i, "Telegram"],
  [/shopify/i, "Shopify"],
  [/algolia/i, "Algolia"],
  [/sentry/i, "Sentry"],
  [/cloudinary/i, "Cloudinary"],
  [/upstash/i, "Upstash"],
  [/(?:^|_)neon(?:_|$)|^neon[A-Z]/, "Neon"],
  [/mapbox/i, "Mapbox"],
  [/notion/i, "Notion"],
  [/airtable/i, "Airtable"],
  [/spotify/i, "Spotify"],
  [/twitter/i, "Twitter (X)"],
  [/facebook|instagram|whatsapp|(?:^|_)meta_/i, "Meta"],
  [/linkedin/i, "LinkedIn"],
  [/digital_?ocean/i, "DigitalOcean"],
  [/heroku/i, "Heroku"],
  [/railway/i, "Railway"],
  [/mongo/i, "MongoDB"],
];

/** Database hosts, from the address in a connection string. */
const DB_HOSTS: [RegExp, string][] = [
  [/(?:^|\.)supabase\.(?:co|com)$/i, "Supabase"],
  [/(?:^|\.)neon\.tech$/i, "Neon"],
  [/(?:^|\.)mongodb\.net$/i, "MongoDB Atlas"],
  [/(?:^|\.)upstash\.io$/i, "Upstash"],
  [/(?:^|\.)(?:rlwy\.net|railway\.app|railway\.internal)$/i, "Railway"],
  [/(?:^|\.)render\.com$/i, "Render"],
  [/(?:^|\.)(?:psdb\.cloud|planetscale\.com)$/i, "PlanetScale"],
  [/(?:^|\.)rds\.amazonaws\.com$/i, "AWS RDS"],
  [/(?:^|\.)aivencloud\.com$/i, "Aiven"],
  [/(?:^|\.)cockroachlabs\.cloud$/i, "CockroachDB Cloud"],
  [/(?:^|\.)(?:redislabs\.com|redis-cloud\.com|redns\.redis-cloud\.com)$/i, "Redis Cloud"],
  [/(?:^|\.)cloudamqp\.com$/i, "CloudAMQP"],
  [/(?:^|\.)database\.azure\.com$/i, "Azure"],
  [/(?:^|\.)digitalocean\.com$|(?:^|\.)db\.ondigitalocean\.com$/i, "DigitalOcean"],
  [/(?:^|\.)(?:turso\.io|aws\.turso\.io)$/i, "Turso"],
  [/(?:^|\.)xata\.sh$/i, "Xata"],
  [/(?:^|\.)prisma\.io$/i, "Prisma"],
];

/** Hosts of services that take a password or token in a web address (git remotes, registries, mail). */
const URL_HOSTS: [RegExp, string][] = [
  [/(?:^|\.)github\.com$/i, "GitHub"],
  [/(?:^|\.)gitlab\.com$/i, "GitLab"],
  [/(?:^|\.)bitbucket\.org$/i, "Bitbucket"],
  [/(?:^|\.)(?:dev\.azure\.com|visualstudio\.com)$/i, "Azure"],
  [/(?:^|\.)sendgrid\.net$/i, "SendGrid"],
  [/(?:^|\.)mailgun\.org$/i, "Mailgun"],
  [/(?:^|\.)postmarkapp\.com$/i, "Postmark"],
  [/(?:^|\.)(?:sendinblue|brevo)\.com$/i, "Brevo"],
  [/(?:^|\.)resend\.com$/i, "Resend"],
  [/(?:^|\.)(?:gmail|googlemail)\.com$/i, "Google"],
  [/(?:^|\.)amazonaws\.com$/i, "AWS"],
  [/(?:^|\.)npmjs\.(?:org|com)$/i, "npm"],
  [/(?:^|\.)pypi\.org$/i, "PyPI"],
  [/(?:^|\.)docker\.io$/i, "Docker Hub"],
  [/(?:^|\.)jfrog\.io$/i, "JFrog"],
];

const DB_ENGINES: [RegExp, string, string][] = [
  // [scheme, engine, what the password unlocks]
  [/^postgres/i, "PostgreSQL", "database password"],
  [/^(?:mysql|mariadb)/i, "MySQL", "database password"],
  [/^mongodb/i, "MongoDB", "database password"],
  [/^rediss?/i, "Redis", "password"],
  [/^amqps?/i, "RabbitMQ", "password"],
  [/^(?:mssql|sqlserver)/i, "SQL Server", "database password"],
  [/^cockroachdb/i, "CockroachDB", "database password"],
  [/^clickhouse/i, "ClickHouse", "database password"],
];

/** Last 4 characters, to tell keys apart; only for long random values. */
function endingOf(value: string): string | undefined {
  // A link's %-encoded padding (%3D is "=") is no part of the key to recognise it by.
  const v = value.replace(/(?:%3D)+$/i, "").replace(/[="'\s]+$/, "");
  return v.length >= 24 ? v.slice(-4) : undefined;
}

/**
 * The variable or setting the value is assigned to on its line: `apiKey: "…"`,
 * `OPENAI_API_KEY=…`, `"private_key": "…"`, `os.environ.setdefault("TOKEN", "…")`.
 */
export function variableBefore(lineText: string, startIndex: number): string | undefined {
  const before = lineText.slice(0, startIndex);
  const assigned = /([A-Za-z_$][\w$.-]{0,63})["'`\]]?\s*(?:===?|!==?|:=|=>|[:=])\s*["'`]?\s*$/.exec(before);
  if (assigned) return assigned[1].replace(/^\$/, "").replace(/^.*\./, "") || undefined;
  const argument = /\(\s*["']([A-Za-z_][A-Za-z0-9_]{1,63})["']\s*,\s*["']?\s*$/.exec(before);
  // A setting's name (setdefault("TOKEN", "…")), not an id passed first (twilio("AC0f3…", "…")):
  // words with at most a short number at the end.
  return argument && /^[A-Za-z_]+\d{0,2}$/.test(argument[1]) ? argument[1] : undefined;
}

export function ownerFromVariable(variable?: string): string | undefined {
  if (!variable) return undefined;
  return SERVICES.find(([re]) => re.test(variable))?.[1];
}

/**
 * What a value assigned to this variable is, from the variable's own words:
 * DB_PASSWORD -> database password, JWT_SECRET -> JWT signing secret,
 * STRIPE_SECRET_KEY -> Stripe secret key. `fallback` names it when the words say nothing.
 */
export function nameFromVariable(variable: string | undefined, fallback: string): SecretIdentity {
  const v = variable ?? "";
  const owner = ownerFromVariable(v);
  const withOwner = (kind: string, rotate: RotateKind = owner ? "service" : "unknown"): SecretIdentity => ({
    name: owner ? `${owner} ${kind}` : kind,
    ...(owner ? { owner } : {}),
    ...(variable ? { variable } : {}),
    rotate,
  });
  const own = (name: string): SecretIdentity => ({ name, ...(variable ? { variable } : {}), rotate: "own" });

  if (/password|passwd|passphrase|pwd|(?:^|_)pass(?:_|$)/i.test(v) || /[a-z]Pass$/.test(v)) {
    // "db" as its own part (DB_PASSWORD, dbPass, mongoDbPassword), not inside a word (feedback).
    if (/(?:^|[_.-])db|db(?:[_.-]|$)|database|datasource|postgres|pg_|mysql|mariadb|mongo|redis|sql/i.test(v) || /[a-z]D[Bb](?:[A-Z_]|$)/.test(v)) {
      return { ...withOwner("database password", "database"), rotate: "database" };
    }
    if (/smtp|mail|email|imap/i.test(v)) return withOwner("email password", "password");
    if (/admin|root|super/i.test(v)) return withOwner("admin password", "password");
    return withOwner("password", "password");
  }
  if (/service_?role/i.test(v)) {
    return { name: "Supabase service_role key", owner: "Supabase", ...(variable ? { variable } : {}), rotate: "service" };
  }
  if (/nextauth|auth_secret|better_?auth/i.test(v)) return own("NextAuth (Auth.js) secret");
  if (/jwt/i.test(v)) return own("JWT signing secret");
  if (/session|cookie/i.test(v)) return own("session secret");
  if (/django/i.test(v)) return own("Django secret key");
  if (/client_?secret|consumer_?secret|app_?secret|oauth/i.test(v)) return withOwner("OAuth client secret");
  if (/webhook|whsec|signing_?secret/i.test(v)) return withOwner("webhook signing secret");
  if (/encrypt|cipher|aes|master_?key|crypto_?key/i.test(v)) return own("encryption key");
  if (/signing|hmac/i.test(v)) return own("signing key");
  if (/private_?key|privkey|mnemonic|seed_?phrase|wallet/i.test(v)) {
    return { ...withOwner("private key", "privateKey"), rotate: "privateKey" };
  }
  if (/database_?url|db_?url|dsn|connection_?string|conn_?str/i.test(v)) {
    return { ...withOwner("database connection string", "database"), rotate: "database" };
  }
  if (/api_?key|apikey|api-key/i.test(v)) return withOwner("API key");
  if (/secret_?key|secretkey|secret-key/i.test(v)) return withOwner("secret key");
  if (/access_?key/i.test(v)) return withOwner("access key");
  if (/token/i.test(v)) return withOwner(/refresh/i.test(v) ? "refresh token" : "access token");
  if (/secret/i.test(v)) return withOwner("secret");
  if (/credential/i.test(v)) return withOwner("credentials");
  return withOwner(fallback);
}

/** Patterns that match a part of a web address rather than the whole of it. */
const URL_EMBEDDED = new Set(["slack-webhook-url", "discord-webhook-url", "url-password", "azure-sas-signature"]);

/** Secrets inside an Azure connection string (Name=value;Name=value): named by the setting the string is in. */
const CONNECTION_STRING = new Set(["azure-storage-key", "azure-shared-access-key"]);

/**
 * The keys a config line sits under, outermost first: YAML parent keys (lines above with less
 * indentation and no value of their own, at most 3) or an .ini [section].
 */
function configParents(lineText: string, linesBefore: string[]): string[] {
  const parents: string[] = [];
  let indent = /^[\t ]*(?:-[\t ]+)?/.exec(lineText)![0].replace(/-[\t ]+$/, "").length;
  for (let i = linesBefore.length - 1; i >= 0 && parents.length < 3; i--) {
    const line = linesBefore[i];
    if (!line.trim() || /^\s*[#;]/.test(line)) continue;
    const section = /^\s*\[([A-Za-z0-9_. -]{1,40})\]\s*$/.exec(line);
    if (section) {
      if (parents.length === 0) parents.push(section[1].trim().replace(/\s+/g, "_"));
      break;
    }
    const lineIndent = /^[\t ]*/.exec(line)![0].length;
    if (lineIndent >= indent) continue;
    const parent = /^[\t ]*(?:-[\t ]+)?["']?([A-Za-z0-9_.-]{1,40})["']?[\t ]*:[\t ]*(?:#.*)?$/.exec(line);
    if (!parent) break;
    parents.unshift(parent[1]);
    indent = lineIndent;
    if (indent === 0) break;
  }
  return parents;
}

/** Where an Azure connection string starts on the line, or -1. */
function connectionStringStart(lineText: string, startIndex: number): number {
  const before = lineText.slice(0, startIndex);
  const opening = Math.max(before.lastIndexOf('"'), before.lastIndexOf("'"), before.lastIndexOf("`"), before.search(/\S+$/) - 1);
  const first = /(?:DefaultEndpointsProtocol|Endpoint|HostName|BlobEndpoint|AccountName|SharedAccessKeyName)=/i.exec(before.slice(opening + 1));
  return first ? opening + 1 + first.index : -1;
}

const PRIVATE_KEY_TYPES: Record<string, string> = {
  RSA: "RSA private key",
  EC: "EC private key",
  DSA: "DSA private key",
  OPENSSH: "SSH private key",
  PGP: "PGP private key",
  ENCRYPTED: "encrypted private key",
};

/** Decodes a JWT's middle part; null when it is not one. */
export function jwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * What the match is and whose: from the pattern that matched, the value's own
 * prefix, and the variable it is assigned to.
 */
export function identifySecret(
  patternId: string,
  value: string,
  lineText: string,
  startIndex: number,
  /** The lines above, nearest last: a config file's sections and parent keys say whose a value is. */
  linesBefore: string[] = [],
): SecretIdentity {
  // A secret inside a web address (a webhook's path, a password before @host): the variable
  // is the one the whole address is assigned to.
  const urlStart = URL_EMBEDDED.has(patternId) ? lineText.lastIndexOf("://", startIndex) : -1;
  const addressStart = urlStart > 0 ? lineText.slice(0, urlStart).search(/[a-z][a-z0-9+.-]*$/i)
    : CONNECTION_STRING.has(patternId) ? connectionStringStart(lineText, startIndex) : -1;
  const variable = variableBefore(lineText, addressStart >= 0 ? addressStart : startIndex);
  const v = variable ? { variable } : {};
  const fromVar = (fallback: string) => nameFromVariable(variable, fallback);
  const service = (name: string, owner: string, extra: Partial<SecretIdentity> = {}): SecretIdentity => {
    const ending = endingOf(value);
    return { name, owner, ...v, ...(ending ? { ending } : {}), rotate: "service", ...extra };
  };

  switch (patternId) {
    case "private-key": {
      if (/["']?private_key["']?\s*:/.test(lineText.slice(0, startIndex))) {
        return { name: "Google service-account private key", owner: "Google Cloud", ...v, rotate: "service" };
      }
      const type = /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY/.exec(value)?.[1]?.trim().split(" ")[0] ?? "";
      return { name: PRIVATE_KEY_TYPES[type] ?? "private key", ...v, rotate: "privateKey" };
    }
    case "supabase-service-role-key": {
      const ref = jwtPayload(value)?.ref;
      return service("Supabase service_role key", "Supabase", {
        ...(typeof ref === "string" && /^[a-z0-9]{6,40}$/.test(ref) ? { detail: `project ${ref}` } : {}),
      });
    }
    case "supabase-token":
      return value.startsWith("sb_secret_")
        ? service("Supabase secret key", "Supabase")
        : service("Supabase personal access token", "Supabase");
    case "anthropic-api-key":
      return service(/^sk-ant-admin/.test(value) ? "Anthropic admin key" : "Anthropic (Claude) API key", "Anthropic");
    case "openrouter-api-key":
      return service("OpenRouter API key", "OpenRouter");
    case "openai-api-key":
      return service(
        /^sk-admin-/.test(value) ? "OpenAI admin key" : /^sk-svcacct-/.test(value) ? "OpenAI service-account key" : "OpenAI API key",
        "OpenAI",
      );
    case "google-api-key": {
      const words = variable ?? "";
      if (/gemini|genai|generative|google_?ai|aistudio/i.test(words)) return service("Google Gemini API key", "Google AI Studio");
      if (/firebase/i.test(words)) return service("Firebase web API key", "Firebase");
      if (/maps|places|geocod/i.test(words)) return service("Google Maps API key", "Google Cloud");
      if (/youtube/i.test(words)) return service("YouTube API key", "Google Cloud");
      return service("Google API key", "Google Cloud");
    }
    case "groq-api-key":
      return service("Groq API key", "Groq");
    case "huggingface-token":
      return service("Hugging Face access token", "Hugging Face");
    case "replicate-api-token":
      return service("Replicate API token", "Replicate");
    case "slack-token": {
      const kind = value.startsWith("xoxb-") ? "Slack bot token"
        : value.startsWith("xoxp-") ? "Slack user token"
        : value.startsWith("xapp-") ? "Slack app-level token"
        : value.startsWith("xoxe.") ? "Slack configuration token"
        : value.startsWith("xoxe-") ? "Slack refresh token"
        : "Slack token";
      return service(kind, "Slack");
    }
    case "slack-webhook-url":
      return service("Slack webhook URL", "Slack");
    case "discord-webhook-url":
      return service("Discord webhook URL", "Discord");
    case "discord-bot-token":
      return service("Discord bot token", "Discord");
    case "telegram-bot-token":
      return service("Telegram bot token", "Telegram", { detail: `bot ${value.split(":")[0]}` });
    case "sendgrid-api-key":
      return service("SendGrid API key", "SendGrid");
    case "resend-api-key":
      return service("Resend API key", "Resend");
    case "mailgun-api-key":
      return service("Mailgun API key", "Mailgun");
    case "twilio-auth-token":
      return service("Twilio auth token", "Twilio");
    case "gitlab-token": {
      const kind = /^gl(\w+)-/.exec(value)?.[1] ?? "";
      const names: Record<string, string> = {
        pat: "GitLab personal access token", dt: "GitLab deploy token", rt: "GitLab runner token",
        ptt: "GitLab pipeline trigger token", oas: "GitLab OAuth application secret", cbt: "GitLab CI/CD job token",
        ft: "GitLab feed token", imt: "GitLab incoming email token", agent: "GitLab agent token",
        soat: "GitLab SCIM token", ffct: "GitLab feature flags token",
      };
      return service(names[kind] ?? "GitLab token", "GitLab");
    }
    case "npm-access-token":
      return service("npm access token", "npm");
    case "pypi-token":
      return service(value.startsWith("pypi-AgENdGVzdC5weXBp") ? "TestPyPI API token" : "PyPI API token", "PyPI");
    case "digitalocean-token":
      return service(
        value.startsWith("doo_") ? "DigitalOcean OAuth token" : value.startsWith("dor_") ? "DigitalOcean refresh token" : "DigitalOcean personal access token",
        "DigitalOcean",
      );
    case "shopify-token": {
      const kind = value.slice(3, 5);
      return service(
        kind === "ss" ? "Shopify app shared secret" : kind === "ca" ? "Shopify custom app access token" : kind === "pa" ? "Shopify private app access token" : "Shopify Admin API access token",
        "Shopify",
      );
    }
    case "azure-storage-key": {
      const account = /AccountName=([a-z0-9]{3,24})/i.exec(lineText)?.[1];
      return { ...service("Azure storage account key", "Azure"), ...(account ? { detail: `account ${account}` } : {}) };
    }
    case "azure-shared-access-key": {
      const namespace = /sb:\/\/([a-z0-9-]+)\.servicebus\.windows\.net/i.exec(lineText)?.[1];
      const iotHub = /HostName=([a-z0-9-]+)\.azure-devices\.net/i.exec(lineText)?.[1];
      const name = iotHub ? "Azure IoT Hub key" : /EntityPath=|eventhub/i.test(lineText) ? "Azure Event Hubs key" : namespace ? "Azure Service Bus key" : "Azure shared access key";
      const where = iotHub ? `hub ${iotHub}` : namespace ? `namespace ${namespace}` : undefined;
      return { ...service(name, "Azure"), ...(where ? { detail: where } : {}) };
    }
    case "azure-sas-signature": {
      const account = /https?:\/\/([a-z0-9]{3,24})\.(?:blob|file|queue|table|dfs)\.core\.windows\.net/i.exec(lineText)?.[1];
      return { ...service("Azure SAS token", "Azure"), ...(account ? { detail: `account ${account}` } : {}) };
    }
    case "azure-client-secret":
      return service("Azure app client secret", "Azure");
    case "github-token": {
      const kind = value.startsWith("github_pat_") ? "GitHub fine-grained personal access token"
        : value.startsWith("gho_") ? "GitHub OAuth access token"
        : value.startsWith("ghu_") ? "GitHub App user access token"
        : value.startsWith("ghs_") ? "GitHub App installation token"
        : value.startsWith("ghr_") ? "GitHub refresh token"
        : "GitHub personal access token";
      return service(kind, "GitHub");
    }
    case "stripe-secret-key": {
      const live = /_live_/.test(value);
      const kind = value.startsWith("rk_") ? "restricted key" : "secret key";
      return service(`Stripe ${live ? "live" : "test-mode"} ${kind}`, "Stripe");
    }
    case "webhook-signing-secret": {
      const owner = ownerFromVariable(variable);
      return owner
        ? service(`${owner} webhook signing secret`, owner)
        : { name: "webhook signing secret (whsec_)", ...v, rotate: "unknown" };
    }
    case "aws-access-key":
      return service(value.startsWith("ASIA") ? "AWS temporary access key ID" : "AWS access key ID", "AWS");
    case "aws-secret-access-key": {
      // The 40-character shape is AWS's, but other secrets share it: trust a variable name that says otherwise.
      const named = nameFromVariable(variable, "");
      if (named.name && !/aws|amazon|secret_?access/i.test(variable ?? "")) {
        const ending = named.rotate === "service" || named.rotate === "unknown" ? endingOf(value) : undefined;
        return { ...named, ...(ending ? { ending } : {}) };
      }
      return service("AWS secret access key", "AWS");
    }
    case "generic-db-uri-password": {
      const uri = /^([a-z0-9+]+):\/\/[^:\s/@]*:[^@\s]+@([^\s/:?#"'`]+)/i.exec(value);
      const scheme = uri?.[1] ?? "";
      const host = uri?.[2] ?? "";
      const engine = DB_ENGINES.find(([re]) => re.test(scheme));
      const owner = /^mongodb\+srv$/i.test(scheme) && !host ? "MongoDB Atlas" : DB_HOSTS.find(([re]) => re.test(host))?.[1];
      return {
        name: engine ? `${engine[1]} ${engine[2]}` : "database password",
        ...(owner ? { owner } : {}),
        ...v,
        ...(host ? { detail: `host ${host}` } : {}),
        rotate: "database",
      };
    }
    case "url-password": {
      const scheme = /([a-z][a-z0-9+.-]*):\/\/[^:\s/@]*:$/i.exec(lineText.slice(0, startIndex))?.[1]?.toLowerCase() ?? "";
      const host = /^@([^\s/:?#"'`<>]+)/.exec(lineText.slice(startIndex + value.length))?.[1] ?? "";
      const owner = URL_HOSTS.find(([re]) => re.test(host))?.[1];
      const byScheme = /^smtps?$/.test(scheme) ? "email (SMTP) password"
        : /^(?:s?ftps?)$/.test(scheme) ? "FTP password"
        : scheme === "ssh" ? "SSH password"
        : undefined;
      const kind = owner
        ? `${owner} ${byScheme ?? "password or token"}`
        : byScheme ?? "password in a web address";
      return {
        name: kind,
        ...(owner ? { owner } : {}),
        ...v,
        ...(host ? { detail: `host ${host}` } : {}),
        rotate: owner ? "service" : "password",
      };
    }
    case "npm-auth-token":
      return { name: "npm token", owner: "npm", ...v, rotate: "service" };
    case "env-bearer-token":
      return fromVar("bearer token");
    case "hardcoded-password":
      return fromVar("password");
    case "generic-api-key":
      return fromVar("API key");
    case "hardcoded-secret":
      if (/^GOCSPX-/.test(value)) return service("Google OAuth client secret", "Google Cloud");
      return fromVar("secret");
    case "config-file-secret": {
      const key = /^[\t ]*(?:-[\t ]+)?["']?([A-Za-z0-9_.-]+)["']?[\t ]*[:=]/.exec(lineText)?.[1] ?? variable ?? "";
      const parents = configParents(lineText, linesBefore);
      // An environment variable (POSTGRES_PASSWORD) is found by its own name; a nested key by its path.
      const shown = /^[A-Z][A-Z0-9_]*$/.test(key) ? key : [...parents.slice(-2), key].join(".");
      const named = nameFromVariable([...parents, key].join("_").replace(/[.-]/g, "_"), "secret");
      const ending = named.rotate === "service" || named.rotate === "unknown" ? endingOf(value) : undefined;
      return { ...named, variable: shown, ...(ending ? { ending } : {}) };
    }
    case "env-file-secret":
    default:
      return fromVar("secret");
  }
}
