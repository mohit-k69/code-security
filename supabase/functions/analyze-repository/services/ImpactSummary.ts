/**
 * "What this means for you": one short plain-language explanation of what the problems found
 * could mean for the person, written by the model from those problems alone.
 *
 * The model gets only the findings (their descriptions and impacts, which come from redacted
 * code), never the code itself. It cites each problem as [f1], [f2]…; the report maps those ids
 * back to the findings, so the screen can show the issue numbers. Anything that fails here
 * leaves the summary out: the report then shows each issue's own impact instead, never stock text.
 */
import type { ILLMProvider } from "../orchestrator/providers/ILLMProvider.ts";

export interface ImpactParagraph {
  /** A few words that open the paragraph, shown in bold. */
  lead?: string;
  /** Plain sentences, citing problems as [f1]. */
  text: string;
}

export interface ImpactSummary {
  paragraphs: ImpactParagraph[];
  bottomLine?: string;
  /** Citation id ("f1") -> findingId. */
  refs: Record<string, string>;
}

interface SummaryInput {
  findingId: string;
  severity: string;
  vulnerabilityClass?: string;
  description?: string;
  impact?: string;
  primaryLocation?: { file?: string; line?: number };
}

/** The most problems given to the model; more are left to the issue list. */
export const MAX_SUMMARY_FINDINGS = 12;
const SUMMARY_TIMEOUT_MS = 30000;
const MAX_TEXT = 700;
const MAX_LEAD = 80;
const MAX_BOTTOM = 240;

export const IMPACT_SUMMARY_SYSTEM = `You explain the results of a code security review to someone who builds apps with AI coding tools and is not a security expert.

You get the problems that were found, each with an id like f1. Write what they could mean for this person, their app and their users.

Rules:
- Use only what the problems say. Add no harm, goal or consequence that their text does not support. Don't add stock harms such as "hijack sessions", "take over your app" or "steal all your data" unless a problem's own text names them.
- Never say one problem causes, enables or makes another worse unless the text of one of them says exactly that. Problems that don't share a cause go in separate sentences or paragraphs, with no "because" or "also lets" between them.
- Name each problem you write about in plain words (for example "the leaked Stripe key" or "the missing ownership check") and cite it right after with its id in square brackets, one id per bracket, like [f1] or [f2] [f3]. Cover the most serious problems first; group problems only when they lead to the same harm.
- No jargon. Never write CWE numbers, tool names, or anything about how the review was done.
- 1 to 4 paragraphs. Each has a lead of 2 to 7 words and 1 to 3 short sentences. At most 170 words in all.
- Then one bottom line: a single plain sentence of at most 25 words that sums up the harms named above, without adding any. No "fully", "completely", "everything" or "all".

Answer with JSON only: {"paragraphs":[{"lead":"...","text":"..."}],"bottomLine":"..."}`;

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

/** The findings the model sees, most severe first, with their citation ids. */
export function summaryInputs(findings: SummaryInput[]): Array<{ ref: string; finding: SummaryInput }> {
  return [...findings]
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3))
    .slice(0, MAX_SUMMARY_FINDINGS)
    .map((finding, i) => ({ ref: `f${i + 1}`, finding }));
}

function oneLine(text: unknown, max: number): string {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function buildImpactPrompt(inputs: Array<{ ref: string; finding: SummaryInput }>): string {
  const blocks = inputs.map(({ ref, finding }) => {
    const where = finding.primaryLocation?.file
      ? ` · ${finding.primaryLocation.file}${finding.primaryLocation.line ? ` line ${finding.primaryLocation.line}` : ""}`
      : "";
    const lines = [`[${ref}] severity: ${finding.severity}${finding.vulnerabilityClass ? ` · kind: ${finding.vulnerabilityClass}` : ""}${where}`];
    if (finding.description) lines.push(`What was found: ${oneLine(finding.description, 600)}`);
    if (finding.impact) lines.push(`What could happen: ${oneLine(finding.impact, 400)}`);
    return lines.join("\n");
  });
  return `Problems found (${inputs.length}):\n\n${blocks.join("\n\n")}`;
}

/** Sweeping words that claim more than the problems show. */
const OVERCLAIM = /\b(?:fully|completely|entire(?:ly)?|everything|all (?:of )?(?:your |the )?(?:security|data|checks|users)|take ?over (?:your|the) (?:whole |entire )?(?:app|application|site))\b/i;

/** Text that would say how the review works, which the report must never show. */
const REVEALS_REVIEW = /\b(?:checkpoints?|checkers?|scanners?|CWE-?\d+|OWASP|prompt|model|LLM)\b/i;

/** Parses and checks the model's answer; null when it can't be used as it is. */
export function parseImpactSummary(text: string, refs: Record<string, string>): ImpactSummary | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: any;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!raw || !Array.isArray(raw.paragraphs)) return null;

  // Keep only citations of problems the model was given.
  // [f2, f3] or [f2 and f3] become [f2] [f3]; ids it was not given are dropped.
  const cleanRefs = (s: string) => s.replace(/\s*\[\s*(f\d+(?:\s*(?:,|;|&|and)\s*f\d+)*)\s*\]/gi, (_m, ids: string) =>
    (ids.match(/f\d+/gi) || []).map(id => id.toLowerCase()).filter(id => refs[id]).map(id => ` [${id}]`).join(""));
  const paragraphs: ImpactParagraph[] = [];
  for (const p of raw.paragraphs.slice(0, 5)) {
    const body = typeof p?.text === "string" ? cleanRefs(oneLine(p.text, MAX_TEXT)) : "";
    if (!body) continue;
    const lead = typeof p?.lead === "string" ? oneLine(p.lead, MAX_LEAD).replace(/[.:]+$/, "") : "";
    paragraphs.push(lead ? { lead, text: body } : { text: body });
  }
  if (!paragraphs.length) return null;
  let bottomLine = typeof raw.bottomLine === "string" ? oneLine(raw.bottomLine, MAX_BOTTOM).replace(/\s*\[[^\]]*\bf\d+[^\]]*\]/gi, "") : "";
  // A sweeping bottom line claims more than any one problem shows: leave it out, keep the rest.
  if (OVERCLAIM.test(bottomLine)) bottomLine = "";

  const all = [...paragraphs.map(p => `${p.lead ?? ""} ${p.text}`), bottomLine].join(" ");
  if (REVEALS_REVIEW.test(all)) return null;
  if (!/\[f\d+\]/.test(all)) return null;

  return { paragraphs, ...(bottomLine ? { bottomLine } : {}), refs };
}

/** Writes the summary; null (never an error) when there is nothing to say or the call fails. */
export async function writeImpactSummary(
  provider: ILLMProvider,
  model: string | undefined,
  findings: SummaryInput[],
): Promise<ImpactSummary | null> {
  const inputs = summaryInputs(findings.filter(f => f && f.findingId));
  if (!inputs.length) return null;
  const refs = Object.fromEntries(inputs.map(({ ref, finding }) => [ref, finding.findingId]));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = provider.generateContent(IMPACT_SUMMARY_SYSTEM, buildImpactPrompt(inputs), model);
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), SUMMARY_TIMEOUT_MS); });
    const res = await Promise.race([call, timeout]);
    if (!res || typeof res.text !== "string") return null;
    return parseImpactSummary(res.text, refs);
  } catch (err) {
    console.warn("Impact summary skipped:", err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
