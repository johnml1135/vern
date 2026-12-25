import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { NON_WORD_RULE_KEYS, type NonWordRuleKey, type TextPolicyRequest } from "../types.ts";
import { fileTag, PANGLOSS_DIR } from "./wordlists.ts";

/** The `format` of a text-policy document: the only one PanGloss (and so Vern) reads. */
export const TEXT_POLICY_FORMAT = "pangloss-text-policy/v1";

/** `<workspace folder>/.pangloss/text-policy.<language>.toml` (`default` when no language is known). */
export const textPolicyPath = (root: string, lang: string | undefined): string =>
  join(root, PANGLOSS_DIR, `text-policy.${fileTag(lang)}.toml`);

/** A document PanGloss would refuse, or one Vern will not rewrite, said in words for the person. */
export class TextPolicyError extends Error {
  readonly line?: number;
  readonly column?: number;
  constructor(message: string, loc?: { line?: number; column?: number }) {
    super(message);
    this.name = "TextPolicyError";
    if (loc?.line !== undefined) this.line = loc.line;
    if (loc?.column !== undefined) this.column = loc.column;
  }
}

/** `allCaps` as the TOML key `all_caps`. */
export const policyKey = (key: string): string =>
  key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The part of a text-policy file Vern reads: the language it names and the `[non_word_rules]` it sets. */
export interface TextPolicyDelta {
  language?: string;
  /** Only the switches the file sets: a missing key is the lower layers' value. */
  nonWordRules: Partial<Record<NonWordRuleKey, boolean>>;
  allCapsMinLen?: number;
}

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Reads the `[non_word_rules]` of a sparse-delta document, refusing what PanGloss refuses there (another `format`, an
 * unknown or mistyped key). The rest of the document is PanGloss's to check.
 */
export function parseTextPolicyDelta(text: string): TextPolicyDelta {
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    const err = e as { message?: string; line?: number; column?: number; col?: number };
    const line = typeof err.line === "number" && err.line >= 1 ? err.line : undefined;
    const rawCol = typeof err.column === "number" ? err.column : err.col;
    const column = typeof rawCol === "number" && rawCol >= 1 ? rawCol : undefined;
    throw new TextPolicyError(`the text policy is not valid TOML (${(e as Error).message})`, {
      ...(line !== undefined ? { line } : {}),
      ...(column !== undefined ? { column } : {}),
    });
  }
  if (doc.format !== TEXT_POLICY_FORMAT)
    throw new TextPolicyError(`the text policy must say format = "${TEXT_POLICY_FORMAT}"`);
  if (doc.language !== undefined && typeof doc.language !== "string")
    throw new TextPolicyError("the text policy's language must be a string");
  const out: TextPolicyDelta = {
    nonWordRules: {},
    ...(typeof doc.language === "string" ? { language: doc.language } : {}),
  };
  const table = doc.non_word_rules;
  if (table === undefined) return out;
  if (!isTable(table)) throw new TextPolicyError("[non_word_rules] must be a table");
  for (const [k, v] of Object.entries(table)) {
    const key = NON_WORD_RULE_KEYS.find((n) => policyKey(n) === k);
    if (key) {
      if (typeof v !== "boolean")
        throw new TextPolicyError(`${k} in [non_word_rules] must be true or false`);
      out.nonWordRules[key] = v;
    } else if (k === "all_caps_min_len") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0)
        throw new TextPolicyError("all_caps_min_len in [non_word_rules] must be a count");
      out.allCapsMinLen = v;
    } else throw new TextPolicyError(`unknown key ${k} in [non_word_rules]`);
  }
  return out;
}

