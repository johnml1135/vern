import { blockFormatOf, drive, readBlock, scanBlocks, stringSource } from "@vern/extract";
import { describe, expect, it } from "vitest";
import {
  type CatalogProject,
  extractSource,
  FakeEngine,
  languageSourcesFor,
  routedWordInExtraction,
  routedWordsInExtraction,
  routedWordsOfText,
  type WordRouting,
} from "../src/index.ts";

const SWH = "/cache/swh.fwdata";
const IND = "/cache/ind.fwdata";
const catalog: CatalogProject[] = [
  { project: SWH, vernacular: ["swh"] },
  { project: IND, vernacular: ["id"] },
];
const text =
  '<r><p xml:lang="swh">kitabu</p><p xml:lang="id">buku</p><p xml:lang="fr">livre</p></r>';
const file = { path: "m.xml", text };

async function routing(extra: Partial<WordRouting> = {}) {
  const asked: string[] = [];
  const engines = new Map<string, FakeEngine>();
  const r: WordRouting = {
    catalog,
    defaultProject: SWH,
    sources: () => ({ default: "swh" }),
    async segmenterOf(project) {
      asked.push(project);
      const e = new FakeEngine({ analyses: {}, known: [] });
      await e.loadProject(project);
      engines.set(project, e);
      return { ok: true, value: e };
    },
    ...extra,
  };
  return { r, asked };
}

