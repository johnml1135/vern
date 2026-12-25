import type { ClassifyBucket, NonWordRuleKey, WordVerdict } from "@vern/engine";
import { formulaSafe } from "@vern/engine";
import { signNoun } from "@vern/ui/host";
import { RULE_TEXT } from "./text-policy-view.ts";
import { type FixChange, scriptChangesOf, scriptFixOf } from "./words-fix.ts";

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
  "out-of-inventory": "characters the grammar lacks",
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
const letterNo = (at: number | undefined, noun = "letter"): string =>
  at === undefined ? `a ${noun}` : `${noun} ${at + 1}`;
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

/** Limits that mean a bound cut the check short; `invalid_shape` is not one (the grammar's letters cannot make the word). */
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

const limitsOf = (v: WordVerdict): string[] => {
  const l = v.evidence?.limits;
  return Array.isArray(l) ? l.map(String) : [];
};

/**
 * The bucket in words. An `incomplete` word PanGloss rejected only because its letters cannot make up the word
 * (`invalid_shape`) was fully checked; one a work, memory or time limit cut off was not.
 */
export function bucketText(v: WordVerdict): string {
  if (v.futureBucket) return `unknown (PanGloss's "${v.futureBucket}")`;
  const limits = limitsOf(v);
  if (v.bucket === "incomplete" && limits.length > 0 && limits.every((l) => l === "invalid_shape"))
    // One heading covers many words, numbers among them, so it never says letters.
    return "characters that do not fit the grammar";
  return BUCKET_TEXT[v.bucket] ?? v.bucket;
}

/** What to say after the word in the tree: the bucket, unless it is the plain answer of its group. */
export function bucketNote(v: WordVerdict): string | undefined {
  if (v.futureBucket) return bucketText(v);
  return v.bucket === "accepted" || v.bucket === "unknown" ? undefined : bucketText(v);
}