const HEADER = /^\s*\[\s*non_word_rules\s*\]\s*(#.*)?$/;
const ANY_HEADER = /^\s*\[/;

/** A new sparse-delta file: the format, the language the file is named for and the one key. */
const fresh = (tag: string, key: NonWordRuleKey, value: boolean): string =>
  `format = "${TEXT_POLICY_FORMAT}"\nlanguage = ${JSON.stringify(tag)}\n\n[non_word_rules]\n${policyKey(key)} = ${value}\n`;

/** Nothing left but the format, the language and an empty `[non_word_rules]`: no file is needed. */
const bare = (lines: readonly string[]): boolean =>
  lines.every((l) => l.trim() === "" || /^\s*(format|language)\s*=/.test(l) || HEADER.test(l));

/**
 * One `[non_word_rules]` switch of a text-policy file set to `value`, or dropped for `undefined` (the lower layers'
 * value shows through again), as new file text. Only that key line moves: comments, order and every other key and
 * table stay as they were. `text` is the file as it is, or undefined when there is none; the answer is undefined when
 * no file is needed any more (nothing is left but the format and the language). A file Vern cannot rewrite safely
 * (invalid, another format, `non_word_rules` written as an inline or dotted table) is a `TextPolicyError`, so a
 * hand-edited file is never overwritten.
 */
export function setNonWordRule(
  text: string | undefined,
  tag: string,
  key: NonWordRuleKey,
  value: boolean | undefined,
): string | undefined {
  if (text === undefined || text.trim() === "")
    return value === undefined ? undefined : fresh(tag, key, value);
  const before = parseTextPolicyDelta(text);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const at = lines.findIndex((l) => HEADER.test(l));
  const hasTable =
    Object.keys(before.nonWordRules).length > 0 || before.allCapsMinLen !== undefined;
  if (at < 0 && hasTable)
    throw new TextPolicyError(
      "[non_word_rules] is written in a form Vern does not edit; change the file by hand",
    );
  const name = policyKey(key);
  const keyLine = new RegExp(`^(\\s*)${name}(\\s*=\\s*)(true|false)(\\s*(?:#.*)?)$`);
  if (at < 0) {
    if (value === undefined) return text;
    if (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() !== "") lines.push("");
    lines.push("[non_word_rules]", `${name} = ${value}`);
  } else {
    let end = lines.findIndex((l, i) => i > at && ANY_HEADER.test(l));
    if (end < 0) end = lines.length;
    const hit = lines.findIndex((l, i) => i > at && i < end && keyLine.test(l));
    if (hit >= 0 && value === undefined) lines.splice(hit, 1);
    else if (hit >= 0)
      lines[hit] = (lines[hit] ?? "").replace(
        keyLine,
        (_, a: string, b: string, _v, d: string) => `${a}${name}${b}${value}${d}`,
      );
    else if (value !== undefined) {
      let last = end - 1;
      while (last > at && (lines[last] ?? "").trim() === "") last--;
      lines.splice(last + 1, 0, `${name} = ${value}`);
    }
  }
  if (bare(lines)) return undefined;
  const out = `${bom}${lines.join(eol)}${eol}`;
  // The rewrite must say exactly one thing more than before: never write a file this cannot read back as intended.
  const after = parseTextPolicyDelta(out);
  const want = { ...before.nonWordRules };
  if (value === undefined) delete want[key];
  else want[key] = value;
  if (JSON.stringify(sortKeys(after.nonWordRules)) !== JSON.stringify(sortKeys(want)))
    throw new TextPolicyError(
      "Vern could not rewrite the text policy safely; change the file by hand",
    );
  return out;
}

const sortKeys = (o: object): [string, unknown][] =>
  Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

/**
 * The `set` requests for a workspace folder's text-policy files, one per tag that has a file, read fresh from disk
 * (nothing is cached here). PanGloss holds one workspace policy per session and each `set` replaces it, so the default
 * language's file goes last: it is the one that stays when a file names no language. A file that cannot be read is
 * reported to `onProblem` and skipped; no file is no request.
 */
export function textPolicyRequests(
  root: string,
  tags: readonly string[],
  defaultTag: string | undefined,
  onProblem?: (message: string) => void,
): TextPolicyRequest[] {
  // `default` is the file name for no language: no session holds that language, so it is never read.
  const unique = [...new Set(tags)].filter((t) => t !== "" && t !== "default");
  const ordered = [
    ...unique.filter((t) => t !== defaultTag),
    ...unique.filter((t) => t === defaultTag),
  ];
  return ordered.flatMap((tag): TextPolicyRequest[] => {
    try {
      return [{ mode: "set", document: readFileSync(textPolicyPath(root, tag), "utf8") }];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        onProblem?.(`could not read the ${tag} text policy: ${(e as Error).message}`);
      return [];
    }
  });
}