describe("words routed by their span's language (#95)", () => {
  async function wordAt(
    f: { path: string; text: string; headText?: string },
    offset: number,
    r: WordRouting,
  ) {
    const got = await extractSource(f, {});
    if (!got.ok) return got;
    if (!got.value) return { ok: true as const, value: {} };
    return routedWordInExtraction(
      got.value,
      { path: f.path, headText: f.headText ?? f.text },
      offset,
      { routing: r },
    );
  }

  it("gives the word under the cursor and the project of its span, asking only that project", async () => {
    const { r, asked } = await routing();
    const at = (w: string) => wordAt(file, text.indexOf(w) + 1, r);
    expect(await at("buku")).toEqual({
      ok: true,
      value: {
        word: {
          text: "buku",
          start: text.indexOf("buku"),
          end: text.indexOf("buku") + 4,
          project: IND,
        },
      },
    });
    expect(asked).toEqual([IND]);
    expect(await at("kitabu")).toMatchObject({ value: { word: { project: SWH } } });
  });

  it("carries the project's own tag for the span's language, so a check is made in that language", async () => {
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: ["swh", "swh-Latn"] }],
      sources: () => ({ default: "swh" }),
    });
    const got = await routedWordsOfText(
      {
        path: "m.xml",
        text: '<r><p xml:lang="swh-Latn">kitabu</p><p xml:lang="swh">vitabu</p></r>',
      },
      { routing: r },
    );
    expect(got.ok && got.value.words.map((w) => [w.text, w.lang])).toEqual([
      ["kitabu", "swh-Latn"],
      ["vitabu", "swh"],
    ]);
  });

  it("reads each private-use language's words in its own project, and in no other (#646)", async () => {
    const both: CatalogProject[] = [
      { project: SWH, vernacular: ["qaa-x-abc"] },
      { project: IND, vernacular: ["qaa-x-def"] },
    ];
    const tagged = {
      path: "m.xml",
      text: '<r><p xml:lang="qaa-x-abc">kitabu</p><p xml:lang="qaa-x-def">buku</p></r>',
    };
    const read = async (catalog: CatalogProject[]) => {
      const { r } = await routing({ catalog, sources: () => ({}) });
      const got = await routedWordsOfText(tagged, { routing: r });
      if (!got.ok) throw new Error(got.error.message);
      return [got.value.words.map((w) => [w.text, w.project, w.lang]), got.value.unrouted];
    };
    expect(await read(both)).toEqual([
      [
        ["kitabu", SWH, "qaa-x-abc"],
        ["buku", IND, "qaa-x-def"],
      ],
      0,
    ]);
    expect(await read(both.slice(1))).toEqual([[["buku", IND, "qaa-x-def"]], 1]);
  });

  it("finds no word in a span no project matches, and says so", async () => {
    const { r, asked } = await routing();
    const got = await wordAt(file, text.indexOf("livre") + 1, r);
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
    expect(asked).toEqual([]);
  });

  it("never matches across scripts: sr-Latn text is not the Cyrillic project's", async () => {
    const { r } = await routing({
      catalog: [{ project: "cyr", vernacular: ["sr-Cyrl"] }],
      defaultProject: "cyr",
    });
    const t = '<p xml:lang="sr-Latn">knjiga</p>';
    const got = await wordAt({ path: "s.xml", text: t }, t.indexOf("knjiga") + 1, r);
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
  });

  it("a tie goes to the open project", async () => {
    const { r } = await routing({
      catalog: [
        { project: IND, vernacular: ["id"] },
        { project: SWH, vernacular: ["id"] },
      ],
    });
    const got = await wordAt(file, text.indexOf("buku") + 1, r);
    expect(got).toMatchObject({ value: { word: { project: SWH } } });
  });

  it("selection words carry their projects, in file order, and count the unrouted spans", async () => {
    const { r, asked } = await routing();
    const got = await routedWordsOfText(file, { routing: r });
    expect(got.ok && got.value.words.map((w) => [w.text, w.project])).toEqual([
      ["kitabu", SWH],
      ["buku", IND],
    ]);
    expect(got.ok && got.value.unrouted).toBe(1);
    expect(asked.sort()).toEqual([IND, SWH]);
  });

  it("a project that cannot be reached is the error, not a skipped word", async () => {
    const { r } = await routing({
      segmenterOf: async () => ({ ok: false, error: { code: "no_project", message: "gone" } }),
    });
    const got = await wordAt(file, text.indexOf("buku") + 1, r);
    expect(got).toEqual({ ok: false, error: { code: "no_project", message: "gone" } });
  });

  it("routes from a BlockReading with only front-matter headText (no full file text) and widens for long words", async () => {
    const head = "---\nlang: id\n---\n\n";
    const longWord = "a".repeat(600);
    const body = `first paragraph\n\nsecond ${longWord} end`;
    const md = `${head}${body}`;
    const source = stringSource(md);
    const format = blockFormatOf((await import("@vern/extract")).markdownExtractor);
    const outline = await drive(scanBlocks(source, format));
    if (!outline) throw new Error("expected outline");
    const offset = md.indexOf(longWord) + 10;
    const idx = outline.indexAt(offset);
    const reading = readBlock(source, outline, idx);
    if (!reading) throw new Error("expected reading");
    const seenTexts: string[] = [];
    const { r } = await routing({
      sources: (f) => {
        seenTexts.push(f.text);
        return languageSourcesFor({ projectDefault: "swh" }, f);
      },
    });
    const got = await routedWordInExtraction(
      reading,
      { path: "doc.md", headText: md.slice(0, outline.frontMatterEnd) },
      offset,
      { routing: r },
    );
    expect(got).toEqual({
      ok: true,
      value: {
        word: {
          text: longWord,
          start: md.indexOf(longWord),
          end: md.indexOf(longWord) + longWord.length,
          project: IND,
        },
      },
    });
    expect(seenTexts.every((t) => t === head.slice(0, outline.frontMatterEnd))).toBe(true);
  });
});

describe("a project with no vernacular writing system (no language sources)", () => {
  it("sends every span to the open project", async () => {
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: [] }],
      defaultProject: SWH,
    });
    const { sources: _, ...bare } = r;
    const ext = await extractSource(file, {});
    const got = await routedWordInExtraction(
      ext.ok && ext.value ? ext.value : { spans: [], diagnostics: [] },
      { path: file.path, headText: "" },
      text.indexOf("livre") + 1,
      { routing: bare },
    );
    expect(got).toMatchObject({ ok: true, value: { word: { text: "livre", project: SWH } } });
  });
});

describe("no language sources with several projects", () => {
  it("routes nothing, as routed search does, rather than sending every span to the open project", async () => {
    const { r, asked } = await routing();
    const { sources: _, ...bare } = r;
    const ext = await extractSource(file, {});
    const got = await routedWordInExtraction(
      ext.ok && ext.value ? ext.value : { spans: [], diagnostics: [] },
      { path: file.path, headText: "" },
      text.indexOf("buku") + 1,
      { routing: bare },
    );
    expect(got).toEqual({ ok: true, value: { unrouted: true } });
    expect(asked).toEqual([]);
  });
});

