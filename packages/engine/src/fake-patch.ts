import { parse as parseToml } from "smol-toml";
import { policyKey, TEXT_POLICY_FORMAT, TextPolicyError } from "./spell/text-policy.ts";
import {
  compareCodePoints,
  normalizeWordLists,
  parseWordListsToml,
  tomlErrorLoc,
  WORD_LISTS_FORMAT,
  type WordLists,
  WordListsError,
} from "./spell/wordlists.ts";
import {
  NON_WORD_RULE_KEYS,
  type NonWordRuleKey,
  type TextPolicyEdit,
  type WordListEdit,
} from "./types.ts";

/** A TOML basic string: quote, backslash and control characters escaped (`\uXXXX`), everything else literal. */
function tomlString(value: string): string {
  let out = '"';
  for (const c of value) {
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (/\p{Cc}/u.test(c))
      out += `\\u${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
    else out += c;
  }
  return `${out}"`;
}

/**
 * Canonical `pangloss-word-lists/v2` formatter for `FakeEngine` and engine tests only (production writes go through
 * PanGloss `wordLists` `mode: "patch"`, `#1746`).
 */
export function formatWordListsToml(
  language: string,
  accepted: readonly string[],
  ignored: readonly string[],
): string {
  const lists = normalizeWordLists(language, accepted, ignored);
  let text = `format = ${tomlString(WORD_LISTS_FORMAT)}\nlanguage = ${tomlString(lists.language)}\n`;
  for (const [name, words] of [
    ["accepted", lists.accepted],
    ["ignored", lists.ignored],
  ] as const) {
    if (words.length === 0) {
      text += `${name} = []\n`;
      continue;
    }
    text += `${name} = [\n`;
    for (const w of words) text += `  ${tomlString(w)},\n`;
    text += "]\n";
  }
  return text;
}

const WHITE_SPACE = /\p{White_Space}/u;

const detectFormat = (text: string) => ({
  bom: text.startsWith("\uFEFF") ? "\uFEFF" : "",
  eol: text.includes("\r\n") ? "\r\n" : "\n",
});

/** Extracts a trailing `# ...` comment outside quotes on a single TOML line, or `""`. */
function trailingComment(line: string): string {
  let inQuote: string | undefined;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\" && inQuote === '"') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = undefined;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === "#") {
      const before = line.slice(0, i);
      const ws = before.match(/\s*$/)?.[0] ?? "";
      return `${ws}${line.slice(i)}`;
    }
  }
  return "";
}

/** Finds the closing `]` of a TOML array starting at `startLine`, ignoring brackets inside strings and comments. */
function findArrayCloseLine(lines: readonly string[], startLine: number): number {
  let depth = 0;
  let inQuote: '"' | "'" | undefined;
  let escaped = false;
  for (let li = startLine; li < lines.length; li++) {
    const line = lines[li] as string;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i] as string;
      if (inQuote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\" && inQuote === '"') {
          escaped = true;
        } else if (ch === inQuote) {
          inQuote = undefined;
        }
      } else if (ch === "#") {
        break;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === "[") {
        depth++;
      } else if (ch === "]") {
        depth--;
        if (depth === 0) return li;
      }
    }
    inQuote = undefined;
    escaped = false;
  }
  return -1;
}

/** Replaces or inserts a TOML multi-line array for `key` while preserving comments, BOM, and line endings. */
function patchTomlArray(
  source: string,
  key: string,
  words: readonly string[],
  eol: string,
): string {
  const lines = source.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const formatted =
    words.length === 0
      ? [`${key} = []`]
      : [`${key} = [`, ...words.map((w) => `  ${JSON.stringify(w)},`), "]"];
  const startRe = new RegExp(`^\\s*${key}\\s*=\\s*\\[`);
  const start = lines.findIndex((l) => startRe.test(l));
  if (start >= 0) {
    // Keep comment lines inside the existing array block and any trailing comment on the closing line.
    const close = findArrayCloseLine(lines, start);
    const end = close >= 0 ? close : lines.length - 1;
    const keptComments: string[] = [];
    for (let i = start + 1; i < end; i++) {
      if (lines[i]?.trim().startsWith("#")) keptComments.push(lines[i] as string);
    }
    const closeComment = close >= 0 ? trailingComment(lines[close] as string) : "";
    const replacement =
      words.length === 0 && keptComments.length === 0
        ? [`${key} = []${closeComment}`]
        : [
            `${key} = [`,
            ...keptComments,
            ...words.map((w) => `  ${JSON.stringify(w)},`),
            `]${closeComment}`,
          ];
    lines.splice(start, end - start + 1, ...replacement);
  } else {
    lines.push(...formatted);
  }
  return `${lines.join(eol)}${eol}`;
}

