// The real-sized fixture of the integration suite (#218): the public tam sample grammar (pinned in
// vern-sample.pin.json, sha256 checked, cached) and a generated workspace of thousands of files, tens of thousands of
// words and one 56,000-line word list, with a few planted forms whose answers the suite knows.
//   node scripts/integration-fixture.mjs <out dir> [cache dir]     (prints the manifest path)
// Never a private project: the grammar is the public sample and every word is read from it or planted below.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  makeDocx,
  makeLangDocx,
  makeLangOdt,
  makeOdt,
} from "../packages/extract/test/office-fixtures.ts";

/** Words that parse with the pinned tam sample grammar (checked with `pangloss parse --gloss`). Root செல் "go". */
export const ROOT_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "சென்றாள்", "செல்வாள்"];
/** The same grammar's words ending in the suffix ான் (3SG.M.RAT); the first three also use the root செல். */
export const SUFFIX_FORMS = ["சென்றான்", "செல்வான்", "செல்கிறான்", "வருவான்", "பார்த்தான்", "நடந்தான்", "ஆடினான்"];
/** Not a word of the grammar (checked: no parse). The spell check must flag it wherever it stands. */
/** A misspelling with suggestions: செல்வா (செல்வான் with its last letter cut). */
export const SUGGEST_WORD = "செல்வா";
export const MISSPELLING = "தட்டச";
/** Three words the grammar does not know, planted in several corpus files for the folder's Unknown list (#280). */
export const UNKNOWN_FORMS = [MISSPELLING, `${MISSPELLING}ை`, `${MISSPELLING}ில்`];
/** The entries the Search asks for: the root செல் and the suffix ான் in tam.fwdata. */
export const ENTRY_ROOT_SEL = "01a13b0d-e5dc-9486-ae4f-d0b444394d3e";
export const ENTRY_SUFFIX_AN = "01a139db-85da-0b67-2989-eb114a86310e";

/** A short passage in the sample's own words; its second line holds `MISSPELLING`. */
export const STORY = {
  file: "stories/story.txt",
  lines: ["அவன் சென்றான்.", "அவள் தட்டச செல்வாள்.", "வருவான் பார்த்தான் நடந்தான்."],
};

export const STORY_MD = { file: "stories/story.md" };
export const STORY_USFM = { file: "stories/story.usfm" };

/** The Word and OpenDocument drafts of the fixture (#231). */
export const OFFICE = {
  docx: "stories/draft.docx",
  odt: "stories/draft.odt",
  long: "stories/long-draft.docx",
  longParagraphs: 4000,
};

export const SIZES = {
  files: 3000,
  filesPerFolder: 20,
  wordListLines: 56_000,
  distinctInList: 9000,
};

/** mulberry32: a small seeded generator, so the same seed gives the same workspace on every machine. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FOREIGN = [
  "the",
  "and",
  "Bible",
  "chapter",
  "2026-12-12",
  "http://example.org/a",
  "user@example.org",
  "42",
  "3.14",
  "naan",
  "Paratext",
  "FieldWorks",
  "Mark",
  "1,000",
  "OK",
];
const SUFFIXES = ["ை", "ில்", "ின்"];

/** True when `w` starts with a Tamil vowel sign or virama, which cannot start a word. */
export const startsWithSign = (w) => /^[\u0BBE-\u0BCD\u0BD7]/.test(w);

/** The Tamil-only lexeme forms of the sample project (read only), the vocabulary of the generated text. */
export function lemmasOf(fwdataText) {
  const found = new Set();
  for (const m of fwdataText.matchAll(/<AUni ws="ta">([^<\s-]+)<\/AUni>/g)) {
    const w = m[1];
    // A suffix stored without its hyphen (ான், ிரு) starts with a dependent sign: not a word, and a picture draws it
    // as a dotted circle on a letter that is not there (#362). Only whole words are text.
    if (/^[\u0B80-\u0BFF]+$/.test(w) && !startsWithSign(w) && w !== MISSPELLING) found.add(w);
  }
  return [...found].sort();
}

/**
 * Writes the workspace under `dir` and returns its manifest: `files` text files in folders of `filesPerFolder`, a
 * `wordlist/words-56k.txt` of `wordListLines` lines with `MISSPELLING` on the last one, and the planted forms with
 * their places. Lines hold Tamil words with about one token in twelve not Tamil (English, numbers, dates, links).
 */
