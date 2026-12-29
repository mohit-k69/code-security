import { assert, assertEquals } from "https://deno.land/std@0.200.0/testing/asserts.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { PlaceholderRegistry } from "../PlaceholderRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { SensitiveDataSanitizer } from "../SensitiveDataSanitizer.ts";
import { SanitizationValidator } from "../SanitizationValidator.ts";
import { ContextPackage } from "../types.ts";

// Secrets of common services (Slack, Discord, Telegram, email and SMS, developer platforms),
// passwords in web addresses, Azure keys and unquoted values in config files.
// Values are generated at run time from a fixed seed, so this file holds no key-shaped
// literal (GitHub push protection blocks those) and every run tests the same values.
let seed = 20261230;
/** mulberry32: small, and without the repeating low bits of a plain linear generator. */
function next(): number {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rand(alphabet: string, n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) out += alphabet[Math.floor(next() * alphabet.length)];
  return out;
}
const AN = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const UP = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const HEX = "0123456789abcdef";
const DIGITS = "0123456789";
const URL64 = AN + "-_";

function pkg(files: { path: string; content: string }[]): ContextPackage {
  return {
    repository: "owner/repo",
    prNumber: 0,
    commitSha: "s",
    changedFiles: files.map((f) => ({ ...f, deleted: false })),
    fullRepositoryFiles: [],
    dependencies: [],
    missingDependencies: [],
    metadata: { totalFiles: files.length, totalChars: 0, truncated: false },
  };
}

function scan(path: string, content: string) {
  const context = pkg([{ path, content }]);
  const detection = new SensitiveDataDetector(new PatternRegistry()).detect(context);
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detection);
  // The same check the scan runs: nothing the detector knows is left after redaction.
  new SanitizationValidator(new SensitiveDataDetector(new PatternRegistry())).validate(context, sanitized);
  const findings = detection.secretDetectionReport.findings;
  return {
    findings,
    reported: findings.filter((f) => !f.notReported && !f.partOf),
    redacted: sanitized.changedFiles[0].content ?? "",
  };
}

interface Case {
  what: string;
  path: string;
  line: string;
  secret: string;
  patternId: string;
  name: string;
  owner?: string;
  /** The line after redaction, when the test pins it down. */
  redacted?: string;
  variable?: string;
}

// ── Group 1: Slack ──────────────────────────────────────────────
const slackBot = "xox" + "b-" + rand(DIGITS, 12) + "-" + rand(DIGITS, 13) + "-" + rand(AN, 24);
const slackUser = "xox" + "p-" + rand(DIGITS, 12) + "-" + rand(DIGITS, 12) + "-" + rand(DIGITS, 13) + "-" + rand(HEX, 32);
const slackApp = "xap" + "p-1-A" + rand(UP, 10) + "-" + rand(DIGITS, 13) + "-" + rand(HEX, 64);
const slackConfig = "xoxe.xox" + "p-1-" + rand(AN, 163);
const slackHookPath = "T" + rand(UP, 8) + "/B" + rand(UP, 10) + "/" + rand(AN, 24);

// ── Group 2: Discord and Telegram ───────────────────────────────
const discordId = "1" + rand(DIGITS, 18);
const discordHookPath = discordId + "/" + rand(URL64, 68);
const discordBot = btoa(rand("123456789", 1) + rand(DIGITS, 18)).replace(/=+$/, "") + "." + rand(URL64, 6) + "." + rand(URL64, 38);
const telegramBot = rand("123456789", 1) + rand(DIGITS, 9) + ":A" + rand(URL64, 34);

// ── Group 3: email and SMS services ─────────────────────────────
const sendgrid = "S" + "G." + rand(URL64, 22) + "." + rand(URL64, 43);
const resend = "r" + "e_" + rand(AN, 8) + "_" + rand(AN, 24);
const mailgunOld = "ke" + "y-" + rand(HEX, 32);
const mailgunNew = rand(HEX, 32) + "-" + rand(HEX, 8) + "-" + rand(HEX, 8);
const twilioSid = "A" + "C" + rand(HEX, 32);
const twilioToken = rand(HEX, 32);