export interface FakeWordListsPatchResult {
  lists: WordLists;
  canonical: string;
  patchedDocument: string;
  documentChanged: boolean;
}

/** Lossless TOML patch helper for `FakeEngine` mirroring PanGloss `#1746` `wordLists` `mode: "patch"`. */
export function fakePatchWordLists(
  inputText: string | undefined,
  languageArg: string | undefined,
  edits: readonly WordListEdit[],
): FakeWordListsPatchResult {
  const hasDoc = inputText !== undefined && inputText.trim() !== "";
  let base: WordLists;
  let bom = "";
  let eol = "\n";
  let source = "";
  if (languageArg !== undefined && typeof languageArg !== "string") {
    throw new WordListsError('word lists patch: "language" must be a string');
  }
  if (hasDoc) {
    const raw = inputText as string;
    ({ bom, eol } = detectFormat(raw));
    source = raw.replace(/^\uFEFF/, "");
    base = parseWordListsToml(raw);
    if (languageArg !== undefined && base.language !== languageArg) {
      throw new WordListsError(
        `word lists: language ${JSON.stringify(languageArg)} does not match document language ${JSON.stringify(base.language)}`,
      );
    }
  } else {
    if (!languageArg || languageArg.trim() === "") {
      throw new WordListsError('word lists patch: "language" is required when document is blank');
    }
    base = { language: languageArg, accepted: [], ignored: [] };
    source = `format = "${WORD_LISTS_FORMAT}"\nlanguage = ${JSON.stringify(languageArg)}\naccepted = []\nignored = []\n`;
  }

  const accepted = new Set(base.accepted.map((w) => w.normalize("NFD")));
  const ignored = new Set(base.ignored.map((w) => w.normalize("NFD")));
  for (const edit of edits) {
    const target = edit.list === "accepted" ? accepted : ignored;
    const other = edit.list === "accepted" ? ignored : accepted;
    for (const raw of edit.words) {
      if (raw === "" || WHITE_SPACE.test(raw)) {
        throw new WordListsError(
          `word lists for ${JSON.stringify(base.language)}: ${JSON.stringify(raw)} in ${JSON.stringify(edit.list)} is not a single word`,
        );
      }
      const w = raw.normalize("NFD");
      if (edit.op === "remove") {
        target.delete(w);
      } else if (other.has(w)) {
        const conflict = edit.onConflict ?? "move";
        if (conflict === "move") {
          other.delete(w);
          target.add(w);
        }
      } else {
        target.add(w);
      }
    }
  }

  const next = normalizeWordLists(
    base.language,
    [...accepted].sort(compareCodePoints),
    [...ignored].sort(compareCodePoints),
  );
  const canonical = formatWordListsToml(next.language, next.accepted, next.ignored);
  let patchedBody = source;
  patchedBody = patchTomlArray(patchedBody, "accepted", next.accepted, eol);
  patchedBody = patchTomlArray(patchedBody, "ignored", next.ignored, eol);
  const patchedDocument = `${bom}${patchedBody}`;
  const documentChanged = !hasDoc || patchedDocument !== inputText;
  return { lists: next, canonical, patchedDocument, documentChanged };
}

const isPlainTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a nested TOML table path like `["segmentation", "joiners"]`, returning `undefined` if absent. */
function getNestedTable(
  root: Record<string, unknown>,
  path: readonly string[],
): Record<string, unknown> | undefined {
  let cur: unknown = root;
  for (const key of path) {
    if (!isPlainTable(cur)) return undefined;
    cur = cur[key];
  }
  return isPlainTable(cur) ? cur : undefined;
}

/** Ensures a nested TOML table path exists and returns the innermost table object. */
function ensureNestedTable(
  root: Record<string, unknown>,
  path: readonly string[],
): Record<string, unknown> {
  let cur = root;
  for (const key of path) {
    if (!isPlainTable(cur[key])) cur[key] = {};
    cur = cur[key] as Record<string, unknown>;
  }
  return cur;
}