export function generateWorkspace(dir, lemmas, seed = 218, sizes = SIZES) {
  if (lemmas.length < 100) throw new Error(`only ${lemmas.length} lemmas: not the tam sample?`);
  const rand = rng(seed);
  const pick = (n) => Math.floor(rand() * n);
  // Zipf-like: low indexes are common, so the corpus has a head of repeated words and a long tail.
  const common = () => lemmas[Math.floor(lemmas.length * rand() ** 2.5)];
  const rm = (p) => rmSync(p, { recursive: true, force: true });
  rm(dir);
  mkdirSync(dir, { recursive: true });

  const planted = [];
  const plantAt = new Map();
  let plantedAfter = 40; // first planted file index; spread through the corpus after that
  const gap = Math.floor((sizes.files - plantedAfter) / (ROOT_FORMS.length + SUFFIX_FORMS.length));
  for (const w of [...ROOT_FORMS, ...SUFFIX_FORMS]) {
    const index = plantedAfter;
    plantedAfter += gap;
    plantAt.set(index, [...(plantAt.get(index) ?? []), w]);
  }

  // Unknown words: word k stands in 6 + 3k files, (i % 3) + 1 times each, appended to line 0 (no random draw is used).
  const unknownAt = new Map();
  const unknown = UNKNOWN_FORMS.map((word, k) => {
    const where = new Map();
    for (let j = 0; j < 6 + 3 * k; j++) {
      const index = (100 + k * 7 + j * 131) % sizes.files;
      where.set(index, (index % 3) + 1);
    }
    for (const [index, count] of where)
      unknownAt.set(index, [...(unknownAt.get(index) ?? []), { word, count }]);
    return { word, where: [...where].map(([index, count]) => ({ index, count })) };
  });

  const fileOf = (i) =>
    `corpus/${String(Math.floor(i / sizes.filesPerFolder)).padStart(3, "0")}/text-${String(i).padStart(4, "0")}.${i % 50 === 0 ? "md" : "txt"}`;
  const files = [];
  let tokens = 0;
  for (let i = 0; i < sizes.files; i++) {
    const rel = fileOf(i);
    const folder = rel.slice(0, rel.lastIndexOf("/"));
    const lines = [];
    const nLines = 3 + pick(4);
    for (let l = 0; l < nLines; l++) {
      const words = [];
      for (let k = 0, n = 2 + pick(4); k < n; k++) {
        words.push(pick(12) === 0 ? FOREIGN[pick(FOREIGN.length)] : common());
      }
      lines.push(words);
      tokens += words.length;
    }
    for (const w of plantAt.get(i) ?? []) {
      // The planted word goes first on line 1 (index 1), so its place is exact and independent of the random words.
      const line = 1;
      lines[line].unshift(w);
      tokens++;
      planted.push({ word: w, file: rel, line, column: 0 });
    }
    for (const u of unknownAt.get(i) ?? [])
      for (let c = 0; c < u.count; c++) {
        lines[0].push(u.word);
        tokens++;
      }
    const text = `${lines.map((w) => w.join(" ")).join("\n")}\n`;
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, rel), text);
    files.push(rel);
  }

  // The word list: one word per line. The grammar's own forms are the common ones, so the list has more distinct
  // words than any per-document word cap ever set and a known misspelling on its very last line.
  const vocabulary = [];
  for (const l of lemmas) {
    vocabulary.push(l);
    for (const s of SUFFIXES) vocabulary.push(l + s);
  }
  const distinct = vocabulary.slice(0, sizes.distinctInList);
  const list = [];
  for (let i = 0; i < sizes.wordListLines - 1; i++) {
    list.push(i < distinct.length ? distinct[i] : distinct[pick(distinct.length)]);
  }
  // A shuffle that keeps the generated order stable for a seed.
  for (let i = list.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  list.push(MISSPELLING);
  mkdirSync(join(dir, "wordlist"), { recursive: true });
  writeFileSync(join(dir, "wordlist/words-56k.txt"), `${list.join("\n")}\n`);

  // English prose, JSON and code: files Words and Search read and spell check leaves alone (#224).
  // They sit beside the workspace folder, not in it: the Words view's direct-read check reads the folder as text only.
  mkdirSync(join(dir, "..", "notext"), { recursive: true });
  writeFileSync(
    join(dir, "../notext/readme.ts"),
    "// The quick brown fox jumps over the lazy dog.\nexport const greeting = 'hello world';\n",
  );
  writeFileSync(
    join(dir, "../notext/data.json"),
    '{"title": "A short english title", "note": "nothing to see here"}\n',
  );

  // A short passage for the walkthrough pictures: grammar words (checked) and one misspelling, on line 2.
  mkdirSync(join(dir, "stories"), { recursive: true });
  writeFileSync(join(dir, STORY.file), `${STORY.lines.join("\n")}\n`);
  // The same passage as a Markdown file (with an escape, a link and a code span around it) and as USFM, for the
  // kinds of file spell check reads besides plain text (#224).
  writeFileSync(
    join(dir, STORY_MD.file),
    `# வருவான்\n\n${STORY.lines.join("  \n")}\n\n[நடந்தான்](notes.md) \`code words\` அவன் \\* சென்றான்.\n`,
  );
  writeFileSync(
    join(dir, STORY_USFM.file),
    `\\id GEN story\n\\c 1\n\\p\n${STORY.lines.map((l, i) => `\\v ${i + 1} ${l}`).join("\n")}\n`,
  );
  // The same kind of passage as a Word and an OpenDocument draft (#231), generated here (no binary is committed). A
  // "line" of these is the paragraph's number: the docx has an empty paragraph, so its planted root form is on line 3
  // (index 2), column 0; the odt has a heading first. Each holds a root form of செல் the Search must find, and the
  // docx the misspelling the Words view must list.
  const docxLines = [STORY.lines[0], "", `${ROOT_FORMS[1]} அவன்`, STORY.lines[1]];
  writeFileSync(join(dir, OFFICE.docx), makeDocx(docxLines));
  const odtLines = ["வருவான் பார்த்தான்", `ஆடினான் ${ROOT_FORMS[4]}`];
  writeFileSync(join(dir, OFFICE.odt), makeOdt(odtLines, "கதை"));
  // A long draft, as a book chapter is: thousands of paragraphs of the sample's own words (no random draw, so the
  // seeded text above does not move).
  const longLines = Array.from({ length: OFFICE.longParagraphs }, (_, i) =>
    [0, 1, 2, 3, 4, 5].map((k) => lemmas[(i * 7 + k * 13) % lemmas.length]).join(" "),
  );
  writeFileSync(join(dir, OFFICE.long), makeDocx(longLines));
  // Drafts beside the workspace folder (they must not change the Words counts of the folder), for the draft view (#405,
  // #407, #408): a Tamil draft with English in it, as a docx and an odt; the long draft again with the misspelling on
  // its last paragraph; and the mixed docx with one paragraph more, to be swapped in while its view is open.
  const drafts = join(dir, "..", "drafts");
  mkdirSync(drafts, { recursive: true });
  const ta = (text) => ({ text, lang: "ta-IN" });
  const en = (text) => ({ text, lang: "en-US" });
  const mixedRuns = [
    [ta(STORY.lines[0])],
    [ta(STORY.lines[1])],
    [en("This whole paragraph is written in English and is not marked.")],
    [ta(`${STORY.lines[2]} `), en("(see the glossary for these words)")],
  ];
  const mixedText = mixedRuns.map((p) => p.map((r) => r.text).join(""));
  writeFileSync(join(drafts, "mixed.docx"), makeLangDocx(mixedRuns));
  writeFileSync(join(drafts, "mixed.odt"), makeLangOdt(mixedRuns));
  // A misspelling PanGloss offers suggestions for (a known stem with its last letter cut), for the Copy suggestion
  // picture; and Tamil that Word marked en-US, its usual default, with an English line that is really English.
  writeFileSync(
    join(drafts, "suggest.docx"),
    makeLangDocx([[ta(`${STORY.lines[0]} ${SUGGEST_WORD} செல்வாள்.`)]]),
  );
  const marked = (text) => ({ text, lang: "en-US" });
  const markedRuns = [
    [marked(STORY.lines[0])],
    [marked(STORY.lines[1])],
    [en("This line really is English and keeps its language.")],
  ];
  writeFileSync(join(drafts, "tamil-marked-en.docx"), makeLangDocx(markedRuns));
  const editedRuns = [...mixedRuns, [ta(`${ROOT_FORMS[0]} ${MISSPELLING}`)]];
  writeFileSync(join(drafts, "mixed-edited.docx"), makeLangDocx(editedRuns));
  const markedLines = [...longLines.slice(0, -1), `${longLines.at(-1)} ${MISSPELLING}`];
  writeFileSync(join(drafts, "long-marked.docx"), makeDocx(markedLines));
  // The word list again as Markdown, 20 lines to a paragraph, the misspelling on the last line: a 56,000-line
  // Markdown file read in parts (#253).
  // Four words to a line, as prose has, so the file is the size where reading it in one piece holds the host for
  // more than a second (about 6 MB, under the search's 10 MB file limit); the misspelling ends the last line.
  const lineOf = (i) => {
    const words = [];
    for (let k = 0; k < 3; k++) words.push(list[(i * 3 + k * 131) % (list.length - 1)]);
    words.push(list[i]);
    return words.join(" ");
  };
  const paragraphs = [];
  for (let i = 0; i < list.length; i += 20) {
    const lines = [];
    for (let j = i; j < Math.min(i + 20, list.length); j++) lines.push(lineOf(j));
    paragraphs.push(lines.join("\n"));
  }
  writeFileSync(join(dir, "wordlist/words-56k.md"), `${paragraphs.join("\n\n")}\n`);

  return {
    seed,
    files: sizes.files + 8,
    story: { ...STORY, misspellingLine: 1, misspellingColumn: STORY.lines[1].indexOf(MISSPELLING) },
    corpusFiles: sizes.files,
    corpusTokens: tokens,
    storyMd: { ...STORY_MD },
    storyUsfm: { ...STORY_USFM },
    wordListMd: { file: "wordlist/words-56k.md" },
    drafts: {
      dir: drafts,
      mixed: {
        docx: join(drafts, "mixed.docx"),
        odt: join(drafts, "mixed.odt"),
        paragraphs: mixedText,
      },
      suggest: { docx: join(drafts, "suggest.docx"), word: SUGGEST_WORD },
      markedEn: {
        docx: join(drafts, "tamil-marked-en.docx"),
        paragraphs: markedRuns.map((p) => p.map((r) => r.text).join("")),
        ignoredRuns: 2,
      },
      edited: {
        docx: join(drafts, "mixed-edited.docx"),
        paragraphs: editedRuns.map((p) => p.map((r) => r.text).join("")),
      },
      longMarked: {
        docx: join(drafts, "long-marked.docx"),
        paragraphs: markedLines.length,
        misspelling: MISSPELLING,
      },
    },
    office: {
      long: { file: OFFICE.long, paragraphs: OFFICE.longParagraphs },
      docx: { file: OFFICE.docx, paragraphs: docxLines, rootWord: ROOT_FORMS[1], rootLine: 2 },
      odt: {
        file: OFFICE.odt,
        paragraphs: ["கதை", ...odtLines],
        rootWord: ROOT_FORMS[4],
        rootLine: 2,
        rootColumn: odtLines[1].indexOf(ROOT_FORMS[4]),
      },
    },
    notTextFiles: ["../notext/readme.ts", "../notext/data.json"],
    wordList: {
      file: "wordlist/words-56k.txt",
      lines: list.length,
      distinct: new Set(list).size,
      misspelling: MISSPELLING,
      misspellingLine: list.length - 1,
    },
    planted,
    unknown: unknown.map((u) => ({
      word: u.word,
      tokens: u.where.reduce((a, w) => a + w.count, 0),
      files: u.where.map((w) => ({ file: fileOf(w.index), count: w.count })),
    })),
  };
}

