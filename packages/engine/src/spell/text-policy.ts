import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import {
  NON_WORD_RULE_KEYS,
  type NonWordRuleKey,
  type TextPolicyEdit,
  type TextPolicyRequest,
} from "../types.ts";
import { fileTag, PANGLOSS_DIR, tomlErrorLoc } from "./wordlists.ts";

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
  const source = text.replace(/^\uFEFF/, "");
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(source);
  } catch (e) {
    throw new TextPolicyError(
      `the text policy is not valid TOML (${(e as Error).message})`,
      tomlErrorLoc(source, e),
    );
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

/** The list settings of a `pangloss-text-policy/v1` file Vern displays and edits via PanGloss `mode: "patch"`. */
export type PolicyListField = "joiners" | "contactLanguages";

export interface ListDelta {
  add: string[];
  remove: string[];
  /** Present when the file writes this list as a full array or `{ replace = [...] }` (replaces lower layers). */
  replace?: string[];
  /** The file writes this list in a form Vern displays read-only (inline delta table, bad types, unknown keys). */
  byHand?: true;
}

export interface Equivalence {
  id: string;
  from: string;
  to: string;
  note?: string;
}

export interface EquivalenceDelta {
  add: Equivalence[];
  remove: string[];
  /** Present when the file writes equivalences as a full array (`[[...]]`, `equivalences = [...]`) or `{ replace = [...] }`. */
  replace?: Equivalence[];
  byHand?: true;
}

export interface ListDeltas {
  joiners: ListDelta;
  contactLanguages: ListDelta;
  equivalences: EquivalenceDelta;
}

/** UI-level list edit, mapped 1:1 to a PanGloss `TextPolicyEdit` by `listEditToTextPolicyEdit`. */
export type ListEdit =
  | { list: PolicyListField; op: "add" | "remove"; value: string }
  | { list: "contactLanguages"; op: "replace"; values: string[] }
  | { list: "equivalences"; op: "add"; rule: Equivalence }
  | { list: "equivalences"; op: "update"; rule: Equivalence }
  | { list: "equivalences"; op: "remove"; id: string }
  | { list: PolicyListField | "equivalences"; op: "reset" };

/** Maps a UI `ListEdit` 1:1 to a PanGloss v0.54.0 `textPolicy` `mode: "patch"` edit (`#1746`). */
export function listEditToTextPolicyEdit(edit: ListEdit): TextPolicyEdit {
  if (edit.list === "equivalences") {
    if (edit.op === "add") return { op: "equivalenceAdd", rule: edit.rule };
    if (edit.op === "update") return { op: "equivalenceUpdate", rule: edit.rule };
    if (edit.op === "remove") return { op: "equivalenceRemove", id: edit.id };
    return { op: "equivalenceReset" };
  }
  if (edit.op === "add") return { op: "listAdd", list: edit.list, value: edit.value };
  if (edit.op === "remove") return { op: "listRemove", list: edit.list, value: edit.value };
  if (edit.op === "replace") return { op: "listReplace", list: edit.list, values: edit.values };
  return { op: "listReset", list: edit.list };
}

const LIST_TABLE: Record<PolicyListField | "equivalences", readonly [string, string]> = {
  joiners: ["segmentation", "joiners"],
  contactLanguages: ["contact_languages", "ordered"],
  equivalences: ["normalization", "equivalences"],
};

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

const headerOf = (field: keyof typeof LIST_TABLE): RegExp =>
  new RegExp(
    `^\\s*\\[\\s*${LIST_TABLE[field][0]}\\s*\\.\\s*${LIST_TABLE[field][1]}\\s*\\]\\s*(#.*)?$`,
  );
const arrayTableHeaderOf = (field: keyof typeof LIST_TABLE): RegExp =>
  new RegExp(
    `^\\s*\\[\\[\\s*${LIST_TABLE[field][0]}\\s*\\.\\s*${LIST_TABLE[field][1]}\\s*\\]\\]\\s*(#.*)?$`,
  );
const subTableHeaderOf = (field: keyof typeof LIST_TABLE): RegExp =>
  new RegExp(`^\\s*\\[\\[?\\s*${LIST_TABLE[field][0]}\\s*\\.\\s*${LIST_TABLE[field][1]}\\s*\\.`);
const sectionArrayKeyOf = (field: keyof typeof LIST_TABLE): RegExp =>
  new RegExp(`^\\s*(?:${LIST_TABLE[field][0]}\\s*\\.\\s*)?${LIST_TABLE[field][1]}\\s*=\\s*\\[`);

function atTable(doc: Record<string, unknown>, field: keyof typeof LIST_TABLE): unknown {
  const [a, b] = LIST_TABLE[field];
  const outer = doc[a];
  return isTable(outer) ? outer[b] : undefined;
}

function readRule(r: unknown): Equivalence | undefined {
  if (
    !isTable(r) ||
    typeof r.id !== "string" ||
    typeof r.from !== "string" ||
    typeof r.to !== "string"
  )
    return undefined;
  if (r.note !== undefined && typeof r.note !== "string") return undefined;
  return {
    id: r.id,
    from: r.from,
    to: r.to,
    ...(r.note !== undefined && r.note !== "" ? { note: r.note } : {}),
  };
}

function readRules(v: unknown): Equivalence[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const rules: Equivalence[] = [];
  for (const r of v) {
    const parsed = readRule(r);
    if (!parsed) return undefined;
    rules.push(parsed);
  }
  return rules;
}

function readStringDelta(
  doc: Record<string, unknown>,
  field: PolicyListField,
  lines: readonly string[],
): ListDelta {
  const v = atTable(doc, field);
  if (v === undefined) return { add: [], remove: [] };
  if (Array.isArray(v)) {
    if (!isStrings(v) || !lines.some((l) => sectionArrayKeyOf(field).test(l)))
      return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: [...v] };
  }
  if (!isTable(v) || !lines.some((l) => headerOf(field).test(l)))
    return { add: [], remove: [], byHand: true };
  const keys = Object.keys(v);
  if (keys.includes("replace")) {
    if (keys.some((k) => k !== "replace") || !isStrings(v.replace))
      return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: [...v.replace] };
  }
  if (keys.some((k) => k !== "add" && k !== "remove")) return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  if (!isStrings(add) || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  return { add, remove };
}

