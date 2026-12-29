// ─── Secret report text ──────────────────────────────────────────
// The report entry for a secret the detector found: which secret it is, whose,
// where, what someone could do with it, and how to make it useless. Built from
// the match's identity (SecretNames), never from the value: at most the last 4
// characters of a long random key appear, to tell it apart in a dashboard.

import type { SecretIdentity } from "./SecretNames.ts";

/** Services billed by use, where a leaked key turns into charges. */
const PAID_BY_USE = new Set([
  "OpenAI", "Anthropic", "OpenRouter", "Google AI Studio", "Groq", "Replicate", "Hugging Face",
  "Mistral", "Cohere", "DeepSeek", "Perplexity", "ElevenLabs", "xAI", "AWS", "Google Cloud", "DigitalOcean",
]);

/** Services that send email for the app: a leaked key sends mail as you. */
const EMAIL_SERVICES = new Set(["SendGrid", "Resend", "Mailgun", "Postmark", "Brevo"]);

/** Initialisms said with a leading vowel sound: an RSA key, an SSH key, an MFA code. */
const VOWEL_SOUND_INITIAL = /^[AEFHILMNORSX][A-Z]+\b/;

/** "an OpenAI API key", "a Stripe live secret key", "an RSA private key", "an npm token". */
export function withArticle(name: string): string {
  const an = VOWEL_SOUND_INITIAL.test(name) || /^(?:npm\b|x[A-Z])/.test(name) || /^[aeiou]/i.test(name) && !/^(?:uni|use|one)/i.test(name);
  return `${an ? "an" : "a"} ${name}`;
}

export function capFirst(text: string): string {
  return /^npm\b/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

/** What the person can be told about it in brackets: "project abc, ends in …x7Qa". */
function pinpoint(s: SecretIdentity): string {
  const parts = [s.detail, s.ending ? `ends in …${s.ending}` : undefined].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

/** What someone who copies it can do. */
function riskSentence(s: SecretIdentity): string {
  const name = s.name.toLowerCase();
  if (/service_role|supabase secret key/.test(name)) {
    return "Anyone who has it can read, change or delete everything in your Supabase database, past every access rule.";
  }
  if (s.owner && EMAIL_SERVICES.has(s.owner) && s.rotate === "service") {
    return `Anyone who has it can send email as you through ${s.owner}, such as phishing that looks like it comes from your domain.`;
  }
  if (s.owner === "Shopify" && s.rotate === "service") {
    return "Anyone who has it can read and change your store: orders, products and customer details.";
  }
  if ((s.owner === "npm" || s.owner === "PyPI") && s.rotate === "service") {
    return `Anyone who has it can publish new versions of your packages on ${s.owner}, which everyone who installs them would run.`;
  }
  if (s.owner === "Twilio" && s.rotate === "service") {
    return "Anyone who has it can send texts and make calls from your Twilio numbers, charged to your account.";
  }
  if (s.owner === "Azure" && s.rotate === "service") {
    if (/storage account key/.test(name)) return "Anyone who has it can read, change and delete everything in your Azure storage account.";
    if (/sas token/.test(name)) return "Anyone who has the whole link can use your Azure storage as it allows, until it expires.";
    if (/iot hub/.test(name)) return "Anyone who has it can control your Azure IoT Hub and the devices on it.";
    if (/service bus|event hubs|shared access/.test(name)) return "Anyone who has it can read and send messages on your Azure queues and event streams.";
    if (/client secret/.test(name)) return "Anyone who has it can sign in to Azure as your app and do whatever the app is allowed to.";
  }
  if (/bot token/.test(name)) {
    return `Anyone who has it can take over your ${s.owner ?? ""} bot: read what people send it and send messages as it.`.replace("your  bot", "your bot");
  }
  if (/webhook url/.test(name)) {
    return `Anyone who has it can post messages into your ${s.owner ?? "chat"} channel, which people there will trust.`;
  }
  switch (s.rotate) {
    case "service":
      return s.owner
        ? `Anyone who has it can use it to act as you on ${s.owner}${PAID_BY_USE.has(s.owner) ? ", and run up charges on your account" : ""}.`
        : "Anyone who has it can use it as you.";
    case "database":
      return `Anyone who has it can sign in to ${s.owner ? `your ${s.owner} database` : "the database"} and read or change its data.`;
    case "own":
      if (/jwt|session|nextauth|auth\.js/.test(name)) return "Anyone who has it can make their own login tokens and sign in as any user.";
      if (/encryption/.test(name)) return "Anyone who has it can decrypt the data it protects.";
      return "Anyone who has it can forge what your app signs or checks with it.";
    case "password": {
      const host = /^host (\S+)$/.exec(s.detail ?? "")?.[1];
      return host
        ? `Anyone who can read this code can sign in to ${host} with it.`
        : "Anyone who can read this code can use this password.";
    }
    case "privateKey":
      return /ssh/.test(name)
        ? "Anyone who has it can log in wherever this key is trusted."
        : "Anyone who has it can act as its owner, or read what it protects.";
    default:
      return "Anyone who can read this code can use it.";
  }
}

export interface SecretFindingText {
  title: string;
  description: string;
  suggestion: string;
}

/**
 * Title, explanation and fix for one found secret. `envFile`: it sits in a committed
 * settings file (.env), which is a leak in itself.
 */
export function secretFindingText(s: SecretIdentity, file: string, line: number, envFile: boolean): SecretFindingText {
  const where = `${file} on line ${line}${s.variable ? `, in ${s.variable}` : ""}`;
  const fileName = file.split("/").pop() || file;
  const found = envFile
    ? `${capFirst(withArticle(s.name))}${pinpoint(s)} is saved in ${where}, a settings file committed to the repository.`
    : `${capFirst(withArticle(s.name))}${pinpoint(s)} is written in ${where}.`;
  return {
    title: `${capFirst(s.name)} found in ${envFile ? fileName : file}`,
    description: `${found} ${riskSentence(s)} It was hidden before your code was reviewed.`,
    // For the fix prompt a coding tool follows: code changes only. Replacing the key is a
    // step for the person, which the report's "Do this yourself" part builds from `rotate`.
    suggestion: envFile
      ? `Delete ${fileName} from the repository and add it to .gitignore, so the file is no longer committed.`
      : `Move the ${s.name} out of the code: read it from an environment variable on the server, never in code that runs in the browser.`,
  };
}