/**
 * Installs the pinned sample with the shared helper (packages/vscode/test/fixtures/tam-sample.ts: sha256 checked,
 * cached, installed by the extension's own installer), builds the workspace and writes `<out>/manifest.json`.
 */
export async function prepareFixture(out, cacheDir) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { ensureTamSample } = await import(
    resolve(root, "packages/vscode/test/fixtures/tam-sample.ts")
  );
  const sample = await ensureTamSample(join(out, "sample"), { cacheDir });
  const manifest = generateWorkspace(
    join(out, "workspace"),
    lemmasOf(readFileSync(sample.project, "utf8")),
  );
  const workspace = join(out, "workspace");
  // The sample's own Guide as a Guide file in the workspace: the viewer reads `.fw.md`.
  mkdirSync(join(workspace, "guide"), { recursive: true });
  const lang = sample.pin.lang;
  writeFileSync(join(workspace, "guide", `guide-${lang}.fw.md`), readFileSync(sample.guide));
  const full = {
    ...manifest,
    sample: { tag: sample.pin.tag, sha256: sample.pin.sha256, zipFrom: sample.zipFrom },
    project: sample.project,
    workspace,
    guide: `guide/guide-${lang}.fw.md`,
    guideLines: readFileSync(sample.guide, "utf8").split("\n").length,
    entries: { root: ENTRY_ROOT_SEL, suffix: ENTRY_SUFFIX_AN },
  };
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(full, null, 2)}\n`);
  return full;
}

export const defaultCache = () =>
  process.env.VERN_SAMPLE_CACHE ?? join(homedir(), ".cache", "vern-sample");

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, cache] = process.argv.slice(2);
  if (!out) {
    console.error("usage: integration-fixture.mjs <out dir> [cache dir]");
    process.exit(2);
  }
  const m = await prepareFixture(resolve(out), cache ? resolve(cache) : defaultCache());
  console.log(join(resolve(out), "manifest.json"));
  console.error(
    `${m.corpusFiles} files, ${m.corpusTokens} tokens, word list ${m.wordList.lines} lines / ${m.wordList.distinct} distinct, sample ${m.sample.tag} from ${m.sample.zipFrom}`,
  );
}