describe("words in a language no grammar covers (dictionary routing, owner 2026-12-09 Q4)", () => {
  const tagOf = (languages: readonly string[]) => {
    for (const l of languages) {
      if (l === "fr" || l.startsWith("en")) return l.split("-")[0];
    }
    return undefined;
  };
  const mixed =
    '<r><p xml:lang="swh">kitabu</p><p xml:lang="fr">livre</p><p xml:lang="en-GB">book</p><p xml:lang="xx">zzz</p></r>';

  it("routes project language to its project, dictionary languages to the carrier, and drops the rest", async () => {
    const { r, asked } = await routing();
    const got = await routedWordsOfText(
      { path: "m.xml", text: mixed },
      { routing: r, dictionaries: { tagOf } },
    );
    expect(got.ok && got.value.words.map((w) => [w.text, w.project, w.lang, w.dictionary])).toEqual(
      [
        ["kitabu", SWH, "swh", undefined],
        ["livre", SWH, "fr", true],
        ["book", SWH, "en", true],
      ],
    );
    expect(got.ok && got.value.unrouted).toBe(1);
    expect(asked.every((p) => p === SWH)).toBe(true);
  });

  it("a project language never goes to a dictionary, even when one exists for the tag", async () => {
    const { r } = await routing({ catalog: [{ project: SWH, vernacular: ["fr"] }] });
    const got = await routedWordsOfText(
      { path: "m.xml", text: '<p xml:lang="fr">livre</p>' },
      { routing: r, dictionaries: { tagOf } },
    );
    expect(got.ok && got.value.words.map((w) => [w.project, w.dictionary])).toEqual([
      [SWH, undefined],
    ]);
  });

  it("does not route dictionary words unless asked (hover, the panel and the Guide)", async () => {
    const { r } = await routing();
    const got = await routedWordsOfText({ path: "m.xml", text: mixed }, { routing: r });
    expect(got.ok && got.value.words.map((w) => w.text)).toEqual(["kitabu"]);
    expect(got.ok && got.value.unrouted).toBe(3);
  });

  it("dormant: reports the tags but asks no segmenter, so no engine starts", async () => {
    const { r, asked } = await routing();
    const got = await routedWordsOfText(
      { path: "m.xml", text: mixed },
      { routing: r, dictionaries: { tagOf, dormant: true } },
    );
    expect(got.ok && got.value.words.map((w) => w.text)).toEqual(["kitabu"]);
    expect(got.ok && got.value.dictionaryTags?.sort()).toEqual(["en", "fr"]);
    expect(asked).toEqual([SWH]);
  });

  it("asks only about declared languages, never about what the text looks like (detected-only languages never prompt)", async () => {
    const asked: (readonly string[])[] = [];
    // The text is English, but nothing declares it: the project default (a language no catalog project has) is all there is.
    const { r } = await routing({ sources: () => ({ default: "xx" }) });
    const got = await routedWordsOfText(
      { path: "m.xml", text: "<r><p>the book is on the table</p></r>" },
      {
        routing: r,
        dictionaries: {
          tagOf: (l) => {
            asked.push(l);
            return undefined;
          },
        },
      },
    );
    expect(asked).toEqual([["xx"]]);
    expect(got.ok && got.value.words).toEqual([]);
    expect(got.ok && got.value.dictionaryTags).toEqual([]);
  });
});

describe("the span's declared languages in order (O24)", () => {
  it("carries them with the project's tag standing for its language, only when there are several", async () => {
    const { r } = await routing({ sources: () => ({ file: ["swh", "en", "fr"], default: "swh" }) });
    const got = await routedWordsOfText({ path: "a.txt", text: "kitabu" }, { routing: r });
    expect(got.ok && got.value.words.map((w) => w.languages)).toEqual([["swh", "en", "fr"]]);
  });

  it("leaves them out for a span with one language", async () => {
    const { r } = await routing();
    const got = await routedWordsOfText({ path: "a.txt", text: "kitabu" }, { routing: r });
    expect(got.ok && got.value.words[0]).not.toHaveProperty("languages");
  });
});

