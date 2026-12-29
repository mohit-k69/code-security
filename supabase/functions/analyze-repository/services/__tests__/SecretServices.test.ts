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
];

Deno.test("Secret services - each kind is found, named with its owner, and hidden", () => {
  for (const c of CASES) {
    const { findings, reported, redacted } = scan(c.path, c.line);
    const got = findings.map((f) => `${f.patternId}${f.notReported ? ` [${f.notReported}]` : ""}`).join(", ");
    assertEquals(reported.length, 1, `${c.what}: reported once (got ${got})`);
    assertEquals(reported[0].patternId, c.patternId, `${c.what}: pattern`);
    assertEquals(reported[0].identity?.name, c.name, `${c.what}: name`);
    assertEquals(reported[0].identity?.owner, c.owner, `${c.what}: owner`);
    if (c.variable) assertEquals(reported[0].identity?.variable, c.variable, `${c.what}: variable`);
    assert(!redacted.includes(c.secret), `${c.what}: value hidden`);
    assert(/<REDACTED_[A-Z_]+>/.test(redacted), `${c.what}: placeholder in its place`);
    if (c.redacted) assertEquals(redacted, c.redacted, `${c.what}: redacted line`);
  }
});

Deno.test("Secret services - placeholders and look-alikes are not reported", () => {
  for (const c of NOT_REPORTED) {
    const { reported, redacted } = scan(c.path, c.line);
    assertEquals(reported.length, 0, `${c.what}: not reported (got ${reported.map((f) => f.identity?.name).join(", ")})`);
    if (c.unchanged) assertEquals(redacted, c.line, `${c.what}: left as written`);
  }
});
