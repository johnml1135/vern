import { parse as parseToml } from "smol-toml";
import { parseTextPolicyDelta, TEXT_POLICY_FORMAT, TextPolicyError } from "./text-policy.ts";

/**
 * The list settings of a `pangloss-text-policy/v1` file that Vern edits, as sparse deltas (`{ add, remove }`), so the
 * language pack's list still shows through. What a value means, how many are allowed and whether it is acceptable is
 * PanGloss's to say: Vern writes the delta and shows PanGloss's refusal.
 */
export type PolicyListField = "joiners" | "contactLanguages";

const TABLE: Record<PolicyListField | "equivalences", readonly [string, string]> = {
  joiners: ["segmentation", "joiners"],
  contactLanguages: ["contact_languages", "ordered"],
  equivalences: ["normalization", "equivalences"],
};

/** The words for a list in an error: the TOML name the person sees in the file. */
const NAME = (f: keyof typeof TABLE): string => TABLE[f].join(".");

export interface ListDelta {
  add: string[];
  remove: string[];
  /** The file writes this list another way (a full list, `replace`, an inline table): Vern shows it but does not edit it. */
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

function parseDoc(text: string): Table {
  parseTextPolicyDelta(text); // the format, and the errors PanGloss would also give
  return parseToml(text.replace(/^\uFEFF/, "")) as Table;
}

function at(doc: Table, field: keyof typeof TABLE): unknown {
  const [a, b] = TABLE[field];
  const outer = doc[a];
  return isTable(outer) ? outer[b] : undefined;
}

function readStrings(doc: Table, field: PolicyListField): ListDelta {
  const v = at(doc, field);
  if (v === undefined) return { add: [], remove: [] };
  if (!isTable(v) || Object.keys(v).some((k) => k !== "add" && k !== "remove"))
    return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  // Anything but lists of text is left to PanGloss to refuse; Vern only cannot edit it.
  if (!isStrings(add) || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  return { add, remove };
}

function readEquivalences(doc: Table): EquivalenceDelta {
  const v = at(doc, "equivalences");
  if (v === undefined) return { add: [], remove: [] };
  if (!isTable(v) || Object.keys(v).some((k) => k !== "add" && k !== "remove"))
    return { add: [], remove: [], byHand: true };
  const { add = [], remove = [] } = v;
  const rules: Equivalence[] = [];
  if (!Array.isArray(add) || !isStrings(remove)) return { add: [], remove: [], byHand: true };
  for (const r of add) {
    // A rule Vern cannot read back (PanGloss's to refuse) is left alone, not edited.
    if (
      !isTable(r) ||
      typeof r.id !== "string" ||
      typeof r.from !== "string" ||
      typeof r.to !== "string"
    )
      return { add: [], remove: [], byHand: true };
    if (r.note !== undefined && typeof r.note !== "string")
      return { add: [], remove: [], byHand: true };
    rules.push({
      id: r.id,
      from: r.from,
      to: r.to,
      ...(r.note !== undefined ? { note: r.note } : {}),
    });
  }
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
  return {
    joiners: readStrings(doc, "joiners"),
    contactLanguages: readStrings(doc, "contactLanguages"),
    equivalences: readEquivalences(doc),
  };
}

export type ListEdit =
  /** Puts a value in the list: undoes this file's removal of it, else adds it. */
  | { list: PolicyListField; op: "add" | "remove"; value: string }
  | { list: "equivalences"; op: "add"; rule: Equivalence }
  /** Takes a rule out by id: drops this file's own rule of that id, else removes the earlier one. */
  | { list: "equivalences"; op: "remove"; id: string }
  /** Drops this file's whole delta for the list: the value from before shows again. */
  | { list: PolicyListField | "equivalences"; op: "reset" };

const toml = (s: string): string => JSON.stringify(s).replace(/\u007f/g, "\\u007f");
const strings = (v: readonly string[]): string => `[${v.map(toml).join(", ")}]`;

function ruleToml(r: Equivalence): string {
  const parts = [`id = ${toml(r.id)}`, `from = ${toml(r.from)}`, `to = ${toml(r.to)}`];
  if (r.note !== undefined && r.note !== "") parts.push(`note = ${toml(r.note)}`);
  return `{ ${parts.join(", ")} }`;
}

/** The lines of the table for a delta (empty when the delta says nothing). */
function block(field: keyof typeof TABLE, delta: ListDelta | EquivalenceDelta): string[] {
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

const bare = (doc: Table): boolean => {
  const empty = (v: unknown): boolean =>
    isTable(v) ? Object.values(v).every(empty) : Array.isArray(v) && v.length === 0;
  return Object.entries(doc).every(([k, v]) => k === "format" || k === "language" || empty(v));
};

const ANY_HEADER = /^\s*\[/;
const headerOf = (field: keyof typeof TABLE): RegExp =>
  new RegExp(`^\\s*\\[\\s*${TABLE[field][0]}\\s*\\.\\s*${TABLE[field][1]}\\s*\\]\\s*(#.*)?$`);

function nextDelta(current: ListDeltas, edit: ListEdit): ListDelta | EquivalenceDelta {
  if (edit.list === "equivalences") {
    const d = current.equivalences;
    if (edit.op === "reset") return { add: [], remove: [] };
    if (edit.op === "add") {
      // Appended as asked: a duplicate id is PanGloss's to refuse.
      return { add: [...d.add, edit.rule], remove: d.remove };
    }
    const id = edit.id;
    return d.add.some((r) => r.id === id)
      ? { add: d.add.filter((r) => r.id !== id), remove: d.remove }
      : { add: d.add, remove: d.remove.includes(id) ? d.remove : [...d.remove, id] };
  }
  const d = current[edit.list];
  if (edit.op === "reset") return { add: [], remove: [] };
  const v = edit.value;
  if (edit.op === "add") {
    if (d.remove.includes(v)) return { add: d.add, remove: d.remove.filter((x) => x !== v) };
    return { add: d.add.includes(v) ? d.add : [...d.add, v], remove: d.remove };
  }
  if (d.add.includes(v)) return { add: d.add.filter((x) => x !== v), remove: d.remove };
  return { add: d.add, remove: d.remove.includes(v) ? d.remove : [...d.remove, v] };
}

/**
 * One list setting of a text-policy file edited as a sparse delta, as new file text: `[segmentation.joiners]`,
 * `[contact_languages.ordered]` or `[normalization.equivalences]` with `add` and `remove`. Only that table changes:
 * comments (those inside the table too, which stay under its header, unless the table goes), order and every other key
 * stay as they were. `text` is the file as it is, or undefined when there is none;
 * the answer is undefined when no file is needed any more. A file Vern cannot rewrite safely (invalid, another
 * format, this list written as a full list or `replace`) is a `TextPolicyError`; nothing else is checked here.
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
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
    const all = before.replace(/^\uFEFF/, "").split(/\r?\n/);
    if (all[all.length - 1] === "") all.pop();
    const head = headerOf(field);
    const start = all.findIndex((l) => head.test(l));
    const present = at(doc as Table, field) !== undefined;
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
      if (
        lines.length === 0 &&
        start > 0 &&
        (all[start - 1] ?? "").trim() === "" &&
        (start >= all.length || (all[start] ?? "").trim() === "")
      )
        all.splice(start - 1, 1);
    } else if (lines.length > 0) {
      if (all.length > 0 && (all[all.length - 1] ?? "").trim() !== "") all.push("");
      all.push(...lines);
    } else return before;
    out = `${bom}${all.join(eol)}${eol}`;
  }

  // The rewrite must say exactly the new delta and nothing else different: never write what this cannot read back.
  let after: Table;
  try {
    after = parseDoc(out);
    const want = parseListDeltas(out)[field];
    if (
      !same({ add: want.add, remove: want.remove }, { add: next.add, remove: next.remove }) ||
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
