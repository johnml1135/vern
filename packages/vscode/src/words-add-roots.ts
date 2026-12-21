// Add Root for several words at once (vern#541): one save per stem, each handed to PanGloss, and what it made of each.
// PanGloss decides what a stem is and whether it can use it; nothing here checks or changes a word.
import { type ClassSignature, inactiveReason, type Result, refusalNotice } from "@vern/engine";
import { type Saved, saveNotice } from "./added-stems.ts";
import { plural } from "./format.ts";
import type { WordRow } from "./words-controller.ts";
import { rowFlags } from "./words-why.ts";

export interface Refusal {
  word: string;
  reason: string;
  /**
   * `unusable`: saved, and PanGloss refused it. `unasked`: saved, and PanGloss gave no answer about it. `not-added`:
   * not written. `failed`: the save threw, so whether it was written is not known.
   */
  kind: "unusable" | "unasked" | "not-added" | "failed";
}

export interface AddManyOutcome {
  added: string[];
  alreadyThere: string[];
  refused: Refusal[];
  /** What else the saves had to say (the roots file's fingerprint), each once. */
  notes: string[];
}

/** PanGloss's answers that are about what it was sent; any other error means it was not heard from. */
const REFUSALS = new Set([
  "bad_request",
  "lexicon_invalid",
  "lexicon_schema_unsupported",
  "lexicon_grammar_mismatch",
  "lexicon_unavailable",
  "unsupported_op",
]);

/** Saves each word in turn as a root of `cls`; a word that fails is recorded with its reason and the rest go on. */
export async function addEach(
  words: readonly string[],
  cls: ClassSignature,
  save: (item: { stem: string; gloss: string; class: ClassSignature }) => Promise<Result<Saved>>,
  onWord?: (done: number) => void,
): Promise<AddManyOutcome> {
  const out: AddManyOutcome = { added: [], alreadyThere: [], refused: [], notes: [] };
  for (const [i, word] of words.entries()) {
    onWord?.(i);
    try {
      const r = await save({ stem: word, gloss: "", class: cls });
      if (!r.ok) {
        out.refused.push({ word, reason: r.error.message, kind: "not-added" });
        continue;
      }
      const { written, applied, fingerprint } = r.value;
      if (!applied.ok) {
        out.refused.push(
          REFUSALS.has(applied.error.code)
            ? { word, reason: refusalNotice(applied.error), kind: "unusable" }
            : { word, reason: applied.error.message, kind: "unasked" },
        );
        continue;
      }
      const entry = written.added[0] ?? entryOf(written.document, word, cls);
      const why = entry && inactiveReason(applied.value, entry.id);
      if (why) out.refused.push({ word, reason: why, kind: "unusable" });
      else (written.added.length > 0 ? out.added : out.alreadyThere).push(word);
      // The inactive stems are reported per word above; only the fingerprint part of the notice is left.
      const note = saveNotice(
        { ok: true, value: { ...applied.value, inactiveEntries: [] } },
        fingerprint,
      );
      if (note && !out.notes.includes(note)) out.notes.push(note);
    } catch (e) {
      // One word must not cost the others their summary and the recheck.
      out.refused.push({
        word,
        reason: e instanceof Error ? e.message : String(e),
        kind: "failed",
      });
    }
  }
  return out;
}

/** The entry of the roots file for a word and class, as `acceptRoots` matches them. */
export function entryOf(
  doc: Saved["written"]["document"],
  word: string,
  cls: ClassSignature,
): Saved["written"]["document"]["entries"][number] | undefined {
  const stem = word.trim().normalize("NFC");
  return doc.entries.find((e) => e.stem.normalize("NFC") === stem && e.signatures.includes(cls.id));
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

const HEAD: Record<Refusal["kind"], string> = {
  unusable: "Saved, but PanGloss cannot use",
  unasked: "Saved, but PanGloss could not be asked (it reads the roots at its next start)",
  "not-added": "Not added",
  failed: "Failed (look in the roots file)",
};

/** Longer than this and the notification cuts the message off. */
const LONG_MESSAGE = 300;

/** Puts the output channel's name early in a long message, where the notification still shows it. */
function withChannel(head: string, rest: readonly string[]): string {
  const whole = [head, ...rest].join(" ");
  return whole.length <= LONG_MESSAGE
    ? whole
    : [head, 'The whole list is in the "Vern Roots" output.', ...rest].join(" ");
}

/** Words refused for one reason are listed together, so a shared cause is said once. */
function refusalLines(refused: readonly Refusal[]): string[] {
  return (Object.keys(HEAD) as Refusal["kind"][]).flatMap((kind) => {
    const byReason = new Map<string, string[]>();
    for (const r of refused.filter((x) => x.kind === kind))
      byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r.word]);
    return [...byReason].map(([reason, words]) =>
      sentence(`${HEAD[kind]}: ${words.join(", ")}: ${reason}`),
    );
  });
}

