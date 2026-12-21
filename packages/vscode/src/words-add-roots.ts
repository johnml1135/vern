// Add Root for several words at once (vern#541): one save per stem, each handed to PanGloss, and what it made of each.
// PanGloss decides what a stem is and whether it can use it; nothing here checks or changes a word.
import { type ClassSignature, inactiveReason, type Result, refusalNotice } from "@vern/engine";
import { type Saved, saveNotice } from "./added-stems.ts";
import { plural } from "./format.ts";

export interface Refusal {
  word: string;
  reason: string;
  /** True when the root is in the roots file although PanGloss cannot use it. */
  saved: boolean;
}

export interface AddManyOutcome {
  added: string[];
  alreadyThere: string[];
  refused: Refusal[];
  /** What else the saves had to say (the roots file's fingerprint), each once. */
  notes: string[];
}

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
    const r = await save({ stem: word, gloss: "", class: cls });
    if (!r.ok) {
      out.refused.push({ word, reason: r.error.message, saved: false });
      continue;
    }
    const { written, applied, fingerprint } = r.value;
    if (!applied.ok) {
      out.refused.push({ word, reason: refusalNotice(applied.error), saved: true });
      continue;
    }
    const stem = word.trim().normalize("NFC");
    const entry =
      written.added[0] ??
      written.document.entries.find(
        (e) => e.stem.normalize("NFC") === stem && e.signatures.includes(cls.id),
      );
    const why = entry && inactiveReason(applied.value, entry.id);
    if (why) out.refused.push({ word, reason: why, saved: true });
    else (written.added.length > 0 ? out.added : out.alreadyThere).push(word);
    // The inactive stems are reported per word above; only the fingerprint part of the notice is left.
    const note = saveNotice(
      { ok: true, value: { ...applied.value, inactiveEntries: [] } },
      fingerprint,
    );
    if (note && !out.notes.includes(note)) out.notes.push(note);
  }
  return out;
}

const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The one message after a batch: how many were added, and every word that was not, with the reason. */
export function addManySummary(o: AddManyOutcome, total: number, classLabel: string): string {
  const parts = [
    `Vern: added ${o.added.length} of ${plural(total, "word")} as roots, class ${classLabel}.`,
  ];
  if (o.alreadyThere.length > 0) parts.push(`Already there: ${o.alreadyThere.join(", ")}.`);
  // Words refused for one reason are listed together, so a shared cause is said once.
  for (const saved of [true, false]) {
    const byReason = new Map<string, string[]>();
    for (const r of o.refused.filter((x) => x.saved === saved))
      byReason.set(r.reason, [...(byReason.get(r.reason) ?? []), r.word]);
    for (const [reason, words] of byReason)
      parts.push(
        sentence(
          `${saved ? "Saved, but PanGloss cannot use" : "Not added"}: ${words.join(", ")}: ${reason}`,
        ),
      );
  }
  return [...parts, ...o.notes].join(" ");
}
