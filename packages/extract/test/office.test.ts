import { describe, expect, it } from "vitest";
import {
  applyLanguageRuns,
  formatFor,
  isOfficeFile,
  isSearchable,
  type LanguageRun,
  OFFICE_LIMITS,
  OfficeRefused,
  officeTextExtractor,
  PROSE_DOCUMENT_SELECTOR,
  readSource,
  readSourceText,
} from "../src/index.ts";
import {
  makeDocx,
  makeMixedDocx,
  makeMixedOdt,
  makeOdt,
  zipDeflatedLying,
  zipStored,
} from "./office-fixtures.ts";

const texts = (xs: { text: string }[]) => xs.map((s) => s.text);

describe("Word and OpenDocument drafts (#231)", () => {
  it("are searchable files with a reader, and not prose the editor checks as you type", () => {
    for (const f of ["draft.docx", "Draft.ODT", "a/b/ch1.docx"]) {
      expect(isSearchable(f)).toBe(true);
      expect(isOfficeFile(f)).toBe(true);
      expect(formatFor(f)).toEqual({ extractor: officeTextExtractor });
    }
    expect(isOfficeFile("notes.txt")).toBe(false);
    const patterns = PROSE_DOCUMENT_SELECTOR.map((s) => s.pattern ?? s.language);
    expect(patterns.join(" ")).not.toMatch(/docx|odt/);
  });

  it("reads a .docx: one line per paragraph, empty paragraphs counted, a word kept across runs", async () => {
    const bytes = makeDocx(["சென்றான் வந்தான்", "", { runs: ["split", "word ", "here"] }]);
    const text = await readSourceText("draft.docx", bytes);
    expect(text).toBe("சென்றான் வந்தான்\n\nsplitword here");
    const { spans } = officeTextExtractor.extract(text);
    // Line = paragraph number: the empty second paragraph is line 2, so the third is line 3.
    expect(texts(spans)).toEqual(["சென்றான் வந்தான்", "splitword here"]);
    expect(text.slice(...(spans[1]?.raw ?? [0, 0]))).toBe("splitword here");
    expect(text.slice(0, spans[1]?.raw[0]).split("\n").length).toBe(3);
  });

  it("ignores tab stops, deleted text, field codes and the fallback copy of a text box in a .docx", async () => {
    const xml =
      '<w:document xmlns:w="w" xmlns:mc="mc"><w:body><w:p><w:pPr><w:tabs><w:tab/></w:tabs></w:pPr>' +
      "<w:r><w:t>keep</w:t><w:tab/><w:t>this</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del>" +
      "<w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:br/><w:t>next</w:t></w:r></w:p>" +
      "<w:p><mc:AlternateContent><mc:Choice><w:r><w:t>box</w:t></w:r></mc:Choice>" +
      "<mc:Fallback><w:r><w:t>boxcopy</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p></w:body></w:document>";
    const bytes = zipStored([{ name: "word/document.xml", data: xml }]);
    expect(await readSourceText("a.docx", bytes)).toBe("keep\tthis next\nbox");
  });

  it("reads an .odt: headings and paragraphs, spans, spaces and tabs, not notes or deleted text", async () => {
    const bytes = makeOdt(["அவன் சென்றான்.", "வருவான் பார்த்தான்"], "Title");
    expect(await readSourceText("draft.odt", bytes)).toBe("Title\nஅவன் சென்றான்.\nவருவான் பார்த்தான்");
    const xml =
      '<o xmlns:text="t" xmlns:office="o"><text:p>a<text:s text:c="3"/>b<text:tab/>c<text:line-break/>d' +
      "<text:note><text:note-body><text:p>footnote</text:p></text:note-body></text:note></text:p>" +
      "<text:tracked-changes><text:p>deleted</text:p></text:tracked-changes></o>";
    const odt = zipStored([{ name: "content.xml", data: xml }]);
    expect(await readSourceText("a.odt", odt)).toBe("a   b\tc d");
  });

  it("returns the UTF-8 text of any other file", async () => {
    expect(await readSourceText("a.txt", new TextEncoder().encode("héllo\nworld"))).toBe(
      "héllo\nworld",
    );
  });

  it("refuses what it will not read, with a reason", async () => {
    const refused = (path: string, bytes: Uint8Array) =>
      readSourceText(path, bytes).then(
        () => "read",
        (e) => (e instanceof OfficeRefused ? e.message : `other: ${e}`),
      );
    expect(await refused("a.docx", new TextEncoder().encode("not a zip at all"))).toMatch(
      /not a zip of a document/,
    );
    expect(await refused("a.docx", makeOdt(["x"]))).toMatch(/no word\/document\.xml/);
    expect(await refused("a.odt", makeDocx(["x"]))).toMatch(/no content\.xml/);
    const manifest = '<manifest><manifest:encryption-data xmlns:manifest="m"/></manifest>';
    const locked = zipStored([
      { name: "content.xml", data: "<o/>" },
      { name: "META-INF/manifest.xml", data: manifest },
    ]);
    expect(await refused("a.odt", locked)).toMatch(/password protected/);
  });

  it("refuses a zip over the limits: too many parts, a part that unpacks too large", async () => {
    const many = zipStored(
      Array.from({ length: OFFICE_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `p${i}`, data: "" })),
    );
    await expect(readSourceText("a.docx", many)).rejects.toThrow(/over the limit of 10000/);
    // The part is stored, so its real size is its declared size: past the cap it is refused without being read.
    const big = zipStored([
      { name: "word/document.xml", data: new Uint8Array(OFFICE_LIMITS.maxPartBytes + 1) },
    ]);
    await expect(readSourceText("a.docx", big)).rejects.toThrow(/unpacks past 64 MB/);
  });

  it("never reads a part outside the one named, whatever the zip's names say", async () => {
    const sneaky = zipStored([
      { name: "../word/document.xml", data: "<w:p><w:t>x</w:t></w:p>" },
      {
        name: "word/document.xml",
        data: '<w:document xmlns:w="w"><w:p><w:t>ok</w:t></w:p></w:document>',
      },
    ]);
    // yauzl refuses a name with `..`: the file is refused whole, nothing is written either way.
    await expect(readSourceText("a.docx", sneaky)).rejects.toThrow(OfficeRefused);
  });

  it("reads a chapter of 4,000 paragraphs at once and keeps every paragraph's line number", async () => {
    const paragraphs = Array.from({ length: 4000 }, (_, i) =>
      i % 9 === 0 ? "" : `word${i} வருவான்`,
    );
    const text = await readSourceText("chapter.docx", makeDocx(paragraphs));
    expect(text.split("\n")).toEqual(paragraphs);
    const spans = officeTextExtractor.extract(text).spans;
    expect(spans).toHaveLength(paragraphs.filter((p) => p !== "").length);
    const last = spans.at(-1);
    expect(text.slice(0, last?.raw[0]).split("\n").length).toBe(4000);
  });

  it("refuses damaged XML whole instead of returning the paragraphs before the damage (#231)", async () => {
    const truncated = zipStored([
      {
        name: "word/document.xml",
        data: '<w:document xmlns:w="w"><w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two',
      },
    ]);
    await expect(readSourceText("a.docx", truncated)).rejects.toThrow(/damaged/);
    const crossed = zipStored([
      { name: "content.xml", data: '<o xmlns:text="t"><text:p>a</text:p><text:p>b</text:h></o>' },
    ]);
    await expect(readSourceText("a.odt", crossed)).rejects.toThrow(OfficeRefused);
  });

  it("refuses a part whose directory says it is small but which unpacks past the cap", async () => {
    // 65 MB of zeros deflates to about 64 KB; the declared size is 100 bytes.
    const bomb = zipDeflatedLying(
      "word/document.xml",
      new Uint8Array(OFFICE_LIMITS.maxPartBytes + 1024 * 1024),
      100,
    );
    expect(bomb.length).toBeLessThan(1024 * 1024);
    await expect(readSourceText("a.docx", bomb)).rejects.toThrow(/unpacks past 64 MB/);
  });

  it("does not read hidden text: w:vanish runs in a .docx, hidden styles and elements in an .odt", async () => {
    const docx =
      '<w:document xmlns:w="w"><w:p><w:r><w:t>shown </w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r>' +
      '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>kept</w:t></w:r><w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom></w:p></w:document>';
    expect(
      await readSourceText("a.docx", zipStored([{ name: "word/document.xml", data: docx }])),
    ).toBe("shown kept");
    const odt =
      '<o xmlns:text="t" xmlns:style="s"><office:automatic-styles xmlns:office="o"><style:style style:name="H"><style:text-properties text:display="none"/></style:style>' +
      '<style:style style:name="V"><style:text-properties/></style:style></office:automatic-styles>' +
      '<text:p>a <text:span text:style-name="H">hidden</text:span><text:span text:style-name="V">b</text:span>' +
      '<text:hidden-text text:display="none">cond</text:hidden-text></text:p><text:p text:style-name="H">gone</text:p></o>';
    expect(await readSourceText("a.odt", zipStored([{ name: "content.xml", data: odt }]))).toBe(
      "a b\n",
    );
  });

  it("refuses a part nested more deeply than a document is", async () => {
    const deep = `<w:document xmlns:w="w">${"<w:p>".repeat(1200)}${"</w:p>".repeat(1200)}</w:document>`;
    await expect(
      readSourceText("a.docx", zipStored([{ name: "word/document.xml", data: deep }])),
    ).rejects.toThrow(/nested more than 1000/);
  });
});

