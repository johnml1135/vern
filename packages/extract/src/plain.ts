import { identityMap } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * The spans of plain text: one identity span per paragraph (a run of lines between blank lines). `base` is the file
 * offset of `raw`'s first character, for a block read on its own.
 */
export function plainSpans(raw: string, base = 0): Span[] {
  const spans: Span[] = [];
  const nl = String.raw`(?:\r\n|\r(?!\n)|\n)`;
  const sep = new RegExp(`${nl}[ \t]*(?:${nl}[ \t]*)+`, "g");
  let from = 0;
  const emit = (a: number, b: number) => {
    const slice = raw.slice(a, b);
    const lead = slice.length - slice.trimStart().length;
    const text = slice.trim();
    if (text === "") return;
    const start = base + a + lead;
    spans.push({ text, raw: [start, start + text.length], map: identityMap(start, text.length) });
  };
  for (const m of raw.matchAll(sep)) {
    emit(from, m.index);
    from = m.index + m[0].length;
  }
  emit(from, raw.length);
  return spans;
}

/** Plain text: one identity span per paragraph (a run of lines between blank lines). */
export const plainTextExtractor: Extractor = {
  id: "plain",
  kinds: ["plaintext"],
  extract(raw) {
    return { spans: plainSpans(raw), diagnostics: [] };
  },
};