describe("FWMD language routing: unmarked text has no language (#316)", () => {
  const TA = "/cache/ta.fwdata";
  const settings = { projectDefault: "ta" };
  const read = async (
    raw: string,
    extra: {
      config?: { languages: string[]; languageMap: Record<string, string[]> };
    } = {},
  ) => {
    const { r } = await routing({
      catalog: [{ project: TA, vernacular: ["ta"] }],
      defaultProject: TA,
      sources: (f) => languageSourcesFor({ ...settings, ...extra }, f),
    });
    const got = await routedWordsOfText({ path: "docs/x.fw.md", text: raw }, { routing: r });
    return got.ok
      ? { words: got.value.words.map((w) => w.text), unrouted: got.value.unrouted }
      : got;
  };
  const FM = (extra: string) => `---\nfwmd: 1\n${extra}---\n\n`;
  const NOTE = "A note: [மரம்]{lang=ta} and [செல்]{lang=ta} are words.\n";

  it("with a language map saying swh, unmarked text goes to swh (unrouted) and the lang=ta spans still route", async () => {
    const config = { languages: [], languageMap: { docs: ["swh"] } };
    expect(await read(`${FM('analysis: "en"\n')}${NOTE}`, { config })).toEqual({
      words: ["மரம்", "செல்"],
      unrouted: 3,
    });
  });

  it("with no folder or config language, unmarked text is not checked and not guessed as the project's", async () => {
    expect(await read(`${FM('analysis: "en"\n')}${NOTE}`)).toEqual({
      words: ["மரம்", "செல்"],
      unrouted: 3,
    });
  });

  it("counts the words of unmarked text apart from text in a language with no grammar", async () => {
    const { r } = await routing({
      catalog: [{ project: TA, vernacular: ["ta"] }],
      defaultProject: TA,
      sources: (f) => languageSourcesFor(settings, f),
    });
    const raw = `${FM('analysis: "en"\n')}${NOTE}[كلمة]{lang=ar}\n`;
    const got = await routedWordsOfText({ path: "docs/x.fw.md", text: raw }, { routing: r });
    expect(got.ok && got.value.unroutedNoLanguageWords).toBe(5);
    expect(got.ok && got.value.unroutedLanguages).toEqual(["ar"]);
  });

  it(".v takes the front matter's vernacular, not the folder's or the project's", async () => {
    const config = { languages: [], languageMap: { docs: ["swh"] } };
    const raw = `${FM('vernacular: "ta"\n')}A note: [மரம்]{.v} and [செல்]{.v} are words.\n`;
    expect(await read(raw, { config })).toEqual({ words: ["மரம்", "செல்"], unrouted: 3 });
  });

  // No language changes between the words, so they are one span.
  it(".v with no vernacular in the front matter is not given the project's", async () => {
    const config = { languages: [], languageMap: { docs: ["swh"] } };
    expect(await read(`${FM("")}A [மரம்]{.v} b\n`, { config })).toEqual({
      words: [],
      unrouted: 1,
    });
  });
});

