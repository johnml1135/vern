import type { ClassifyBucket, NonWordRuleKey, WordVerdict } from "@vern/engine";
import { RULE_TEXT } from "./text-policy-view.ts";

/**
 * Why PanGloss put a word where it did, in plain words for the Words view (vern#525). PanGloss decides the bucket, the
 * rule and the evidence; this only words them. No `vscode` here, so it is tested without a window. The editor's Quick
 * Fix menus never use it (owner ruling on vern#464: no reasons there).
 */

/** The bucket as the person reads it, in PanGloss's precedence order. */
export const BUCKET_TEXT: Record<ClassifyBucket, string> = {
  accepted: "accepted",
  ignored: "ignored",
  "non-word": "not a word (a policy rule)",
  "encoding-defect": "damaged text",
  "other-script": "another script",
  "wrong-script": "look-alike letters",
  "mixed-script": "two scripts mixed",
  "out-of-inventory": "letters the grammar lacks",
  "other-language": "another language",
  "likely-typo": "close to a known word",
  incomplete: "not fully checked",
  unknown: "unknown",
};

/** The `policy.<rule>` ids PanGloss names, as the Text Policy picker's switch keys. */
const POLICY_KEY: Record<string, NonWordRuleKey> = {
  "policy.all-caps": "allCaps",
  "policy.camel-case": "camelCase",
  "policy.digit-mixed": "digitMixed",
  "policy.emails": "emails",
  "policy.emoji-mixed": "emojiMixed",
  "policy.hashtags": "hashtags",
  "policy.mentions": "mentions",
  "policy.no-letter": "noLetter",
  "policy.paths-and-dates": "pathsAndDates",
  "policy.snake-case": "snakeCase",
  "policy.urls": "urls",
};

/** The Text Policy switch a `policy.*` rule id is, or undefined (script and similarity rules are not policy switches). */
export function policyKeyOf(ruleId: string | undefined): NonWordRuleKey | undefined {
  return ruleId ? POLICY_KEY[ruleId] : undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
/** PanGloss counts letters from 0; people count from 1. */
const letterNo = (at: number | undefined): string =>
  at === undefined ? "a letter" : `letter ${at + 1}`;
const quote = (s: string): string => `\u201c${s}\u201d`;

function codePoint(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
}

const DEFECT_TEXT: Record<string, string> = {
  "compatibility-ligature": "a ligature character from an old encoding",
  "replacement-char": "a replacement character (the text was damaged)",
  "control-char": "a hidden control character",
};

const LIMIT_TEXT: Record<string, string> = {
  capped: "a work limit was reached",
  capture_capped: "a memory limit was reached",
  timed_out: "the time limit was reached",
};

/** The rule's name as the Text Policy picker names it, or the id for a rule that is not one of its switches. */
export function ruleName(ruleId: string): string {
  const key = policyKeyOf(ruleId);
  return key ? RULE_TEXT[key].label : ruleId;
}

/** What to say after the word in the tree: the bucket, unless it is the plain answer of its group. */
export function bucketNote(v: WordVerdict): string | undefined {
  return v.bucket === "accepted" || v.bucket === "unknown" ? undefined : BUCKET_TEXT[v.bucket];
}

/** One line per fact PanGloss gave, in plain words. The bucket's own line comes first. */
export function whyLines(v: WordVerdict): string[] {
  const e = v.evidence ?? {};
  const out: string[] = [`PanGloss says: ${BUCKET_TEXT[v.bucket]}`];
  // Only a policy rule is one the person can change; `script.*` and `similarity.*` ids say nothing the bucket does not.
  if (v.ruleId?.startsWith("policy.")) out.push(`Rule: ${ruleName(v.ruleId)}`);
  if (v.language && v.bucket === "other-language") out.push(`Accepted as ${v.language}`);
  if (isObj(e.matched))
    out.push(
      `Matched ${quote(str(e.matched.matched) ?? "")} at ${letterNo(num(e.matched.charIndex))}`,
    );
  else if (typeof e.matched === "string") out.push(`Matched ${quote(e.matched)}`);
  for (const d of arr(e.encodingDefects))
    out.push(
      `${letterNo(num(d.at))} is ${DEFECT_TEXT[str(d.kind) ?? ""] ?? "a defective character"}: ${codePoint(str(d.char) ?? "")}`,
    );
  const fix = isObj(e.fix) ? e.fix : undefined;
  for (const c of arr(fix?.changes))
    out.push(
      `${letterNo(num(c.at))} ${quote(str(c.from) ?? "")} (${str(c.fromScript) ?? "?"}) looks like ${quote(str(c.to) ?? "")} (${str(c.toScript) ?? "?"})`,
    );
  if (fix && str(fix.word))
    out.push(`With those swapped the word is ${quote(str(fix.word) ?? "")}`);
  for (const f of arr(e.foreignLetters))
    out.push(
      `${letterNo(num(f.at))} ${quote(str(f.letter) ?? "")} is in the ${str(f.script) ?? "another"} script`,
    );
  const letters = arr(e.outOfInventoryLetters);
  if (letters.length > 0)
    out.push(
      `Letters the grammar does not have: ${letters
        .map((l) => `${quote(str(l.letter) ?? "")} (${letterNo(num(l.at))})`)
        .join(", ")}`,
    );
  if (isObj(e.unsegmentableAt))
    out.push(`Could not be cut into parts from ${letterNo(num(e.unsegmentableAt.charIndex))}`);
  if (Array.isArray(e.limits) && e.limits.length > 0)
    out.push(
      `Stopped early: ${e.limits.map((l) => LIMIT_TEXT[String(l)] ?? String(l)).join("; ")}`,
    );
  const near = arr(e.nearMisses);
  if (near.length > 0)
    out.push(
      `Close to: ${near
        .map(
          (n) =>
            `${str(n.word) ?? ""} (${num(n.distance) ?? "?"} ${n.distance === 1 ? "edit" : "edits"})`,
        )
        .join(", ")}`,
    );
  if (str(e.similaritySkipped))
    out.push(
      e.similaritySkipped === "word_too_long"
        ? "Not compared with known words: too long"
        : "Not compared with known words: too many words to compare",
    );
  if (v.normalized) out.push(`Read as ${quote(v.normalized.text)} after normalizing`);
  return out;
}
