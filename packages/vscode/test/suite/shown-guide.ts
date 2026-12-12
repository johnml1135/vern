// Generated Guide text for test/suite/shown.test.ts: as long as the tam Guide (1,647 lines), from public words only.
const FRONT = (analysis: string, vernacular: string) =>
  `---\nfwmd: 1\nanalysis: "${analysis}"\nvernacular: "${vernacular}"\n---\n\n# A generated Guide\n\n`;

export interface GeneratedGuide {
  text: string;
  lines: number;
  /** Zero-based line of each finding the generator planted, in file order. */
  planted: number[];
}

/**
 * Interlinear examples with a Motif-rule problem planted in every `every`th one: its gloss line has fewer words than
 * its word line. The rest are aligned. No engine is needed to find them.
 */
export function guideWithMisalignedExamples(sections: number, every: number): GeneratedGuide {
  const out: string[] = [];
  const planted: number[] = [];
  let text = FRONT("en", "id");
  let line = text.split("\n").length - 1;
  for (let i = 1; i <= sections; i++) {
    const bad = i % every === 0;
    const block = [
      `## GA-${i} Example ${i}`,
      "",
      `Section ${i} explains one verb. The example below shows how the prefix attaches to the root.`,
      "",
      "::: {.interlinear}",
      "word: [membaca buku]{.v}",
      "morphemes: [mem-baca buku]{.v}",
      bad ? "gloss: AV-read" : "gloss: AV-read book",
      ":::",
      "",
      "Notes for the reader: compare this with the examples in the sections before it.",
      "",
      "- the prefix is mem- before b",
      "- the root is baca",
      "- the object follows the verb",
      "",
    ];
    if (bad) planted.push(line + 5);
    out.push(...block);
    line += block.length;
  }
  text += out.join("\n");
  return { text, lines: text.split("\n").length, planted };
}

/**
 * Prose sections of vernacular words marked `.v`, with the word `tada` (which the witness grammar rejects) in every
 * `every`th one and `taga` (which it accepts) in all.
 */
export function guideWithMisspelledWords(sections: number, every: number): GeneratedGuide {
  const out: string[] = [];
  const planted: number[] = [];
  // The witness grammar is `en`, so the prose is written as French: only the marked words are vernacular.
  let text = FRONT("fr", "en");
  let line = text.split("\n").length - 1;
  for (let i = 1; i <= sections; i++) {
    const bad = i % every === 0;
    const block = [
      `## GA-${i} Words ${i}`,
      "",
      `Section ${i} lists forms. The form [taga]{.v} is a word, and so is [ga]{.v}.`,
      bad
        ? "A person wrote [tada]{.v} here, and the grammar does not accept it."
        : "Nothing else is written in this section.",
      "",
      "Every section ends with the same reminder: read the examples twice before writing a rule.",
      "",
      "- first point of the section",
      "- second point of the section",
      "- third point of the section",
      "- fourth point of the section",
      "- fifth point of the section",
      "",
      "Closing paragraph of the section, written in the analysis language, so no word of it is checked.",
      "",
      "",
    ];
    if (bad) planted.push(line + 3);
    out.push(...block);
    line += block.length;
  }
  text += out.join("\n");
  return { text, lines: text.split("\n").length, planted };
}