/** True when a table holds only empty sub-tables (no leaf values anywhere underneath). */
function hasOnlyEmptyTables(table: Record<string, unknown>): boolean {
  for (const value of Object.values(table)) {
    if (isPlainTable(value)) {
      if (!hasOnlyEmptyTables(value)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/** True when a text-policy TOML body has no comments and only `format`, optional `language`, and empty tables. */
function isBarePolicy(body: string): boolean {
  if (body.split(/\r?\n/).some((l) => trailingComment(l) !== "")) return false;
  let parsed: Record<string, unknown>;
  try {
    parsed = parseToml(body);
  } catch {
    return false;
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "format" || key === "language") continue;
    if (!isPlainTable(value) || !hasOnlyEmptyTables(value)) return false;
  }
  return true;
}

const formatStrings = (values: readonly string[]): string =>
  `[${values.map((s) => JSON.stringify(s)).join(", ")}]`;

const removeEmptySection = (lines: string[], secStart: number): void => {
  const anyHeader = /^\s*\[/;
  let secEnd = lines.length;
  for (let i = secStart + 1; i < lines.length; i++) {
    if (anyHeader.test(lines[i] as string)) {
      secEnd = i;
      break;
    }
  }
  const hasContent = lines
    .slice(secStart + 1, secEnd)
    .some((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  if (hasContent) return;
  let keep = secEnd;
  while (keep > secStart + 1 && lines[keep - 1]?.trim() === "") keep--;
  lines.splice(secStart, keep - secStart);
  if (
    secStart > 0 &&
    lines[secStart - 1]?.trim() === "" &&
    (secStart >= lines.length || lines[secStart]?.trim() === "")
  ) {
    lines.splice(secStart - 1, 1);
  }
};

function setSectionKey(
  source: string,
  section: string,
  key: string,
  tomlValue: string | undefined,
  eol: string,
): string {
  const lines = source.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const escapedSection = section.replaceAll(".", "\\.");
  const headerRe = new RegExp(`^\\s*\\[\\s*${escapedSection}\\s*\\]\\s*(#.*)?$`);
  const anyHeader = /^\s*\[/;
  const keyRe = new RegExp(`^(\\s*)${key}(\\s*=\\s*)(.*?)(\\s*(?:#.*)?)$`);
  const secStart = lines.findIndex((l) => headerRe.test(l));
  if (secStart < 0) {
    if (tomlValue === undefined) return `${lines.join(eol)}${eol}`;
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
    lines.push(`[${section}]`, `${key} = ${tomlValue}`);
    return `${lines.join(eol)}${eol}`;
  }
  let secEnd = lines.length;
  for (let i = secStart + 1; i < lines.length; i++) {
    if (anyHeader.test(lines[i] as string)) {
      secEnd = i;
      break;
    }
  }
  let keyAt = -1;
  for (let i = secStart + 1; i < secEnd; i++) {
    if (keyRe.test(lines[i] as string)) {
      keyAt = i;
      break;
    }
  }
  if (tomlValue === undefined) {
    if (keyAt >= 0) {
      const startLine = lines[keyAt] as string;
      const eqIdx = startLine.indexOf("=");
      const rhs = startLine.slice(eqIdx + 1).trimStart();
      const end = rhs.startsWith("[") ? Math.max(keyAt, findArrayCloseLine(lines, keyAt)) : keyAt;
      lines.splice(keyAt, end - keyAt + 1);
      removeEmptySection(lines, secStart);
    }
  } else if (keyAt >= 0) {
    const startLine = lines[keyAt] as string;
    const eqIdx = startLine.indexOf("=");
    const lhs = startLine.slice(0, eqIdx);
    const rhs = startLine.slice(eqIdx + 1);
    const wsAfterEq = rhs.match(/^\s*/)?.[0] ?? " ";
    const isArray = rhs.trimStart().startsWith("[");
    const end = isArray ? Math.max(keyAt, findArrayCloseLine(lines, keyAt)) : keyAt;
    const tail = trailingComment(lines[end] as string);
    lines.splice(keyAt, end - keyAt + 1, `${lhs}=${wsAfterEq}${tomlValue}${tail}`);
  } else {
    let last = secEnd - 1;
    while (last > secStart && lines[last]?.trim() === "") last--;
    lines.splice(last + 1, 0, `${key} = ${tomlValue}`);
  }
  return `${lines.join(eol)}${eol}`;
}

export interface FakeTextPolicyPatchResult {
  documentChanged: boolean;
  removed: boolean;
  patchedDocument?: string;
}

const listLocation = (
  list: "joiners" | "strippableEdgeChars" | "contactLanguages",
): { path: readonly [string, string]; section: string } => {
  if (list === "joiners")
    return { path: ["segmentation", "joiners"], section: "segmentation.joiners" };
  if (list === "strippableEdgeChars")
    return {
      path: ["segmentation", "strippable_edge_chars"],
      section: "segmentation.strippable_edge_chars",
    };
  return { path: ["contact_languages", "ordered"], section: "contact_languages.ordered" };
};

/** Lossless TOML patch helper for `FakeEngine` mirroring PanGloss `#1746` `textPolicy` `mode: "patch"`. */
export function fakePatchTextPolicy(
  inputText: string | undefined,
  languageArg: string | undefined,
  edits: readonly TextPolicyEdit[],
): FakeTextPolicyPatchResult {
  const hasDoc = inputText !== undefined && inputText.trim() !== "";
  let bom = "";
  let eol = "\n";
  let source = "";
  let doc: Record<string, unknown>;
  if (languageArg !== undefined && typeof languageArg !== "string") {
    throw new TextPolicyError('text policy patch: "language" must be a string');
  }
  if (hasDoc) {
    const raw = inputText as string;
    ({ bom, eol } = detectFormat(raw));
    source = raw.replace(/^\uFEFF/, "");
    try {
      doc = parseToml(source);
    } catch (e) {
      throw new TextPolicyError(
        `the text policy is not valid TOML (${(e as Error).message})`,
        tomlErrorLoc(source, e),
      );
    }
    if (doc.format !== TEXT_POLICY_FORMAT) {
      throw new TextPolicyError(`the text policy must say format = "${TEXT_POLICY_FORMAT}"`);
    }
    if (doc.language !== undefined && typeof doc.language !== "string") {
      throw new TextPolicyError("the text policy's language must be a string");
    }
    if (
      languageArg !== undefined &&
      typeof doc.language === "string" &&
      doc.language !== languageArg
    ) {
      throw new TextPolicyError(
        `the text policy language ${JSON.stringify(languageArg)} does not match document language ${JSON.stringify(doc.language)}`,
      );
    }
  } else {
    if (!languageArg || languageArg.trim() === "") {
      throw new TextPolicyError('text policy patch: "language" is required when document is blank');
    }
    source = `format = "${TEXT_POLICY_FORMAT}"\nlanguage = ${JSON.stringify(languageArg)}\n`;
    doc = { format: TEXT_POLICY_FORMAT, language: languageArg };
  }

  let body = source;
  const readDelta = (path: readonly string[], opKey: string): string[] => {
    const sec = getNestedTable(doc, path);
    const val = sec?.[opKey];
    return Array.isArray(val) ? val.filter((x): x is string => typeof x === "string") : [];
  };
  const writeDelta = (
    path: readonly string[],
    section: string,
    opKey: string,
    values: string[] | undefined,
  ) => {
    const sec = ensureNestedTable(doc, path);
    if (values === undefined || values.length === 0) {
      delete sec[opKey];
      body = setSectionKey(body, section, opKey, undefined, eol);
    } else {
      sec[opKey] = values;
      body = setSectionKey(body, section, opKey, formatStrings(values), eol);
    }
  };
  const readArrayField = (path: readonly string[]): string[] | undefined => {
    const parent = getNestedTable(doc, path.slice(0, -1));
    const val = parent?.[path[path.length - 1] as string];
    return Array.isArray(val) ? val.filter((x): x is string => typeof x === "string") : undefined;
  };
  const writeArrayField = (path: readonly string[], values: string[] | undefined) => {
    const parentName = path[0] as string;
    const keyName = path[1] as string;
    const parent = ensureNestedTable(doc, [parentName]);
    if (values === undefined) {
      delete parent[keyName];
      body = setSectionKey(body, parentName, keyName, undefined, eol);
    } else {
      parent[keyName] = values;
      body = setSectionKey(body, parentName, keyName, formatStrings(values), eol);
    }
  };

  for (const edit of edits) {
    switch (edit.op) {
      case "setNonWordRule": {
        if (!NON_WORD_RULE_KEYS.includes(edit.key as NonWordRuleKey)) {
          throw new TextPolicyError(`unknown non-word rule ${edit.key}`);
        }
        const k = policyKey(edit.key);
        const rules = ensureNestedTable(doc, ["non_word_rules"]);
        if (edit.value === null || edit.value === undefined) {
          delete rules[k];
          body = setSectionKey(body, "non_word_rules", k, undefined, eol);
        } else {
          rules[k] = edit.value;
          body = setSectionKey(body, "non_word_rules", k, String(edit.value), eol);
        }
        break;
      }
      case "setAllCapsMinLen": {
        const rules = ensureNestedTable(doc, ["non_word_rules"]);
        if (edit.value === null || edit.value === undefined) {
          delete rules.all_caps_min_len;
          body = setSectionKey(body, "non_word_rules", "all_caps_min_len", undefined, eol);
        } else if (!Number.isInteger(edit.value) || edit.value < 1) {
          throw new TextPolicyError("all_caps_min_len must be an integer >= 1");
        } else {
          rules.all_caps_min_len = edit.value;
          body = setSectionKey(body, "non_word_rules", "all_caps_min_len", String(edit.value), eol);
        }
        break;
      }
      case "listAdd": {
        const { path, section } = listLocation(edit.list);
        const full = readArrayField(path);
        if (full !== undefined) {
          if (!full.includes(edit.value)) writeArrayField(path, [...full, edit.value]);
          break;
        }
        const rem = readDelta(path, "remove");
        if (rem.includes(edit.value)) {
          writeDelta(
            path,
            section,
            "remove",
            rem.filter((v) => v !== edit.value),
          );
          break;
        }
        const cur = readDelta(path, "add");
        if (!cur.includes(edit.value)) cur.push(edit.value);
        writeDelta(path, section, "add", cur);
        break;
      }
      case "listRemove": {
        const { path, section } = listLocation(edit.list);
        const full = readArrayField(path);
        if (full !== undefined) {
          writeArrayField(
            path,
            full.filter((v) => v !== edit.value),
          );
          break;
        }
        const added = readDelta(path, "add");
        if (added.includes(edit.value)) {
          writeDelta(
            path,
            section,
            "add",
            added.filter((v) => v !== edit.value),
          );
          break;
        }
        const cur = readDelta(path, "remove");
        if (!cur.includes(edit.value)) cur.push(edit.value);
        writeDelta(path, section, "remove", cur);
        break;
      }
      case "listReplace": {
        const { path, section } = listLocation(edit.list);
        const full = readArrayField(path);
        if (full !== undefined) {
          writeArrayField(path, [...edit.values]);
          break;
        }
        writeDelta(path, section, "add", undefined);
        writeDelta(path, section, "remove", undefined);
        writeDelta(path, section, "replace", edit.values);
        break;
      }
      case "listReset": {
        const { path, section } = listLocation(edit.list);
        const full = readArrayField(path);
        if (full !== undefined) {
          writeArrayField(path, undefined);
          break;
        }
        writeDelta(path, section, "add", undefined);
        writeDelta(path, section, "remove", undefined);
        writeDelta(path, section, "replace", undefined);
        break;
      }
      case "equivalenceAdd":
      case "equivalenceUpdate":
      case "equivalenceRemove":
      case "equivalenceReset": {
        const section = "normalization.equivalences";
        const norm = ensureNestedTable(doc, ["normalization"]);
        const baseEqs = Array.isArray(norm.equivalences)
          ? [...(norm.equivalences as Array<Record<string, unknown>>)]
          : undefined;
        const cleanRule = (r: { id: string; from: string; to: string; note?: string | null }) => ({
          id: r.id,
          from: r.from,
          to: r.to,
          ...(typeof r.note === "string" && r.note !== "" ? { note: r.note } : {}),
        });
        const formatRule = (r: Record<string, unknown>) => {
          const fields = [
            `id = ${JSON.stringify(r.id)}`,
            `from = ${JSON.stringify(r.from)}`,
            `to = ${JSON.stringify(r.to)}`,
            ...(typeof r.note === "string" && r.note !== ""
              ? [`note = ${JSON.stringify(r.note)}`]
              : []),
          ];
          return `{ ${fields.join(", ")} }`;
        };
        const formatRulesInline = (arr: Array<Record<string, unknown>>) =>
          `[${arr.map(formatRule).join(", ")}]`;
        const formatRulesBlock = (arr: Array<Record<string, unknown>>) =>
          arr.length === 0
            ? "[]"
            : `[${eol}${arr.map((r) => `  ${formatRule(r)},`).join(eol)}${eol}]`;
        if (edit.op === "equivalenceReset") {
          delete norm.equivalences;
          body = setSectionKey(body, section, "add", undefined, eol);
          body = setSectionKey(body, section, "remove", undefined, eol);
          body = setSectionKey(body, section, "replace", undefined, eol);
          body = setSectionKey(body, "normalization", "equivalences", undefined, eol);
        } else if (baseEqs !== undefined) {
          if (edit.op === "equivalenceAdd") {
            const cleaned = cleanRule(edit.rule);
            if (baseEqs.some((r) => r.id === cleaned.id)) {
              throw new TextPolicyError(
                `text policy: duplicate equivalence id ${JSON.stringify(cleaned.id)}`,
              );
            }
            baseEqs.push(cleaned);
          } else if (edit.op === "equivalenceUpdate") {
            const cleaned = cleanRule(edit.rule);
            const idx = baseEqs.findIndex((r) => r.id === cleaned.id);
            if (idx >= 0) baseEqs[idx] = cleaned;
            else baseEqs.push(cleaned);
          } else {
            const filtered = baseEqs.filter((r) => r.id !== edit.id);
            baseEqs.length = 0;
            baseEqs.push(...filtered);
          }
          norm.equivalences = baseEqs;
          body = setSectionKey(
            body,
            "normalization",
            "equivalences",
            formatRulesInline(baseEqs),
            eol,
          );
        } else {
          const eqTable = ensureNestedTable(doc, ["normalization", "equivalences"]);
          if (edit.op === "equivalenceRemove") {
            const added = Array.isArray(eqTable.add)
              ? [...(eqTable.add as Array<Record<string, unknown>>)]
              : [];
            if (added.some((r) => r.id === edit.id)) {
              const nextAdded = added.filter((r) => r.id !== edit.id);
              if (nextAdded.length === 0) {
                delete eqTable.add;
                body = setSectionKey(body, section, "add", undefined, eol);
              } else {
                eqTable.add = nextAdded;
                body = setSectionKey(body, section, "add", formatRulesBlock(nextAdded), eol);
              }
            } else {
              const rem = Array.isArray(eqTable.remove) ? [...(eqTable.remove as string[])] : [];
              if (!rem.includes(edit.id)) rem.push(edit.id);
              eqTable.remove = rem;
              body = setSectionKey(body, section, "remove", formatStrings(rem), eol);
            }
          } else if (edit.op === "equivalenceAdd") {
            const cleaned = cleanRule(edit.rule);
            const added = Array.isArray(eqTable.add)
              ? [...(eqTable.add as Array<Record<string, unknown>>)]
              : [];
            if (added.some((r) => r.id === cleaned.id)) {
              throw new TextPolicyError(
                `text policy: duplicate equivalence id ${JSON.stringify(cleaned.id)}`,
              );
            }
            added.push(cleaned);
            eqTable.add = added;
            body = setSectionKey(body, section, "add", formatRulesBlock(added), eol);
          } else {
            const cleaned = cleanRule(edit.rule);
            const added = Array.isArray(eqTable.add)
              ? [...(eqTable.add as Array<Record<string, unknown>>)]
              : [];
            const idx = added.findIndex((r) => r.id === cleaned.id);
            if (idx >= 0) {
              added[idx] = cleaned;
            } else {
              const rem = Array.isArray(eqTable.remove) ? [...(eqTable.remove as string[])] : [];
              if (!rem.includes(cleaned.id)) {
                rem.push(cleaned.id);
                eqTable.remove = rem;
                body = setSectionKey(body, section, "remove", formatStrings(rem), eol);
              }
              added.push(cleaned);
            }
            eqTable.add = added;
            body = setSectionKey(body, section, "add", formatRulesBlock(added), eol);
          }
        }
        break;
      }
    }
  }

  if (isBarePolicy(body)) {
    return { documentChanged: hasDoc, removed: true };
  }
  const patchedDocument = `${bom}${body}`;
  return {
    documentChanged: !hasDoc || patchedDocument !== inputText,
    removed: false,
    patchedDocument,
  };
}
