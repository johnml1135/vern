import { parse as parseToml } from "smol-toml";
import { parseTextPolicyDelta, TEXT_POLICY_FORMAT, TextPolicyError } from "./text-policy.ts";

/**
 * The list settings of a `pangloss-text-policy/v1` file that Vern edits: as sparse deltas (`{ add, remove }`), so the
 * language pack's list still shows through, or in place when the file already writes a full array or `replace` list
 * (and for `contact_languages.ordered` when reordering, which requires replacing the pack's list). What a value means,
 * how many are allowed and whether it is acceptable is PanGloss's to say: Vern writes the change and shows PanGloss's
 * refusal.
 */
export type PolicyListField = "joiners" | "contactLanguages";

const TABLE: Record<PolicyListField | "equivalences", readonly [string, string]> = {
  joiners: ["segmentation", "joiners"],
  contactLanguages: ["contact_languages", "ordered"],
  equivalences: ["normalization", "equivalences"],
};

/** The words for a list in an error: the TOML name the person sees in the file. */
const NAME = (f: keyof typeof TABLE): string => TABLE[f].join(".");

export type StringListForm = "array" | "replace";
export type EquivalenceListForm = "tables" | "array" | "replace";

export interface ListDelta {
  add: string[];
  remove: string[];
  /** Present when the file writes this list as a full array or `{ replace = [...] }` (replaces lower layers). */
  replace?: string[];
  /** The TOML form when `replace` is present: full array under parent table (`"array"`) or `[table]\nreplace = [...]` (`"replace"`). */
  form?: StringListForm;
  /** The file writes this list another way (inline delta table, bad types, unknown keys): Vern shows it but does not edit it. */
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
  /** The TOML form when `replace` is present. */
  form?: EquivalenceListForm;
  byHand?: true;
}

export interface ListDeltas {
  joiners: ListDelta;
  contactLanguages: ListDelta;
  equivalences: EquivalenceDelta;
}

type Table = Record<string, unknown>;
const isTable = (v: unknown): v is Table =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

const ANY_HEADER = /^\s*\[/;
const headerOf = (field: keyof typeof TABLE): RegExp =>
  new RegExp(`^\\s*\\[\\s*${TABLE[field][0]}\\s*\\.\\s*${TABLE[field][1]}\\s*\\]\\s*(#.*)?$`);
const sectionHeaderOf = (section: string): RegExp =>
  new RegExp(`^\\s*\\[\\s*${section}\\s*\\]\\s*(#.*)?$`);
const arrayTableHeaderOf = (field: keyof typeof TABLE): RegExp =>
  new RegExp(`^\\s*\\[\\[\\s*${TABLE[field][0]}\\s*\\.\\s*${TABLE[field][1]}\\s*\\]\\]\\s*(#.*)?$`);
const subTableHeaderOf = (field: keyof typeof TABLE): RegExp =>
  new RegExp(`^\\s*\\[\\[?\\s*${TABLE[field][0]}\\s*\\.\\s*${TABLE[field][1]}\\s*\\.`);

function parseDoc(text: string): Table {
  parseTextPolicyDelta(text); // the format, and the errors PanGloss would also give
  return parseToml(text.replace(/^\uFEFF/, "")) as Table;
}

function splitLines(text: string): { bom: string; eol: string; lines: string[] } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return { bom, eol, lines };
}

function at(doc: Table, field: keyof typeof TABLE): unknown {
  const [a, b] = TABLE[field];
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

function readStrings(doc: Table, field: PolicyListField, lines: readonly string[]): ListDelta {
  const v = at(doc, field);
  if (v === undefined) return { add: [], remove: [] };
  if (Array.isArray(v)) {
    if (!isStrings(v)) return { add: [], remove: [], byHand: true };
    if (!findArrayKeySpan(lines, TABLE[field][0], TABLE[field][1]))
      return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: [...v], form: "array" };
  }
  if (!isTable(v)) return { add: [], remove: [], byHand: true };
  if (!lines.some((l) => headerOf(field).test(l))) return { add: [], remove: [], byHand: true };
  const keys = Object.keys(v);
  if (keys.includes("replace")) {
    if (keys.some((k) => k !== "replace") || !isStrings(v.replace))
      return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: [...v.replace], form: "replace" };
  }
  if (keys.some((k) => k !== "add" && k !== "remove")) return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  // Anything but lists of text is left to PanGloss to refuse; Vern only cannot edit it.
  if (!isStrings(add) || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  return { add, remove };
}

