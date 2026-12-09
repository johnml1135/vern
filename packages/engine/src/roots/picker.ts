import type { ProjectIndex } from "@vern/fieldworks";
import { posSignature } from "./document.ts";
import type { ClassSignature } from "./types.ts";

export interface ClassChoice {
  label: string;
  signature: ClassSignature;
  /** Stem entries in the project (index) or in the grammar (catalog) that have this class. */
  entryCount: number;
  /**
   * True when the signature comes from the grammar's catalog. False for project-derived classes:
   * the grammar may have no such class, and then the root is inactive.
   */
  checkedAgainstGrammar: boolean;
}

export const UNCHECKED_NOTE = "not yet checked against the grammar";

/**
 * Classes from the FieldWorks project: one per part of speech that stem entries use. These are
 * part-of-speech classes only; the grammar's own ClassCatalog (features, MPR) replaces them with
 * `classPickerFromCatalog` once PanGloss can serve it (#915).
 */
export function classPickerFromIndex(
  ix: Pick<ProjectIndex, "entryIds" | "entry" | "msa" | "partOfSpeech">,
  analysisWs: string,
): ClassChoice[] {
  const counts = new Map<string, number>();
  for (const id of ix.entryIds()) {
    const posIds = new Set<string>();
    for (const s of ix.entry(id)?.senses ?? []) {
      const msa = s.msaId ? ix.msa(s.msaId) : undefined;
      if (msa?.kind === "stem" && msa.partOfSpeech) posIds.add(msa.partOfSpeech);
    }
    for (const p of posIds) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const out: ClassChoice[] = [];
  for (const [id, n] of counts) {
    const p = ix.partOfSpeech(id);
    const label =
      p?.name[analysisWs] || p?.abbreviation[analysisWs] || Object.values(p?.name ?? {})[0] || id;
    out.push({
      label,
      signature: posSignature({ id, label }, n),
      entryCount: n,
      checkedAgainstGrammar: false,
    });
  }
  return out.sort((a, b) => (a.signature.pos?.id ?? "").localeCompare(b.signature.pos?.id ?? ""));
}

const featureText = (f: ClassSignature["features"][number]): string => {
  const v =
    "symbolic" in f.value
      ? f.value.symbolic.map((x) => x.label).join("/")
      : f.value.complex.map(featureText).join(" ");
  return `${f.feature.label}=${v}`;
};

/** Classes from the grammar's ClassCatalog: POS, then features and MPR in brackets. */
export function classPickerFromCatalog(signatures: readonly ClassSignature[]): ClassChoice[] {
  return signatures
    .map((s) => {
      const extra = [
        ...s.features.filter((f) => f.feature.id !== "__pos__").map(featureText),
        ...s.mpr.map((m) => m.label),
      ];
      const label = `${s.pos?.label ?? "(no part of speech)"}${extra.length ? ` [${extra.join(", ")}]` : ""}`;
      return { label, signature: s, entryCount: s.entry_count, checkedAgainstGrammar: true };
    })
    .sort((a, b) => a.label.localeCompare(b.label) || (a.signature.id < b.signature.id ? -1 : 1));
}

/**
 * A proper-noun class: its part of speech's label or id says "proper" or "name" (a grammar has no flag for it).
 * A name's gloss is the name (spellcheck.md, Added stems).
 */
export function isProperNounClass(c: Pick<ClassSignature, "pos">): boolean {
  const text = `${c.pos?.label ?? ""} ${c.pos?.id ?? ""}`;
  return /\bproper\b|\bnames?\b|\bpn\b|\bnprop\b/i.test(text);
}