// ── Group 4: developer platforms ────────────────────────────────
const gitlabPat = "gl" + "pat-" + rand(URL64, 20);
const gitlabRunner = "gl" + "rt-" + rand(URL64, 24);
const npmToken = "np" + "m_" + rand(AN, 36);
const pypiToken = "py" + "pi-AgEIcHlwaS5vcmc" + rand(URL64, 150);
const doToken = "do" + "p_v1_" + rand(HEX, 64);
const shopifyToken = "sh" + "pat_" + rand(HEX, 32);
const shopifySecret = "sh" + "pss_" + rand(HEX, 32);

// ── Group 5: passwords inside web addresses ─────────────────────
const gitPassword = rand(AN, 14) + "#" + rand(AN, 4);
const smtpPassword = rand(URL64, 30);
const ftpPassword = rand(AN, 12) + "!";
const proxyPassword = rand(AN, 16);

// ── Group 6: Azure ──────────────────────────────────────────────
const azureStorageKey = rand(B64, 86) + "==";
const azureBusKey = rand(B64, 43) + "=";
const azureSig = rand(AN, 30) + "%2B" + rand(AN, 10) + "%3D";
const azureClientSecret = rand(AN, 3) + "8" + "Q~" + rand(AN + "_~.-", 34).replace(/^[-~._]/, "a");

// ── Group 7: unquoted values in config files ────────────────────
const configPassword = rand(AN, 10) + "7" + rand(AN, 4);
const configKey = rand(AN, 32);
const k8sValue = btoa(rand(AN, 18));