describe("the language of a run in a draft (#407)", () => {
  const langsOf = (text: string, runs: readonly LanguageRun[] | undefined) =>
    (runs ?? []).map((r) => [text.slice(r.start, r.end), r.lang]);

  it("reads a .docx's w:lang by script, with style inheritance and the defaults", async () => {
    const { text, languageRuns } = await readSource("m.docx", makeMixedDocx());
    expect(langsOf(text, languageRuns)).toEqual([
      ["நான் வந்தேன்", "ta-IN"],
      ["நான் ", "ta-IN"],
      ["went home", "en-US"],
      [" மீண்டும்", "ta-IN"],
      // The paragraph style Quote is based on Base: its w:val, for Latin text.
      ["Habari ya asubuhi", "sw-KE"],
      // A character style beats the paragraph's and the defaults.
      ["the end", "en-GB"],
      // One run, two scripts: each script has its own setting (Tamil: w:bidi, Latin: w:val).
      ["நான் ", "ta-IN"],
      ["home ", "en-US"],
      ["வந்தேன்", "ta-IN"],
    ]);
  });

  it("reads an .odt's fo:language and fo:country through the span, its paragraph style, the parents and the default", async () => {
    const { text, languageRuns } = await readSource("m.odt", makeMixedOdt());
    expect(langsOf(text, languageRuns)).toEqual([
      ["நான் வந்தேன்", "ta-IN"],
      ["நான் ", "ta-IN"],
      ["went home", "en-GB"],
      [" மீண்டும்", "ta-IN"],
      ["Habari ya asubuhi", "sw-KE"],
      ["Hii ni ", "sw-KE"],
      ["the end", "en-GB"],
      [" kweli", "sw-KE"],
    ]);
  });

  it("cuts a span at the runs and tags each piece, and leaves a draft with no languages as it was", async () => {
    const { text, languageRuns } = await readSource("m.docx", makeMixedDocx());
    const { spans } = officeTextExtractor.extract(text);
    const tagged = applyLanguageRuns(spans, languageRuns ?? []);
    const second = tagged.filter(
      (s) => s.raw[0] >= text.indexOf("நான் மீ") - 1 && s.languages?.[0] === "en-US",
    );
    expect(second.map((s) => s.text)).toEqual(["went home", "home "]);
    // A cut piece still maps to the draft's text.
    for (const s of tagged) expect(text.slice(...s.raw)).toBe(s.text);
    const plain = await readSource("p.docx", makeDocx(["a b", "", "c"]));
    // makeDocx marks Latin text ta-IN: a claim against the script, ignored (see the next test).
    expect(plain.languageRuns).toBeUndefined();
    const bare = zipStored([
      {
        name: "word/document.xml",
        data: '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>hi</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const none = await readSource("n.docx", bare);
    expect(none.languageRuns).toBeUndefined();
    const spans2 = officeTextExtractor.extract(none.text).spans;
    expect(applyLanguageRuns(spans2, [])).toEqual(spans2);
  });

  it("does not let a damaged styles part refuse the draft, and ignores no-language tags", async () => {
    const xml =
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:rPr><w:lang w:val="zxx"/></w:rPr><w:t>x y</w:t></w:r></w:p></w:body></w:document>';
    const bytes = zipStored([
      { name: "word/styles.xml", data: "<w:styles><w:style" },
      { name: "word/document.xml", data: xml },
    ]);
    const r = await readSource("d.docx", bytes);
    expect(r.text).toBe("x y");
    expect(r.languageRuns).toBeUndefined();
  });

  it("keeps the offsets right when a line end sits inside a paragraph", async () => {
    const xml =
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t xml:space="preserve">a\r\nb</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:lang w:val="fr-FR"/></w:rPr><w:t>c</w:t></w:r></w:p></w:body></w:document>';
    const r = await readSource("d.docx", zipStored([{ name: "word/document.xml", data: xml }]));
    expect(langsOf(r.text, r.languageRuns)).toEqual([
      ["a b", "en-US"],
      ["c", "fr-FR"],
    ]);
  });

  it("does not follow a language that contradicts the script of the text: Tamil marked en-US is routed by script (#407)", async () => {
    const xml =
      '<w:document xmlns:w="w"><w:body>' +
      '<w:p><w:r><w:rPr><w:lang w:val="en-US" w:bidi="en-US"/></w:rPr><w:t>நான் வந்தேன்</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t>an English line</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:lang w:val="en-US" w:bidi="en-US"/></w:rPr><w:t>மீண்டும் வந்தான்</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    const r = await readSource("d.docx", zipStored([{ name: "word/document.xml", data: xml }]));
    // Only the English text keeps its claim; the two Tamil runs have none, so they are the project's language.
    expect(langsOf(r.text, r.languageRuns)).toEqual([["an English line", "en-US"]]);
    expect(r.languagesIgnored).toEqual([{ script: "Tamil", lang: "en-US", count: 2 }]);
  });
});