describe("routedWordsInExtraction (block-level reading with headText only)", () => {
  const tagOf = (languages: readonly string[]) => {
    for (const l of languages) {
      if (l === "fr" || l.startsWith("en")) return l.split("-")[0];
    }
    return undefined;
  };

  it("routes a single fwmd BlockReading using headText only, with DictionaryRouting and unrouted counts matching routedWordsOfText", async () => {
    const head = '---\nfwmd: 1\nvernacular: "swh"\n---\n\n';
    const body = "Unmarked [kitabu]{.v} [livre]{lang=fr} [unknown]{lang=xx} [ndugu]{lang=swh}\n";
    const md = `${head}${body}`;
    const source = stringSource(md);
    const format = blockFormatOf((await import("@vern/extract")).fwmdExtractor);
    const outline = await drive(scanBlocks(source, format));
    if (!outline) throw new Error("expected outline");
    const idx = outline.indexAt(head.length + 1);
    const reading = readBlock(source, outline, idx);
    if (!reading) throw new Error("expected reading");

    const seenTexts: string[] = [];
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: ["swh"] }],
      defaultProject: SWH,
      sources: (f) => {
        seenTexts.push(f.text);
        return languageSourcesFor({ projectDefault: "swh" }, f);
      },
    });
    const headText = md.slice(0, outline.frontMatterEnd);
    const blockGot = await routedWordsInExtraction(
      reading,
      { path: "docs/x.fw.md", headText },
      { routing: r, dictionaries: { tagOf } },
    );
    expect(seenTexts.every((t) => t === headText)).toBe(true);
    const block = outline.blocks[idx];
    if (!block) throw new Error("expected block");
    const wholeGot = await routedWordsOfText(
      { path: "docs/x.fw.md", text: md },
      {
        routing: r,
        dictionaries: { tagOf },
        range: [block.start, block.end],
      },
    );
    expect(blockGot).toEqual(wholeGot);
    expect(
      blockGot.ok && blockGot.value.words.map((w) => [w.text, w.project, w.lang, w.dictionary]),
    ).toEqual([
      ["kitabu", SWH, "swh", undefined],
      ["livre", SWH, "fr", true],
      ["ndugu", SWH, "swh", undefined],
    ]);
    expect(blockGot.ok && blockGot.value.unrouted).toBe(2);
    expect(blockGot.ok && blockGot.value.unroutedLanguages).toEqual(["xx"]);
    expect(blockGot.ok && blockGot.value.unroutedNoLanguageWords).toBe(1);
    expect(blockGot.ok && blockGot.value.dictionaryTags).toEqual(["fr"]);
  });

  it("carries multi-language spans in order from markdown front matter using headText only", async () => {
    const head = "---\nlanguages: [swh, en]\n---\n\n";
    const body = "first block\n\nkitabu ndugu\n";
    const md = `${head}${body}`;
    const source = stringSource(md);
    const format = blockFormatOf((await import("@vern/extract")).markdownExtractor);
    const outline = await drive(scanBlocks(source, format));
    if (!outline) throw new Error("expected outline");
    const idx = outline.indexAt(md.indexOf("kitabu"));
    const reading = readBlock(source, outline, idx);
    if (!reading) throw new Error("expected reading");

    const seenTexts: string[] = [];
    const { r } = await routing({
      catalog: [{ project: SWH, vernacular: ["swh"] }],
      defaultProject: SWH,
      sources: (f) => {
        seenTexts.push(f.text);
        return languageSourcesFor({ projectDefault: "swh" }, f);
      },
    });
    const headText = md.slice(0, outline.frontMatterEnd);
    const got = await routedWordsInExtraction(
      reading,
      { path: "doc.md", headText },
      { routing: r },
    );
    expect(got.ok && got.value.words.map((w) => [w.text, w.project, w.lang, w.languages])).toEqual([
      ["kitabu", SWH, "swh", ["swh", "en"]],
      ["ndugu", SWH, "swh", ["swh", "en"]],
    ]);
    expect(seenTexts.every((t) => t === headText)).toBe(true);
  });

  it("handles an empty extraction without asking any segmenter", async () => {
    const { r, asked } = await routing();
    const got = await routedWordsInExtraction(
      { spans: [], diagnostics: [] },
      { path: "a.md", headText: "" },
      { routing: r, dictionaries: { tagOf } },
    );
    expect(got).toEqual({
      ok: true,
      value: {
        words: [],
        unrouted: 0,
        unroutedLanguages: [],
        unroutedNoLanguageWords: 0,
        dictionaryTags: [],
      },
    });
    expect(asked).toEqual([]);
  });
});

