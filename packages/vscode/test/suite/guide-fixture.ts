// A made-up Grammar Guide of real size (about 1,600 lines, 14 parts and 16 sections, 12 queries, 2 examples), written
// as a Guide working copy: public by construction, so tests and pictures may use it. The shape follows the Tamil Guide
// of the sample grammar (parts holding sections, each with How it works, Examples, Decisions and Open questions
// headings, and Motif corpus queries beside the queries Vern can run) but none of its text.
export interface BigGuide {
  text: string;
  parts: number;
  sections: number;
  headings: number;
  /** `motif-query` blocks whose run line Vern runs (`motif query words --where morph(...)`). */
  runnableQueries: number;
  /** `motif-query` blocks that are Motif corpus queries, which Vern does not run. */
  corpusQueries: number;
  lines: number;
}

const WORDS = [
  "the",
  "suffix",
  "attaches",
  "to",
  "a",
  "verb",
  "stem",
  "after",
  "tense",
  "marking",
  "and",
  "before",
  "the",
  "clitic",
  "slot",
  "so",
  "that",
  "every",
  "form",
  "in",
  "the",
  "corpus",
  "is",
  "read",
  "by",
  "one",
  "rule",
];

const sentence = (seed: number): string => {
  const n = 9 + (seed % 7);
  const words = Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * 5) % WORDS.length]);
  return `${(words[0] as string).replace(/^./, (c) => c.toUpperCase())} ${words.slice(1).join(" ")}.`;
};

const paragraph = (seed: number): string =>
  Array.from({ length: 3 + (seed % 3) }, (_, i) => sentence(seed * 3 + i)).join(" ");

/** `rootId` is the entry id the runnable queries ask about; `vernacular` is the Guide's vernacular writing system. */
export function bigGuide(rootId: string, vernacular = "en"): BigGuide {
  const out: string[] = [
    "---",
    "fwmd: 1",
    'analysis: "en"',
    `vernacular: "${vernacular}"`,
    "writingSystems:",
    `  ${vernacular}:`,
    `    lang: "${vernacular}"`,
    '    dir: "ltr"',
    "---",
    "",
  ];
  let headings = 0;
  let runnable = 0;
  let corpus = 0;
  let queries = 0;
  let sections = 0;
  const heading = (level: number, text: string) => {
    out.push(`${"#".repeat(level)} ${text}`, "");
    headings++;
  };
  const query = (id: string, title: string) => {
    queries++;
    // Alternate: a query Vern runs, then a Motif corpus query it does not.
    const run =
      queries % 2 === 1
        ? `motif query words --where 'morph(entry:${rootId})'`
        : "motif query corpus forms --corpus corpus/a.json forms --group-by parse.state --sum tokens";
    if (queries % 2 === 1) runnable++;
    else corpus++;
    out.push("```motif-query", `id: ${id}`, `title: ${title}`, `run: ${run}`, "```", "");
  };
  const body = (id: number, withQuery: boolean) => {
    heading(3, "How it works");
    for (let i = 0; i < 3; i++) out.push(paragraph(id * 5 + i), "");
    heading(3, "Examples");
    if (id <= 2)
      out.push(
        "```{.gloss}",
        `\\tx-${vernacular}  taga`,
        `\\mb-${vernacular}  ta-ga`,
        "\\ge-en   PL-root",
        "\\ft-en   roots with a prefix",
        "```",
        "",
      );
    for (let i = 0; i < 4; i++) out.push(paragraph(id * 5 + 10 + i), "");
    if (withQuery && queries < 12) {
      heading(3, "Grouping commands");
      query(`q${queries + 1}`, `Words of section ${id}`);
    }
    heading(3, "Decisions");
    for (let i = 0; i < 4; i++) out.push(`- ${sentence(id * 11 + i)}`);
    out.push("");
    heading(3, "Open questions");
    out.push(`- ${sentence(id * 13)}`, "");
    for (let i = 0; i < 9; i++) out.push(paragraph(id * 5 + 20 + i), "");
  };
  let id = 0;
  // 14 parts; the first 8 hold two sections, the rest one: 14 + 16 = 30 items.
  for (let p = 1; p <= 14; p++) {
    id++;
    heading(
      1,
      `GDR-${id} Part ${p}: ${["Orthography", "Phonology", "Nouns", "Verbs", "Templates", "Sandhi", "Clitics", "Syntax"][(p - 1) % 8]}`,
    );
    body(id, p % 2 === 1);
    const n = p <= 8 ? 2 : 0;
    for (let s = 0; s < n; s++) {
      id++;
      sections++;
      heading(2, `GDR-${id} Section ${id}`);
      body(id, true);
    }
  }
  const text = `${out.join("\n").trimEnd()}\n`;
  return {
    text,
    parts: 14,
    sections,
    headings,
    runnableQueries: runnable,
    corpusQueries: corpus,
    lines: text.split("\n").length - 1,
  };
}