const CASES: Case[] = [
  { what: "Slack bot token", path: "bot.js", line: `const app = new App({ token: "${slackBot}" });`, secret: slackBot, patternId: "slack-token", name: "Slack bot token", owner: "Slack", variable: "token", redacted: `const app = new App({ token: "<REDACTED_AUTH_TOKEN>" });` },
  { what: "Slack user token", path: "bot.py", line: `client = WebClient(token="${slackUser}")`, secret: slackUser, patternId: "slack-token", name: "Slack user token", owner: "Slack" },
  { what: "Slack app-level token", path: "bot.js", line: `appToken: '${slackApp}',`, secret: slackApp, patternId: "slack-token", name: "Slack app-level token", owner: "Slack" },
  { what: "Slack configuration token", path: "deploy.sh", line: `SLACK_CONFIG_TOKEN=${slackConfig} slack deploy`, secret: slackConfig, patternId: "slack-token", name: "Slack configuration token", owner: "Slack" },
  { what: "Slack webhook URL", path: "alerts.ts", line: `const SLACK_WEBHOOK = "https://hooks.slack.com/services/${slackHookPath}";`, secret: slackHookPath, patternId: "slack-webhook-url", name: "Slack webhook URL", owner: "Slack", variable: "SLACK_WEBHOOK", redacted: `const SLACK_WEBHOOK = "https://hooks.slack.com/services/<REDACTED_WEBHOOK>";` },
  { what: "Discord webhook URL", path: "notify.py", line: `DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/${discordHookPath}"`, secret: discordHookPath, patternId: "discord-webhook-url", name: "Discord webhook URL", owner: "Discord", variable: "DISCORD_WEBHOOK_URL", redacted: `DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/<REDACTED_WEBHOOK>"` },
  { what: "Discord webhook URL (old host, versioned API)", path: "notify.js", line: `fetch('https://discordapp.com/api/v10/webhooks/${discordHookPath}')`, secret: discordHookPath, patternId: "discord-webhook-url", name: "Discord webhook URL", owner: "Discord" },
  { what: "Discord bot token", path: "bot.js", line: `client.login("${discordBot}");`, secret: discordBot, patternId: "discord-bot-token", name: "Discord bot token", owner: "Discord", redacted: `client.login("<REDACTED_AUTH_TOKEN>");` },
  { what: "Telegram bot token", path: "bot.py", line: `bot = telebot.TeleBot("${telegramBot}")`, secret: telegramBot, patternId: "telegram-bot-token", name: "Telegram bot token", owner: "Telegram" },
  { what: "Telegram bot token in the API address", path: "bot.sh", line: `curl "https://api.telegram.org/bot${telegramBot}/sendMessage?chat_id=1&text=hi"`, secret: telegramBot, patternId: "telegram-bot-token", name: "Telegram bot token", owner: "Telegram", redacted: `curl "https://api.telegram.org/bot<REDACTED_AUTH_TOKEN>/sendMessage?chat_id=1&text=hi"` },
  { what: "SendGrid key", path: "mail.js", line: `sgMail.setApiKey("${sendgrid}");`, secret: sendgrid, patternId: "sendgrid-api-key", name: "SendGrid API key", owner: "SendGrid", redacted: `sgMail.setApiKey("<REDACTED_API_KEY>");` },
  { what: "Resend key", path: "mail.ts", line: `const resend = new Resend("${resend}");`, secret: resend, patternId: "resend-api-key", name: "Resend API key", owner: "Resend" },
  { what: "Mailgun key (key-)", path: "mail.py", line: `auth=("api", "${mailgunOld}")`, secret: mailgunOld, patternId: "mailgun-api-key", name: "Mailgun API key", owner: "Mailgun" },
  { what: "Mailgun key (new shape)", path: "mail.js", line: `const mailgun = new Mailgun(formData);\nconst mg = mailgun.client({ username: "api", key: "${mailgunNew}" });`, secret: mailgunNew, patternId: "mailgun-api-key", name: "Mailgun API key", owner: "Mailgun" },
  { what: "Twilio auth token as an argument", path: "sms.js", line: `const client = twilio("${twilioSid}", "${twilioToken}");`, secret: twilioToken, patternId: "twilio-auth-token", name: "Twilio auth token", owner: "Twilio", variable: undefined },
  { what: "Twilio auth token in a variable", path: "sms.py", line: `from twilio.rest import Client\n\naccount_sid = "${twilioSid}"\nauth_token = "${twilioToken}"\nclient = Client(account_sid, auth_token)`, secret: twilioToken, patternId: "twilio-auth-token", name: "Twilio auth token", owner: "Twilio", variable: "auth_token" },
  { what: "Twilio auth token in .env", path: ".env", line: `TWILIO_ACCOUNT_SID=${twilioSid}\nTWILIO_AUTH_TOKEN=${twilioToken}`, secret: twilioToken, patternId: "twilio-auth-token", name: "Twilio auth token", owner: "Twilio" },
  { what: "GitLab personal access token", path: "ci.sh", line: `curl --header "PRIVATE-TOKEN: ${gitlabPat}" https://gitlab.com/api/v4/projects`, secret: gitlabPat, patternId: "gitlab-token", name: "GitLab personal access token", owner: "GitLab" },
  { what: "GitLab runner token", path: "config.toml", line: `  token = "${gitlabRunner}"`, secret: gitlabRunner, patternId: "gitlab-token", name: "GitLab runner token", owner: "GitLab" },
  { what: "npm token in code", path: "publish.js", line: `const NPM_TOKEN = "${npmToken}";`, secret: npmToken, patternId: "npm-access-token", name: "npm access token", owner: "npm" },
  { what: "npm token in .npmrc", path: ".npmrc", line: `//registry.npmjs.org/:_authToken=${npmToken}`, secret: npmToken, patternId: "npm-access-token", name: "npm access token", owner: "npm", redacted: "//registry.npmjs.org/:_authToken=<REDACTED_AUTH_TOKEN>" },
  { what: "PyPI token", path: ".pypirc", line: `password = ${pypiToken}`, secret: pypiToken, patternId: "pypi-token", name: "PyPI API token", owner: "PyPI" },
  { what: "DigitalOcean token", path: "deploy.py", line: `client = Client(token="${doToken}")`, secret: doToken, patternId: "digitalocean-token", name: "DigitalOcean personal access token", owner: "DigitalOcean" },
  { what: "Shopify Admin API token", path: "shop.js", line: `headers: { "X-Shopify-Access-Token": "${shopifyToken}" },`, secret: shopifyToken, patternId: "shopify-token", name: "Shopify Admin API access token", owner: "Shopify" },
  { what: "Shopify shared secret", path: "shop.rb", line: `ShopifyAPI::Context.setup(api_secret_key: "${shopifySecret}")`, secret: shopifySecret, patternId: "shopify-token", name: "Shopify app shared secret", owner: "Shopify" },
  { what: "password in a GitHub remote", path: ".git-credentials", line: `https://deploy:${gitPassword}@github.com`, secret: gitPassword, patternId: "url-password", name: "GitHub password or token", owner: "GitHub", redacted: "https://deploy:<REDACTED_PASSWORD>@github.com" },
  { what: "password in an SMTP address", path: ".env", line: `SMTP_URL=smtp://apikey:${smtpPassword}@smtp.sendgrid.net:587`, secret: smtpPassword, patternId: "url-password", name: "SendGrid email (SMTP) password", owner: "SendGrid", variable: "SMTP_URL" },
  { what: "password in an FTP address", path: "deploy.py", line: `ftp = urlopen("ftp://admin:${ftpPassword}@files.mycompany.com/backup")`, secret: ftpPassword, patternId: "url-password", name: "FTP password", redacted: `ftp = urlopen("ftp://admin:<REDACTED_PASSWORD>@files.mycompany.com/backup")` },
  { what: "word-and-number password that does not count", path: "app.py", line: 'MQ = "https://svc:winter2931@mq.mycompany.com"', secret: "winter2931", patternId: "url-password", name: "password in a web address" },
  { what: "password in a proxy address", path: "client.py", line: `PROXY = "http://bob:${proxyPassword}@proxy.corp.net:3128"`, secret: proxyPassword, patternId: "url-password", name: "password in a web address", variable: "PROXY" },
  { what: "Azure storage connection string", path: "appsettings.json", line: `"Storage": "DefaultEndpointsProtocol=https;AccountName=shopfiles;AccountKey=${azureStorageKey};EndpointSuffix=core.windows.net"`, secret: azureStorageKey, patternId: "azure-storage-key", name: "Azure storage account key", owner: "Azure", variable: "Storage", redacted: `"Storage": "DefaultEndpointsProtocol=https;AccountName=shopfiles;AccountKey=<REDACTED_CLOUD_CREDENTIAL>;EndpointSuffix=core.windows.net"` },
  { what: "Azure storage key on its own", path: ".env", line: `AZURE_STORAGE_ACCOUNT=shopfiles\nAZURE_STORAGE_KEY=${azureStorageKey}`, secret: azureStorageKey, patternId: "azure-storage-key", name: "Azure storage account key", owner: "Azure", variable: "AZURE_STORAGE_KEY" },
  { what: "Azure Service Bus connection string", path: "worker.cs", line: `var conn = "Endpoint=sb://shop-bus.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=${azureBusKey}";`, secret: azureBusKey, patternId: "azure-shared-access-key", name: "Azure Service Bus key", owner: "Azure", variable: "conn" },
  { what: "Azure IoT Hub connection string", path: "device.py", line: `CONN = "HostName=shop-hub.azure-devices.net;DeviceId=door1;SharedAccessKey=${azureBusKey}"`, secret: azureBusKey, patternId: "azure-shared-access-key", name: "Azure IoT Hub key", owner: "Azure" },
  { what: "Azure SAS link", path: "upload.js", line: `const url = "https://shopfiles.blob.core.windows.net/photos?sv=2022-11-02&ss=b&srt=co&sp=rwdlac&se=2027-01-01T00:00:00Z&sig=${azureSig}";`, secret: azureSig, patternId: "azure-sas-signature", name: "Azure SAS token", owner: "Azure", variable: "url" },
  { what: "Azure storage connection string in .env", path: ".env", line: `AZURE_STORAGE_CONNECTION_STRING=DefaultEndpointsProtocol=https;AccountName=shopfiles;AccountKey=${azureStorageKey};EndpointSuffix=core.windows.net`, secret: azureStorageKey, patternId: "azure-storage-key", name: "Azure storage account key", owner: "Azure", variable: "AZURE_STORAGE_CONNECTION_STRING" },
  { what: "Azure app client secret", path: "auth.ts", line: `const clientSecret = "${azureClientSecret}";`, secret: azureClientSecret, patternId: "azure-client-secret", name: "Azure app client secret", owner: "Azure", variable: "clientSecret" },
  { what: "docker-compose environment list", path: "docker-compose.yml", line: `services:\n  db:\n    image: postgres:16\n    environment:\n      - POSTGRES_PASSWORD=${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "database password", variable: "POSTGRES_PASSWORD" },
  { what: "docker-compose environment map", path: "compose.yaml", line: `services:\n  mysql:\n    environment:\n      MYSQL_ROOT_PASSWORD: ${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "database password", variable: "MYSQL_ROOT_PASSWORD" },
  { what: "Spring .properties", path: "src/main/resources/application.properties", line: `spring.datasource.url=jdbc:postgresql://db:5432/shop\nspring.datasource.password=${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "database password", variable: "spring.datasource.password", redacted: "spring.datasource.url=jdbc:postgresql://db:5432/shop\nspring.datasource.password=<REDACTED_SECRET>" },
  { what: "Spring YAML, nested", path: "src/main/resources/application.yml", line: `spring:\n  datasource:\n    username: shop\n    password: ${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "database password", variable: "spring.datasource.password" },
  { what: ".ini section", path: "config.ini", line: `[database]\nhost = db.internal\npassword = ${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "database password", variable: "database.password" },
  { what: "mail password under its section", path: "config/settings.yaml", line: `mail:\n  smtp:\n    host: smtp.mycompany.com\n    password: ${configPassword}   # prod`, secret: configPassword, patternId: "config-file-secret", name: "email password", variable: "mail.smtp.password" },
  { what: "password under a key that only contains the letters db", path: "config.yml", line: `feedback:\n  password: ${configPassword}`, secret: configPassword, patternId: "config-file-secret", name: "password", variable: "feedback.password" },
  { what: "API key under a service's name", path: "config.yml", line: `stripe:\n  api_key: ${configKey}`, secret: configKey, patternId: "config-file-secret", name: "Stripe API key", owner: "Stripe", variable: "stripe.api_key" },
  { what: "OpenSSL literal password", path: "openssl.cnf", line: `secret = pass:${configPassword}`, secret: "pass:" + configPassword, patternId: "config-file-secret", name: "secret", variable: "secret" },
  { what: "Kubernetes Secret data", path: "k8s/secret.yaml", line: `kind: Secret\ndata:\n  password: ${k8sValue}`, secret: k8sValue, patternId: "config-file-secret", name: "password", variable: "data.password" },
];

// Doc placeholders and look-alikes: never reported, and code that is no secret stays as written.
const NOT_REPORTED: { what: string; path: string; line: string; unchanged?: boolean }[] = [
  { what: "Slack token placeholder", path: "README.md", line: "Set SLACK_BOT_TOKEN to xoxb-your-bot-token", unchanged: true },
  { what: "Slack docs token", path: "README.md", line: "token: xox" + "b-1234567890-1234567890123-abcdefghijklmnopqrstuvwx" },
  { what: "Slack docs webhook", path: "README.md", line: "https://hooks.slack.com/services/" + "T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX" },
  { what: "Slack webhook base URL", path: "alerts.ts", line: 'const base = "https://hooks.slack.com/services/";', unchanged: true },
  { what: "Discord docs webhook", path: "README.md", line: "https://discord.com/api/webhooks/" + "123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab" },
  { what: "Dotted code name shaped like a Discord token", path: "app.js", line: "x = MyApplicationComponentRegistry.render.someVeryLongPropertyNameForTesting1;", unchanged: true },
  { what: "Telegram docs token", path: "README.md", line: "TOKEN = '" + "110201543:" + "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'" },
  { what: "Telegram sequence token", path: "README.md", line: "TOKEN = '123456789:" + "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'" },
  { what: "Telegram token placeholder", path: "README.md", line: "bot = Bot('<YOUR_BOT_TOKEN>')", unchanged: true },
  { what: "snake_case name shaped like a Resend key", path: "util.py", line: "x = re_escape_specialCharactersInString(text)", unchanged: true },
  { what: "Mailgun public key", path: "mail.js", line: `const pub = "pubkey-${rand(HEX, 32)}";`, unchanged: true },
  { what: "Mailgun-shaped value with no Mailgun near", path: "ids.js", line: `const requestId = "${rand(HEX, 32)}-${rand(HEX, 8)}-${rand(HEX, 8)}";`, unchanged: true },
  { what: "md5 hash with no Twilio near", path: "cache.js", line: `const etag = "${rand(HEX, 32)}";`, unchanged: true },
  { what: "SendGrid docs key", path: "README.md", line: "SENDGRID_API_KEY=SG.xxxxxxxxxxxxxxxxxxxxxx.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
  // Group 4
  { what: "GitLab token placeholder", path: "README.md", line: "export GITLAB_TOKEN=glpat-xxxxxxxxxxxxxxxxxxxx" },
  { what: "npm token placeholder", path: "README.md", line: "NPM_TOKEN=npm_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX" },
  { what: "npm package name", path: "package.json", line: '"dependencies": { "npm_config_userconfig_resolver": "1.0.0" }', unchanged: true },
  { what: "DigitalOcean docs token", path: "README.md", line: "DIGITALOCEAN_TOKEN=do" + "p_v1_" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
  // Group 5
  { what: "docs address with a made-up password", path: "README.md", line: "git clone https://user:password@example.com/repo.git" },
  { what: "address built from settings", path: "ci.sh", line: "git push https://${GIT_USER}:${GIT_TOKEN}@github.com/me/app.git", unchanged: true },
  { what: "address with a shell variable", path: ".gitlab-ci.yml", line: "  - git clone https://oauth2:$CI_JOB_TOKEN@gitlab.com/me/app.git", unchanged: true },
  { what: "address with a placeholder", path: "README.md", line: "https://<user>:<token>@github.com/me/app.git", unchanged: true },
  { what: "token named only by a placeholder word", path: "README.md", line: "https://x-access-token:TOKEN@github.com/me/app.git" },
  { what: "README clone address with stand-in words", path: "README.md", line: "git clone https://username:password@github.com/me/repo.git" },
  { what: "README address with the word token", path: "README.md", line: "git clone https://oauth2:token@gitlab.com/me/repo.git" },
  { what: "address on this computer", path: "test.js", line: `fetch("http://admin:${rand(AN, 12)}@localhost:8080/api")` },
  { what: "port and path with an @ later on", path: "vite.config.js", line: 'const url = "http://localhost:3000/@vite/client";', unchanged: true },
  { what: "ssh address with a user only", path: "deploy.sh", line: "git clone ssh://git@github.com:22/me/app.git", unchanged: true },
  { what: "docs key made of a word and counting digits", path: "README.md", line: 'DOTENV_KEY="dotenv://:key_1234@dotenvx.com/vault/.env.vault?environment=prod"' },
  { what: "docs key counting past 9", path: "README.md", line: 'DOTENV_KEY="dotenv://:key_7890@dotenvx.com/vault/.env.vault"' },
  // Group 6
  { what: "Azure storage emulator's published key", path: "local.settings.json", line: '"AzureWebJobsStorage": "DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/' + 'K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1"' },
  { what: "lockfile hash next to an Azure package", path: "package-lock.json", line: `    "node_modules/@azure/storage-blob": {\n      "version": "12.17.0",\n      "integrity": "sha512-${rand(B64, 86)}==",`, unchanged: true },
  { what: "88-character value in a variable not named like a key", path: "fixtures.js", line: `// Azure upload test\nconst payload = "${rand(B64, 86)}==";`, unchanged: true },
  // Group 7
  { what: "config value from a setting", path: "application.yml", line: "  password: ${DB_PASSWORD}", unchanged: true },
  { what: "GitHub Actions secret", path: ".github/workflows/deploy.yml", line: "          token: ${{ secrets.GITHUB_TOKEN }}", unchanged: true },
  { what: "Home Assistant !secret", path: "configuration.yaml", line: "  password: !secret mqtt_password", unchanged: true },
  { what: "Kubernetes secretName", path: "k8s/ingress.yaml", line: "    - secretName: shop-tls-cert", unchanged: true },
  { what: "token lifetime", path: "config.yml", line: "  access_token_lifetime: 3600", unchanged: true },
  { what: "token lifetime with a unit", path: "config.yml", line: "  refresh_token_ttl: 86400s", unchanged: true },
  { what: "Jasypt encrypted value", path: "application.properties", line: "spring.datasource.password=ENC(G6N718UuyPE5bHyWKyuLQSm02auQPUtm)", unchanged: true },
  { what: "token address", path: "config.yml", line: "  tokenUrl: https://auth.mycompany.com/oauth/token", unchanged: true },
  { what: "default database password", path: "docker-compose.yml", line: "      - POSTGRES_PASSWORD=postgres", unchanged: true },
  { what: "translation of the word password", path: "locales/de.yml", line: "  password: Passwort", unchanged: true },
  { what: "placeholder password", path: "config.yml", line: "  password: <your-password>", unchanged: true },
  { what: "YAML anchor", path: "config.yml", line: "  api_key: &default_key", unchanged: true },
  { what: "OpenSSL sample password", path: "openssl.cnf", line: "secret = pass:insta # can be used for both client and server side", unchanged: true },
  { what: "OpenSSL password kept in a setting", path: "openssl.cnf", line: "secret = env:CA_PASSPHRASE", unchanged: true },
  { what: "help text with a command-line flag", path: "surface/create.yaml", line: "      --authorizer-token-secret-version=projects/myproj/secrets/api-pat/versions/1 \\", unchanged: true },
  { what: "module path with a colon and no space", path: "surface/create.yaml", line: "- googlecloudsdk.command_lib.api_key.hooks:ConstructServiceAccountName", unchanged: true },
  { what: "table format", path: "surface/list.yaml", line: "      token:label=TOKEN,", unchanged: true },
  { what: "where a secret is kept", path: "config.yaml", line: "  secret: projects/my-app/secrets/api-key/versions/3", unchanged: true },
  { what: "made-up config password", path: "config.yml", line: "  password: changeme123" },
  { what: "unquoted name in code is a variable", path: "app.js", line: "const opts = { password: userPasswordFromForm1 };", unchanged: true },
  { what: "sig= in a link that is not Azure's", path: "share.js", line: `const link = "https://cdn.example.org/file?expires=1700000000&sig=${rand(AN, 44)}";`, unchanged: true },
];

Deno.test("Secret services - each kind is found, named with its owner, and hidden", () => {
  for (const c of CASES) {
    const { findings, reported, redacted } = scan(c.path, c.line);
    const got = findings.map((f) => `${f.patternId}${f.notReported ? ` [${f.notReported}]` : ""}`).join(", ");
    assertEquals(reported.length, 1, `${c.what}: reported once (got ${got})`);
    assertEquals(reported[0].patternId, c.patternId, `${c.what}: pattern`);
    assertEquals(reported[0].identity?.name, c.name, `${c.what}: name`);
    assertEquals(reported[0].identity?.owner, c.owner, `${c.what}: owner`);
    if ("variable" in c) assertEquals(reported[0].identity?.variable, c.variable, `${c.what}: variable`);
    assert(!redacted.includes(c.secret), `${c.what}: value hidden`);
    assert(/<REDACTED_[A-Z_]+>/.test(redacted), `${c.what}: placeholder in its place`);
    if (c.redacted) assertEquals(redacted, c.redacted, `${c.what}: redacted line`);
  }
});

Deno.test("Secret services - a 32-hex session secret next to Twilio settings is not called a Twilio token", () => {
  const { reported } = scan(".env", `TWILIO_ACCOUNT_SID=${twilioSid}\nSESSION_SECRET=${rand(HEX, 32)}`);
  assertEquals(reported.length, 1);
  assertEquals(reported[0].identity?.name, "session secret");
});

Deno.test("Secret services - placeholders and look-alikes are not reported", () => {
  for (const c of NOT_REPORTED) {
    const { reported, redacted } = scan(c.path, c.line);
    assertEquals(reported.length, 0, `${c.what}: not reported (got ${reported.map((f) => f.identity?.name).join(", ")})`);
    if (c.unchanged) assertEquals(redacted, c.line, `${c.what}: left as written`);
  }
});