function readEquivalenceDelta(
  doc: Record<string, unknown>,
  lines: readonly string[],
): EquivalenceDelta {
  const v = atTable(doc, "equivalences");
  if (v === undefined) return { add: [], remove: [] };
  if (Array.isArray(v)) {
    const rules = readRules(v);
    if (!rules) return { add: [], remove: [], byHand: true };
    if (
      lines.some((l) => arrayTableHeaderOf("equivalences").test(l)) ||
      lines.some((l) => sectionArrayKeyOf("equivalences").test(l))
    )
      return { add: [], remove: [], replace: rules };
    return { add: [], remove: [], byHand: true };
  }
  if (
    !isTable(v) ||
    !lines.some((l) => headerOf("equivalences").test(l)) ||
    lines.some((l) => subTableHeaderOf("equivalences").test(l))
  )
    return { add: [], remove: [], byHand: true };
  const keys = Object.keys(v);
  if (keys.includes("replace")) {
    if (keys.some((k) => k !== "replace")) return { add: [], remove: [], byHand: true };
    const rules = readRules(v.replace);
    if (!rules) return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: rules };
  }
  if (keys.some((k) => k !== "add" && k !== "remove")) return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  const rules = readRules(add);
  if (!rules || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  return { add: rules, remove };
}

/**
 * Read-only list-delta inspector for UI display (all empty for no file). Throws `TextPolicyError` for a document
 * PanGloss would refuse in `[non_word_rules]` or `format`. All writes go through `engine.patchTextPolicy` (`#1746`).
 */
export function parseListDeltas(text: string | undefined): ListDeltas {
  if (text === undefined || text.trim() === "")
    return {
      joiners: { add: [], remove: [] },
      contactLanguages: { add: [], remove: [] },
      equivalences: { add: [], remove: [] },
    };
  parseTextPolicyDelta(text);
  const source = text.replace(/^\uFEFF/, "");
  const doc = parseToml(source) as Record<string, unknown>;
  const lines = source.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return {
    joiners: readStringDelta(doc, "joiners", lines),
    contactLanguages: readStringDelta(doc, "contactLanguages", lines),
    equivalences: readEquivalenceDelta(doc, lines),
  };
}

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