describe("unroutedNoLanguageWords range clipping and blind mode (#680)", () => {
  const TA = "/cache/ta.fwdata";
  const taRouting = async (extra: Partial<WordRouting> = {}) => {
    const { r } = await routing({
      catalog: [{ project: TA, vernacular: ["ta"] }],
      defaultProject: TA,
      sources: (f) => languageSourcesFor({ projectDefault: "ta" }, f),
      ...extra,
    });
    return r;
  };
  const head = '---\nfwmd: 1\nvernacular: "ta"\n---\n\n';
  const spanRange = (raw: string, needle: string): readonly [number, number] => {
    const from = raw.indexOf(needle);
    if (from < 0) throw new Error(`missing needle: ${needle}`);
    return [from, from + needle.length];
  };

  it("excludes touching untagged spans for non-empty ranges", async () => {
    const r = await taRouting();
    for (const body of ["Hello[மரம்]{.v}\n", "[மரம்]{.v}Hello\n"]) {
      const raw = `${head}${body}`;
      const got = await routedWordsOfText(
        { path: "docs/x.fw.md", text: raw },
        { routing: r, range: spanRange(raw, "[மரம்]{.v}") },
      );
      expect(got.ok && got.value.words.map((w) => w.text)).toEqual(["மரம்"]);
      expect(got.ok && got.value.unrouted).toBe(0);
      expect(got.ok && got.value.unroutedNoLanguageWords).toBe(0);
    }
  });

  it("clips untagged span text to the selected range and counts whitespace-only as 0", async () => {
    const r = await taRouting();
    const ten = "one two three four five six seven eight nine ten";
    const raw = `${head}${ten}\n`;
    const part = await routedWordsOfText(
      { path: "docs/x.fw.md", text: raw },
      { routing: r, range: spanRange(raw, "two three") },
    );
    expect(part.ok && part.value.unroutedNoLanguageWords).toBe(2);

    const spaceOnly = await routedWordsOfText(
      { path: "docs/x.fw.md", text: raw },
      { routing: r, range: [raw.indexOf("two") - 1, raw.indexOf("two")] },
    );
    expect(spaceOnly.ok && spaceOnly.value.unroutedNoLanguageWords).toBe(0);

    const gapRaw = `${head}Hello [மரம்]{.v}\n`;
    const gap = await routedWordsOfText(
      { path: "docs/x.fw.md", text: gapRaw },
      { routing: r, range: [gapRaw.indexOf("Hello") + 5, gapRaw.indexOf("[மரம்]{.v}")] },
    );
    expect(gap.ok && gap.value.words).toEqual([]);
    expect(gap.ok && gap.value.unroutedNoLanguageWords).toBe(0);
  });

  it("does not count words as no-language in blind mode (no sources with multiple projects)", async () => {
    const { r } = await routing({
      catalog,
      defaultProject: SWH,
      sources: undefined,
    });
    const plain = await routedWordsOfText(
      { path: "note.md", text: "hello world" },
      { routing: r, range: [0, 5] },
    );
    expect(plain.ok && plain.value.unrouted).toBeGreaterThan(0);
    expect(plain.ok && plain.value.unroutedNoLanguageWords).toBe(0);

    const tagged = await routedWordsOfText(
      { path: "docs/x.fw.md", text: `${head}[bonjour]{lang=fr}\n` },
      { routing: r },
    );
    expect(tagged.ok && tagged.value.unrouted).toBeGreaterThan(0);
    expect(tagged.ok && tagged.value.unroutedNoLanguageWords).toBe(0);
  });

  it("keeps closed point probes in routedWordInExtraction unchanged", async () => {
    const r = await taRouting();
    const raw = `${head}Hello[மரம்]{.v}\n`;
    const extraction = await extractSource({ path: "docs/x.fw.md", text: raw }, {});
    expect(extraction.ok && extraction.value).toBeTruthy();
    if (!extraction.ok || !extraction.value) return;
    // Closed point probe right at Hello's end offset still hits the untagged span.
    const atHelloEnd = raw.indexOf("[மரம்]{.v}");
    const edge = await routedWordInExtraction(
      extraction.value,
      { path: "docs/x.fw.md", headText: head },
      atHelloEnd,
      { routing: r },
    );
    expect(edge.ok && edge.value.unrouted).toBe(true);

    // Inside the tagged word still finds மரம்.
    const inside = await routedWordInExtraction(
      extraction.value,
      { path: "docs/x.fw.md", headText: head },
      raw.indexOf("மரம்"),
      { routing: r },
    );
    expect(inside.ok && inside.value.word?.text).toBe("மரம்");
  });
});