/** The one message after a batch: how many were added, and every word that was not, with the reason. */
export function addManySummary(o: AddManyOutcome, total: number, classLabel: string): string {
  return withChannel(
    `Vern: added ${o.added.length} of ${plural(total, "word")} as roots, class ${classLabel}.`,
    [
      ...(o.alreadyThere.length > 0 ? [`Already there: ${o.alreadyThere.join(", ")}.`] : []),
      ...refusalLines(o.refused),
      ...o.notes,
    ],
  );
}

/** The message after Add Root on one word: what was saved and what PanGloss answered. */
export function addOneMessage(
  o: AddManyOutcome,
  stem: string,
  classLabel: string,
  path: string,
): string {
  const refused = o.refused[0];
  let head: string;
  if (refused?.kind === "unusable")
    head = `Vern: saved "${stem}" to ${path}, but PanGloss cannot use it: ${sentence(refused.reason)}`;
  else if (refused?.kind === "unasked")
    head = `Vern: saved "${stem}" to ${path}, but PanGloss could not be asked (${refused.reason.replace(/[.\s]+$/, "")}); it reads the roots at its next start.`;
  else if (refused?.kind === "failed")
    head = `Vern: adding "${stem}" failed, and it may or may not be in the roots file: ${sentence(refused.reason)}`;
  else if (refused) head = `Vern: "${stem}" was not added: ${sentence(refused.reason)}`;
  else if (o.alreadyThere.length > 0)
    head = `Vern: "${stem}" was already added as ${classLabel}; nothing changed.`;
  else head = `Vern: saved "${stem}" to ${path} as ${classLabel}; PanGloss takes it.`;
  return [head, ...o.notes].join(" ");
}

/** A selected row of the Words view, as much of it as the choice of rows needs. */
export interface SelectedRow {
  kind: string;
  project?: string | undefined;
  group?: unknown;
  row?: unknown;
}

export interface UnknownRow {
  word: string;
  project: string;
}

/** The selected rows Add Root works on (those whose menu offers it), and how many others were selected. */
export function unknownRows(nodes: readonly SelectedRow[]): {
  rows: UnknownRow[];
  leftOut: number;
} {
  const rows = nodes.flatMap((n): UnknownRow[] => {
    if (n.kind !== "word" || !n.project) return [];
    const row = n.row as WordRow;
    return rowFlags(n.project, n.group as string, row.verdict).includes("vern.unknownWord")
      ? [{ word: row.word, project: n.project }]
      : [];
  });
  return { rows, leftOut: nodes.length - rows.length };
}

/** The words of the chosen project, each once, and how many rows belong to another project. */
export function wordsOfProject(
  rows: readonly UnknownRow[],
  isChosen: (project: string) => boolean,
): { words: string[]; elsewhere: number } {
  const here = rows.filter((r) => isChosen(r.project));
  return { words: [...new Set(here.map((r) => r.word))], elsewhere: rows.length - here.length };
}

/** What of the selection is left out, said before anything is written. */
export function leftOutNotes(elsewhere: number, leftOut: number): string[] {
  return [
    ...(elsewhere > 0 ? [`${plural(elsewhere, "word")} of another project left out`] : []),
    ...(leftOut > 0 ? [`${plural(leftOut, "selected row")} not an unknown word, left out`] : []),
  ];
}