function readEquivalences(doc: Table, lines: readonly string[]): EquivalenceDelta {
  const v = at(doc, "equivalences");
  if (v === undefined) return { add: [], remove: [] };
  if (Array.isArray(v)) {
    const rules = readRules(v);
    if (!rules) return { add: [], remove: [], byHand: true };
    const isTables = lines.some((l) => arrayTableHeaderOf("equivalences").test(l));
    if (isTables) return { add: [], remove: [], replace: rules, form: "tables" };
    if (!findArrayKeySpan(lines, TABLE.equivalences[0], TABLE.equivalences[1]))
      return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: rules, form: "array" };
  }
  if (!isTable(v)) return { add: [], remove: [], byHand: true };
  if (
    !lines.some((l) => headerOf("equivalences").test(l)) ||
    lines.some((l) => subTableHeaderOf("equivalences").test(l))
  )
    return { add: [], remove: [], byHand: true };
  const keys = Object.keys(v);
  if (keys.includes("replace")) {
    if (keys.some((k) => k !== "replace")) return { add: [], remove: [], byHand: true };
    const rules = readRules(v.replace);
    if (!rules) return { add: [], remove: [], byHand: true };
    return { add: [], remove: [], replace: rules, form: "replace" };
  }
  if (keys.some((k) => k !== "add" && k !== "remove")) return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  const rules = readRules(add);
  if (!rules || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  return { add: rules, remove };
}

/** The list settings a file sets (all empty for no file). Throws `TextPolicyError` for a document PanGloss would refuse. */
export function parseListDeltas(text: string | undefined): ListDeltas {
  if (text === undefined || text.trim() === "")
    return {
      joiners: { add: [], remove: [] },
      contactLanguages: { add: [], remove: [] },
      equivalences: { add: [], remove: [] },
    };
  const doc = parseDoc(text);
  const { lines } = splitLines(text);
  return {
    joiners: readStrings(doc, "joiners", lines),
    contactLanguages: readStrings(doc, "contactLanguages", lines),
    equivalences: readEquivalences(doc, lines),
  };
}

export type ListEdit =
  /** Puts a value in the list: undoes this file's removal of it, else adds it (appends when in full-list/replace form). */
  | { list: PolicyListField; op: "add" | "remove"; value: string }
  /** Sets the whole ordered list (replaces the pack's list), keeping full-array form if present else `replace` form. */
  | { list: "contactLanguages"; op: "replace"; values: string[] }
  | { list: "equivalences"; op: "add"; rule: Equivalence }
  /** Updates an equivalence by id in one write: in place for `replace` or this file's `add`, else `remove` + `add` with the same id. */
  | { list: "equivalences"; op: "update"; rule: Equivalence }
  /** Takes a rule out by id: drops this file's own rule of that id, else removes the earlier one. */
  | { list: "equivalences"; op: "remove"; id: string }
  /** Drops this file's whole delta or full list for the setting: the value from before shows again. */
  | { list: PolicyListField | "equivalences"; op: "reset" };

const toml = (s: string): string => JSON.stringify(s).replace(/\u007f/g, "\\u007f");
const strings = (v: readonly string[]): string => `[${v.map(toml).join(", ")}]`;

const cleanRule = (r: Equivalence): Equivalence => ({
  id: r.id,
  from: r.from,
  to: r.to,
  ...(r.note !== undefined && r.note !== "" ? { note: r.note } : {}),
});