/** A script's English name from its ISO 15924 code ("Latin" for `Latn`); the code itself when the runtime has no name. */
export function scriptName(code: string): string {
  try {
    return new Intl.DisplayNames("en", { type: "script" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** One line per fact PanGloss gave, in plain words. The bucket's own line comes first. */
export function whyLines(v: WordVerdict, word?: string): string[] {
  const noun = signNoun(word ?? "a");
  const e = v.evidence ?? {};
  const out: string[] = [`Reason: ${bucketText(v)}`];
  // Only a policy rule is one the person can change; `script.*` and `similarity.*` ids say nothing the bucket does not.
  if (v.ruleId?.startsWith("policy.")) out.push(`Rule: ${ruleName(v.ruleId)}`);
  if (v.language && v.bucket === "other-language") out.push(`Accepted as ${v.language}`);
  if (isObj(e.matched))
    out.push(
      `Matched ${quote(str(e.matched.matched) ?? "")} at ${letterNo(num(e.matched.charIndex), noun)}`,
    );
  else if (typeof e.matched === "string") out.push(`Matched ${quote(e.matched)}`);
  for (const d of arr(e.encodingDefects))
    out.push(
      `${letterNo(num(d.at), noun)} is ${DEFECT_TEXT[str(d.kind) ?? ""] ?? "a defective character"}: ${codePoint(str(d.char) ?? "")}`,
    );
  const fix = isObj(e.fix) ? e.fix : undefined;
  const swaps = arr(fix?.changes).map(
    (c) =>
      `${quote(str(c.from) ?? "")} (${letterNo(num(c.at), noun)}, ${scriptName(str(c.fromScript) ?? "?")}) for ${quote(str(c.to) ?? "")} (${scriptName(str(c.toScript) ?? "?")})`,
  );
  if (swaps.length > 0) out.push(`Look-alike letters: ${swaps.join("; ")}`);
  if (fix && str(fix.word))
    out.push(`With those swapped the word is ${quote(str(fix.word) ?? "")}`);
  // One line per script, not per letter: a whole English word is one line.
  const byScript = new Map<string, string[]>();
  for (const f of arr(e.foreignLetters)) {
    const code = str(f.script) ?? "another";
    const list = byScript.get(code) ?? [];
    const letter = str(f.letter) ?? "";
    if (!list.includes(letter)) list.push(letter);
    byScript.set(code, list);
  }
  for (const [code, list] of byScript)
    out.push(
      `${list.length === 1 ? "Letter" : "Letters"} ${list.join(", ")} ${list.length === 1 ? "is" : "are"} in the ${scriptName(code)} script`,
    );
  const letters = arr(e.outOfInventoryLetters);
  if (letters.length > 0)
    out.push(
      `${noun === "letter" ? "Letters" : "Characters"} the grammar does not have: ${letters
        .map((l) => `${quote(str(l.letter) ?? "")} (${letterNo(num(l.at), noun)})`)
        .join(", ")}`,
    );
  if (isObj(e.unsegmentableAt))
    out.push(
      `Could not be cut into parts from ${letterNo(num(e.unsegmentableAt.charIndex), noun)}`,
    );
  const limits = limitsOf(v);
  if (limits.includes("invalid_shape")) out.push(`The grammar's ${noun}s cannot make up this word`);
  const stopped = limits.filter((l) => l !== "invalid_shape");
  if (stopped.length > 0)
    out.push(`Stopped early: ${stopped.map((l) => LIMIT_TEXT[l] ?? l).join("; ")}`);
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

/**
 * The tree item's `contextValue` of a word row: flags a menu tests with a regex. The decisions (this word is fine, ignore,
 * add a root) are for a word the grammar does not know or did not settle, in a project; Edit Policy Rule is for a word a
 * policy rule decided.
 */
export function rowFlags(project: string | undefined, group: string, verdict: WordVerdict): string {
  const flags = ["vern.word"];
  if (project && (group === "unknown" || group === "undecided")) flags.push("vern.unknownWord");
  if (policyKeyOf(verdict.ruleId)) flags.push("vern.policyRule");
  // Only when PanGloss gave a fix: vern never works one out (vern#538).
  if (scriptFixOf(verdict)) flags.push("vern.scriptFix");
  return flags.join(" ");
}

/**
 * A word's reason and evidence as plain text for the clipboard (vern#539): the word, its counts, PanGloss's bucket id,
 * the rule id as PanGloss gave it (not only the policy name the tree shows), then the same lines the tree shows. Nothing
 * here is worked out again: every line is PanGloss's answer worded.
 */
export function copyText(
  word: string,
  row: { count: number; files: number },
  v: WordVerdict,
): string {
  const lines = whyLines(v, word);
  const out = [
    `Word: ${word}`,
    `Found: ${row.count} ${row.count === 1 ? "time" : "times"} in ${row.files} ${row.files === 1 ? "file" : "files"}`,
    lines[0] as string,
    `Bucket: ${v.futureBucket ?? v.bucket}`,
  ];
  if (v.ruleId) out.push(`Rule id: ${v.ruleId}`);
  out.push(...lines.slice(1));
  return out.join("\n");
}

/** A bucket's words with a capital, as the group headings are written ("Another script"). */
export function bucketName(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** TSV header names matching `buildWordCountsTsv` in `@vern/engine` (#556). */
export const WORD_LIST_COLUMNS = ["word", "reason", "bucket", "rule id", "tokens"] as const;

/** Default cap on places listed per word when copying with places. */
export const COPY_PLACES_LIMIT = 20;

/**
 * Formats a word's places as `file:line` (1-based) for clipboard TSV export (#556).
 * Uses kept occurrences in order (deduplicated, capped at `limit`); falls back to `perFile`
 * paths without a line number when a file has no kept occurrence.
 */
export function formatPlaces(
  found:
    | {
        occurrences: readonly { path: string; line: number }[];
        perFile: ReadonlyMap<string, number>;
      }
    | undefined,
  limit = COPY_PLACES_LIMIT,
): string {
  if (!found || limit <= 0) return "";
  const seen = new Set<string>();
  const out: string[] = [];
  const filesWithOcc = new Set<string>();
  for (const o of found.occurrences) {
    filesWithOcc.add(o.path);
    const key = `${o.path}:${o.line + 1}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= limit) return out.join("; ");
  }
  for (const path of found.perFile.keys()) {
    if (filesWithOcc.has(path) || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
    if (out.length >= limit) break;
  }
  return out.join("; ");
}

/**
 * Every shown word of a group or filter for the clipboard (#545, #556, #557): a TSV header row
 * matching the word report's column names, then one line per word: the word, PanGloss's reason as
 * the view words it, its bucket id, its rule id (empty when none), the tokens, and optionally the
 * word's `file:line` places. Nothing is worked out here: each cell is PanGloss's verdict or the scan's count.
 */
export function copyReasonList(
  rows: readonly { word: string; count: number; verdict: WordVerdict; places?: string }[],
  opts?: { includePlaces?: boolean },
): string {
  const cell = (s: string) => formulaSafe(s).replace(/[\t\r\n]+/g, " ");
  const includePlaces = opts?.includePlaces === true;
  const header = includePlaces
    ? [...WORD_LIST_COLUMNS, "places"].join("\t")
    : WORD_LIST_COLUMNS.join("\t");
  const lines = rows.map((r) => {
    const base = [
      cell(r.word),
      bucketName(bucketText(r.verdict)),
      r.verdict.futureBucket ?? r.verdict.bucket,
      cell(r.verdict.ruleId ?? ""),
      String(r.count),
    ];
    if (includePlaces) base.push(cell(r.places ?? ""));
    return base.join("\t");
  });
  return [header, ...lines].join("\n");
}

/** `а (Cyrillic, U+0430) → a (Latin, U+0061)` for each swap PanGloss's fix names, joined with "; ". */
export function describeChanges(changes: readonly FixChange[]): string {
  return changes
    .map(
      (c) =>
        `${c.from} (${scriptName(c.fromScript)}, ${codePoint(c.from)}) \u2192 ${c.to} (${scriptName(c.toScript)}, ${codePoint(c.to)})`,
    )
    .join("; ");
}

/** The swaps of a verdict's fix in words, or undefined when it names none. */
export function fixChangesText(v: WordVerdict): string | undefined {
  const changes = scriptChangesOf(v);
  return changes.length > 0 ? describeChanges(changes) : undefined;
}
