import type { ProjectIndex } from "@vern/fieldworks";
import type { ClassInfo } from "../types.ts";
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
  /** Up to three citation forms of roots in the class (PanGloss `classInfo`); none for a project-derived class. */
  sampleRoots: string[];
}

/** The label with its sample roots, as a person reads it: `class 9/10 (e.g. mtu, mti)`. Never an id. */
export function classText(c: Pick<ClassChoice, "label" | "sampleRoots">): string {
  return c.sampleRoots.length > 0 ? `${c.label} (e.g. ${c.sampleRoots.join(", ")})` : c.label;
}

export const UNCHECKED_NOTE = "not yet checked against the grammar";

/**
 * Classes from the FieldWorks project: one per part of speech that stem entries use.
 *
 * Retained only for the legacy `vern.addRoot` / `vern.checkRoots` commands (and their tests without a PanGloss binary);
 * PanGloss has served `inventory.stemClasses` since v0.39.26 (`classPickerFromCatalog`).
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
      sampleRoots: [],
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

/**
 * Classes from the grammar's ClassCatalog. A class PanGloss named (`info`, its `classInfo`: v0.41.0) leads with that
 * name, which is the inflection class when it has one and else only the part of speech; for a part of speech only, what
 * else sets the class apart (rule features, other features, MPR) follows in brackets, so lines that share a part of
 * speech differ by those, not by their sample roots (#398). A class PanGloss did not name is POS, then features and MPR in brackets. Lines that
 * still read alike (a person cannot tell them apart by name) say how many entries each has.
 */
export function classPickerFromCatalog(
  signatures: readonly ClassSignature[],
  info: Readonly<Record<string, ClassInfo>> = {},
): ClassChoice[] {
  const out = signatures.map((s) => {
    const named = info[s.id];
    const extra = [
      ...s.features.filter((f) => f.feature.id !== "__pos__").map(featureText),
      ...s.mpr.map((m) => m.label),
    ];
    const lead = named?.name ?? s.pos?.label ?? "(no part of speech)";
    // An inflection class name is what users know the class by: it stands alone. A class that is only a part of
    // speech gets what else it is made of (rule features, features, MPR).
    const ofIc = named?.parts.some((p) => p.kind === "inflectionClass") === true;
    const parts = (named?.parts ?? []).filter((p) => p.kind === "ruleFeature").map((p) => p.name);
    const more = ofIc ? [] : [...new Set([...parts, ...extra])].filter((x) => x !== lead);
    return {
      label: `${lead}${more.length ? ` [${more.join(", ")}]` : ""}`,
      signature: s,
      entryCount: s.entryCount,
      checkedAgainstGrammar: true,
      sampleRoots: named?.sampleRoots ?? [],
    };
  });
  const alike = new Map<string, number>();
  for (const c of out) alike.set(c.label, (alike.get(c.label) ?? 0) + 1);
  return out
    .map((c) =>
      (alike.get(c.label) ?? 0) > 1
        ? { ...c, label: `${c.label}, ${c.entryCount} ${c.entryCount === 1 ? "entry" : "entries"}` }
        : c,
    )
    .sort((a, b) => a.label.localeCompare(b.label) || (a.signature.id < b.signature.id ? -1 : 1));
}