function ruleToml(r: Equivalence): string {
  const parts = [`id = ${toml(r.id)}`, `from = ${toml(r.from)}`, `to = ${toml(r.to)}`];
  if (r.note !== undefined && r.note !== "") parts.push(`note = ${toml(r.note)}`);
  return `{ ${parts.join(", ")} }`;
}

function ruleLines(r: Equivalence): string[] {
  const lines = [`id = ${toml(r.id)}`, `from = ${toml(r.from)}`, `to = ${toml(r.to)}`];
  if (r.note !== undefined && r.note !== "") lines.push(`note = ${toml(r.note)}`);
  return lines;
}

function formatRuleArrayLines(rules: readonly Equivalence[]): string[] {
  if (rules.length === 0) return ["[]"];
  return ["[", ...rules.map((r) => `  ${ruleToml(r)},`), "]"];
}

/** The lines of the `[outer.inner]` table for a delta or `replace` form (empty when nothing is set). */
function block(field: keyof typeof TABLE, delta: ListDelta | EquivalenceDelta): string[] {
  if (delta.replace !== undefined && delta.form === "replace") {
    const lines = [`[${NAME(field)}]`];
    if (field === "equivalences") {
      const arr = formatRuleArrayLines(delta.replace as Equivalence[]);
      if (arr.length === 1) lines.push(`replace = ${arr[0]}`);
      else lines.push("replace = [", ...arr.slice(1));
    } else {
      lines.push(`replace = ${strings(delta.replace as string[])}`);
    }
    return lines;
  }
  if (delta.add.length === 0 && delta.remove.length === 0) return [];
  const lines = [`[${NAME(field)}]`];
  if (delta.add.length > 0) {
    if (field === "equivalences")
      lines.push("add = [", ...(delta.add as Equivalence[]).map((r) => `  ${ruleToml(r)},`), "]");
    else lines.push(`add = ${strings(delta.add as string[])}`);
  }
  if (delta.remove.length > 0) lines.push(`remove = ${strings(delta.remove)}`);
  return lines;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const without = (doc: Table, field: keyof typeof TABLE): Table => {
  const [a, b] = TABLE[field];
  const outer = doc[a];
  if (!isTable(outer)) return doc;
  const { [b]: _gone, ...rest } = outer;
  const { [a]: _outer, ...others } = doc;
  return Object.keys(rest).length === 0 ? others : { ...others, [a]: rest };
};

/** Empty tables hold nothing; an explicit empty array (`joiners = []`) overrides a lower layer and is NOT bare. */
const bare = (doc: Table): boolean => {
  const empty = (v: unknown): boolean => isTable(v) && Object.values(v).every(empty);
  return Object.entries(doc).every(([k, v]) => k === "format" || k === "language" || empty(v));
};

function findArrayEnd(
  lines: readonly string[],
  startLine: number,
  startCol: number,
): { endLine: number; endCol: number } | undefined {
  let depth = 0;
  let state: "normal" | "basic" | "literal" | "ml_basic" | "ml_literal" = "normal";
  for (let lineIdx = startLine; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? "";
    for (let col = lineIdx === startLine ? startCol : 0; col < line.length; col++) {
      const ch = line[col];
      if (state === "ml_basic") {
        if (ch === "\\") {
          col++;
          continue;
        }
        if (line.startsWith('"""', col)) {
          state = "normal";
          col += 2;
        }
        continue;
      }
      if (state === "ml_literal") {
        if (line.startsWith("'''", col)) {
          state = "normal";
          col += 2;
        }
        continue;
      }
      if (state === "basic") {
        if (ch === "\\") {
          col++;
          continue;
        }
        if (ch === '"') state = "normal";
        continue;
      }
      if (state === "literal") {
        if (ch === "'") state = "normal";
        continue;
      }
      if (ch === "#") break;
      if (line.startsWith('"""', col)) {
        state = "ml_basic";
        col += 2;
        continue;
      }
      if (line.startsWith("'''", col)) {
        state = "ml_literal";
        col += 2;
        continue;
      }
      if (ch === '"') {
        state = "basic";
        continue;
      }
      if (ch === "'") {
        state = "literal";
        continue;
      }
      if (ch === "[") depth++;
      else if (ch === "]") {
        depth--;
        if (depth === 0) return { endLine: lineIdx, endCol: col };
      }
    }
    if (state === "basic" || state === "literal") return undefined;
  }
  return undefined;
}

interface ArrayKeySpan {
  kind: "section" | "dotted";
  secStart: number;
  secEnd: number;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

function findArrayKeySpan(
  lines: readonly string[],
  section: string,
  key: string,
): ArrayKeySpan | undefined {
  const secHead = sectionHeaderOf(section);
  const secStart = lines.findIndex((l) => secHead.test(l));
  if (secStart >= 0) {
    let secEnd = lines.findIndex((l, i) => i > secStart && ANY_HEADER.test(l));
    if (secEnd < 0) secEnd = lines.length;
    const keyRe = new RegExp(`^(\\s*${key}\\s*=\\s*)\\[`);
    for (let i = secStart + 1; i < secEnd; i++) {
      const m = keyRe.exec(lines[i] ?? "");
      if (!m) continue;
      const startCol = m[1]?.length ?? 0;
      const end = findArrayEnd(lines, i, startCol);
      if (!end) return undefined;
      return { kind: "section", secStart, secEnd, startLine: i, startCol, ...end };
    }
  }
  const firstHead = lines.findIndex((l) => ANY_HEADER.test(l));
  const limit = firstHead < 0 ? lines.length : firstHead;
  const dottedRe = new RegExp(`^(\\s*${section}\\s*\\.\\s*${key}\\s*=\\s*)\\[`);
  for (let i = 0; i < limit; i++) {
    const m = dottedRe.exec(lines[i] ?? "");
    if (!m) continue;
    const startCol = m[1]?.length ?? 0;
    const end = findArrayEnd(lines, i, startCol);
    if (!end) return undefined;
    return { kind: "dotted", secStart: -1, secEnd: -1, startLine: i, startCol, ...end };
  }
  return undefined;
}

interface TableBlock {
  start: number;
  keep: number;
}

function findArrayTableBlocks(lines: readonly string[], field: keyof typeof TABLE): TableBlock[] {
  const head = arrayTableHeaderOf(field);
  const blocks: TableBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!head.test(lines[i] ?? "")) continue;
    let end = lines.findIndex((l, j) => j > i && ANY_HEADER.test(l));
    if (end < 0) end = lines.length;
    let keep = end;
    while (keep > i + 1 && (lines[keep - 1] ?? "").trim() === "") keep--;
    // Keep standalone comments immediately preceding the next header attached to that header.
    if (end < lines.length) {
      let c = keep;
      while (c > i + 1 && /^\s*#/.test(lines[c - 1] ?? "")) c--;
      if (c < keep) {
        while (c > i + 1 && (lines[c - 1] ?? "").trim() === "") c--;
        keep = c;
      }
    }
    blocks.push({ start: i, keep });
  }
  return blocks;
}

function tidyBlankLineAround(lines: string[], index: number): void {
  if (
    index > 0 &&
    (lines[index - 1] ?? "").trim() === "" &&
    (index >= lines.length || (lines[index] ?? "").trim() === "")
  )
    lines.splice(index - 1, 1);
}

function removeSectionIfEmpty(lines: string[], secStart: number): void {
  let secEnd = lines.findIndex((l, i) => i > secStart && ANY_HEADER.test(l));
  if (secEnd < 0) secEnd = lines.length;
  const hasContent = lines
    .slice(secStart + 1, secEnd)
    .some((l) => l.trim() !== "" && !/^\s*#/.test(l));
  if (hasContent) return;
  let keep = secEnd;
  while (keep > secStart + 1 && (lines[keep - 1] ?? "").trim() === "") keep--;
  lines.splice(secStart, keep - secStart);
  tidyBlankLineAround(lines, secStart);
}

function replaceArraySpan(lines: string[], span: ArrayKeySpan, formatted: string[]): void {
  const prefix = (lines[span.startLine] ?? "").slice(0, span.startCol);
  const suffix = (lines[span.endLine] ?? "").slice(span.endCol + 1);
  const out =
    formatted.length === 1
      ? [`${prefix}${formatted[0]}${suffix}`]
      : [
          `${prefix}${formatted[0]}`,
          ...formatted.slice(1, -1),
          `${formatted[formatted.length - 1]}${suffix}`,
        ];
  lines.splice(span.startLine, span.endLine - span.startLine + 1, ...out);
}

function nextDelta(current: ListDeltas, edit: ListEdit): ListDelta | EquivalenceDelta {
  if (edit.list === "equivalences") {
    const d = current.equivalences;
    if (edit.op === "reset") return { add: [], remove: [] };
    if (d.replace !== undefined) {
      if (edit.op === "add") {
        // Appended as asked: a duplicate id is PanGloss's to refuse.
        return { add: [], remove: [], replace: [...d.replace, cleanRule(edit.rule)], form: d.form };
      }
      if (edit.op === "update") {
        const cleaned = cleanRule(edit.rule);
        const idx = d.replace.findIndex((r) => r.id === cleaned.id);
        const next =
          idx >= 0 ? d.replace.map((r, i) => (i === idx ? cleaned : r)) : [...d.replace, cleaned];
        return { add: [], remove: [], replace: next, form: d.form };
      }
      const next = d.replace.filter((r) => r.id !== edit.id);
      return {
        add: [],
        remove: [],
        replace: next,
        // TOML has no syntax for an empty `[[...]]` array-of-tables, so an empty full list becomes `equivalences = []`.
        form: d.form === "tables" && next.length === 0 ? "array" : d.form,
      };
    }
    if (edit.op === "add") {
      // Appended as asked: a duplicate id is PanGloss's to refuse.
      return { add: [...d.add, cleanRule(edit.rule)], remove: d.remove };
    }
    if (edit.op === "update") {
      const cleaned = cleanRule(edit.rule);
      const id = cleaned.id;
      if (d.add.some((r) => r.id === id)) {
        return {
          add: d.add.map((r) => (r.id === id ? cleaned : r)),
          remove: d.remove,
        };
      }
      return {
        add: [...d.add, cleaned],
        remove: d.remove.includes(id) ? d.remove : [...d.remove, id],
      };
    }
    const id = edit.id;
    return d.add.some((r) => r.id === id)
      ? { add: d.add.filter((r) => r.id !== id), remove: d.remove }
      : { add: d.add, remove: d.remove.includes(id) ? d.remove : [...d.remove, id] };
  }
  const d = current[edit.list];
  if (edit.op === "reset") return { add: [], remove: [] };
  if (edit.op === "replace") {
    return {
      add: [],
      remove: [],
      replace: [...edit.values],
      form: d.form ?? "replace",
    };
  }
  if (d.replace !== undefined) {
    const v = edit.value;
    if (edit.op === "add") {
      return {
        add: [],
        remove: [],
        replace: d.replace.includes(v) ? d.replace : [...d.replace, v],
        form: d.form,
      };
    }
    return {
      add: [],
      remove: [],
      replace: d.replace.filter((x) => x !== v),
      form: d.form,
    };
  }
  const v = edit.value;
  if (edit.op === "add") {
    if (d.remove.includes(v)) return { add: d.add, remove: d.remove.filter((x) => x !== v) };
    return { add: d.add.includes(v) ? d.add : [...d.add, v], remove: d.remove };
  }
  if (d.add.includes(v)) return { add: d.add.filter((x) => x !== v), remove: d.remove };
  return { add: d.add, remove: d.remove.includes(v) ? d.remove : [...d.remove, v] };
}

function rewriteTableHeader(
  all: string[],
  field: keyof typeof TABLE,
  present: boolean,
  lines: string[],
): void {
  const head = headerOf(field);
  const start = all.findIndex((l) => head.test(l));
  if (start < 0 && present)
    throw new TextPolicyError(
      `${NAME(field)} is written in a form Vern does not edit; change the file by hand`,
    );
  if (start >= 0) {
    let end = all.findIndex((l, i) => i > start && ANY_HEADER.test(l));
    if (end < 0) end = all.length;
    // Keep the blank line that separated the table from the next one.
    let keep = end;
    while (keep > start + 1 && (all[keep - 1] ?? "").trim() === "") keep--;
    // Comment lines inside the table stay, under its header; they go with the table when its delta is gone.
    const notes = all.slice(start + 1, keep).filter((l) => /^\s*#/.test(l));
    const [, ...body] = lines;
    all.splice(
      start,
      keep - start,
      ...(lines.length > 0 ? [all[start] ?? "", ...notes, ...body] : []),
    );
    if (lines.length === 0) tidyBlankLineAround(all, start);
  } else if (lines.length > 0) {
    if (all.length > 0 && (all[all.length - 1] ?? "").trim() !== "") all.push("");
    all.push(...lines);
  }
}

function rewriteEquivalenceTables(
  all: string[],
  currentRules: readonly Equivalence[],
  next: EquivalenceDelta,
  edit: ListEdit,
): void {
  const blocks = findArrayTableBlocks(all, "equivalences");
  if (blocks.length !== currentRules.length)
    throw new TextPolicyError(
      `${NAME("equivalences")} is written in a form Vern does not edit; change the file by hand`,
    );
  if (edit.op === "reset") {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i] as TableBlock;
      all.splice(b.start, b.keep - b.start);
      tidyBlankLineAround(all, b.start);
    }
    return;
  }
  if (edit.op === "add" && edit.list === "equivalences") {
    const last = blocks[blocks.length - 1] as TableBlock;
    all.splice(last.keep, 0, "", "[[normalization.equivalences]]", ...ruleLines(edit.rule));
    return;
  }
  if (edit.op === "update" && edit.list === "equivalences") {
    const cleaned = cleanRule(edit.rule);
    const idx = currentRules.findIndex((r) => r.id === cleaned.id);
    if (idx >= 0) {
      const b = blocks[idx] as TableBlock;
      const notes = all.slice(b.start + 1, b.keep).filter((l) => /^\s*#/.test(l));
      all.splice(b.start, b.keep - b.start, all[b.start] ?? "", ...notes, ...ruleLines(cleaned));
      return;
    }
    const last = blocks[blocks.length - 1] as TableBlock;
    all.splice(last.keep, 0, "", "[[normalization.equivalences]]", ...ruleLines(cleaned));
    return;
  }
  if (edit.op === "remove" && edit.list === "equivalences") {
    const nextRules = next.replace ?? [];
    if (nextRules.length === 0) {
      // Replace the last `[[normalization.equivalences]]` block(s) with an empty full array to keep replacing lower layers.
      const first = blocks[0] as TableBlock;
      for (let i = blocks.length - 1; i >= 1; i--) {
        const b = blocks[i] as TableBlock;
        all.splice(b.start, b.keep - b.start);
        tidyBlankLineAround(all, b.start);
      }
      const normHead = sectionHeaderOf("normalization");
      const hasNorm = all.some((l) => normHead.test(l));
      if (hasNorm) {
        all.splice(first.start, first.keep - first.start);
        tidyBlankLineAround(all, first.start);
        const normStart = all.findIndex((l) => normHead.test(l));
        let normEnd = all.findIndex((l, i) => i > normStart && ANY_HEADER.test(l));
        if (normEnd < 0) normEnd = all.length;
        let last = normEnd - 1;
        while (last > normStart && (all[last] ?? "").trim() === "") last--;
        all.splice(last + 1, 0, "equivalences = []");
      } else {
        all.splice(first.start, first.keep - first.start, "[normalization]", "equivalences = []");
      }
      return;
    }
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (currentRules[i]?.id !== edit.id) continue;
      const b = blocks[i] as TableBlock;
      all.splice(b.start, b.keep - b.start);
      tidyBlankLineAround(all, b.start);
    }
  }
}

/**
 * One list setting of a text-policy file edited as a sparse delta (`{ add, remove }`), as a `replace` table (for
 * reordering `contact_languages.ordered`), or in place when already written as a full array (`joiners = [...]`,
 * `ordered = [...]`, `[[normalization.equivalences]]`, `equivalences = [...]`) or `replace` table. Only that setting
 * changes: comments (those inside its table too, unless the table goes), order and every other key stay as they were.
 * `text` is the file as it is, or undefined when there is none; the answer is undefined when no file is needed any more.
 * A file Vern cannot rewrite safely (invalid, another format, inline delta table, bad types) is a `TextPolicyError`;
 * nothing else is checked here.
 */
export function editPolicyList(
  text: string | undefined,
  tag: string,
  edit: ListEdit,
): string | undefined {
  const field = edit.list;
  const before = text === undefined || text.trim() === "" ? undefined : text;
  const doc = before === undefined ? undefined : parseDoc(before);
  const current = parseListDeltas(before);
  const held = current[field];
  if (held.byHand)
    throw new TextPolicyError(
      `${NAME(field)} is written in a form Vern does not edit; change the file by hand`,
    );
  const next = nextDelta(current, edit);
  const lines = block(field, next);

  let out: string;
  if (before === undefined) {
    if (lines.length === 0) return undefined;
    out = `format = "${TEXT_POLICY_FORMAT}"\nlanguage = ${toml(tag)}\n\n${lines.join("\n")}\n`;
  } else {
    const { bom, eol, lines: all } = splitLines(before);
    const present = at(doc as Table, field) !== undefined;
    if (held.form === "tables" && field === "equivalences") {
      rewriteEquivalenceTables(
        all,
        (held as EquivalenceDelta).replace ?? [],
        next as EquivalenceDelta,
        edit,
      );
    } else if (held.form === "array") {
      const span = findArrayKeySpan(all, TABLE[field][0], TABLE[field][1]);
      if (!span)
        throw new TextPolicyError(
          `${NAME(field)} is written in a form Vern does not edit; change the file by hand`,
        );
      if (edit.op === "reset") {
        const count = span.endLine - span.startLine + 1;
        all.splice(span.startLine, count);
        if (span.kind === "section") removeSectionIfEmpty(all, span.secStart);
        else tidyBlankLineAround(all, span.startLine);
      } else {
        const formatted =
          field === "equivalences"
            ? formatRuleArrayLines((next as EquivalenceDelta).replace ?? [])
            : [strings((next as ListDelta).replace ?? [])];
        replaceArraySpan(all, span, formatted);
      }
    } else {
      if (edit.op === "reset" && !present) return before;
      rewriteTableHeader(all, field, present, lines);
    }
    out = `${bom}${all.join(eol)}${eol}`;
  }

  // The rewrite must say exactly the new delta/list and nothing else different: never write what this cannot read back.
  let after: Table;
  try {
    after = parseDoc(out);
    const want = parseListDeltas(out)[field];
    const shape = (d: ListDelta | EquivalenceDelta) => ({
      add: d.add,
      remove: d.remove,
      ...(d.replace !== undefined ? { replace: d.replace } : {}),
    });
    if (
      !same(shape(want), shape(next)) ||
      want.form !== next.form ||
      want.byHand ||
      (doc !== undefined && !same(without(after, field), without(doc, field)))
    )
      throw new TextPolicyError("mismatch");
  } catch {
    throw new TextPolicyError(
      "Vern could not rewrite the text policy safely; change the file by hand",
    );
  }
  return bare(after) ? undefined : out;
}
