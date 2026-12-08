// The interlinear div: labelled lines aligned by whitespace tokens (Motif ADR 0005 D10).
import type { InterlinearLine, Run } from "./model.ts";

export const INTERLINEAR_LABELS = ["word", "morphemes", "gloss", "translation"] as const;

export interface AlignedColumn {
  word: string;
  /** Morphemes joined in the source by `-` or `=`, split here. */
  morphemes: string[];
  gloss: string[];
}

const plain = (runs: Run[]) => runs.map((r) => r.text).join("");

/** Splits a line into whitespace tokens. */
export const tokens = (s: string): string[] => s.split(/\s+/).filter(Boolean);

/** Aligns word, morpheme and gloss tokens column by column; extra tokens leave a column short. */
export function alignInterlinear(lines: InterlinearLine[]): {
  columns: AlignedColumn[];
  translation?: string;
  misaligned: boolean;
} {
  const get = (label: string) => lines.find((l) => l.label.toLowerCase() === label);
  const words = tokens(plain(get("word")?.runs ?? []));
  const morphs = tokens(plain(get("morphemes")?.runs ?? []));
  const glosses = tokens(plain(get("gloss")?.runs ?? []));
  const n = Math.max(words.length, morphs.length, glosses.length);
  const columns: AlignedColumn[] = [];
  for (let i = 0; i < n; i++) {
    columns.push({
      word: words[i] ?? "",
      morphemes: (morphs[i] ?? "").split(/(?<=[^-=])[-=](?=[^-=])/).filter(Boolean),
      gloss: (glosses[i] ?? "").split(/(?<=[^-=])[-=](?=[^-=])/).filter(Boolean),
    });
  }
  const tr = get("translation");
  return {
    columns,
    ...(tr ? { translation: plain(tr.runs) } : {}),
    misaligned: !(words.length === morphs.length && morphs.length === glosses.length),
  };
}
