import { describe, expect, it } from "vitest";
import {
  formatFor,
  isOfficeFile,
  isSearchable,
  OFFICE_LIMITS,
  OfficeRefused,
  officeTextExtractor,
  PROSE_DOCUMENT_SELECTOR,
  readSourceText,
} from "../src/index.ts";
import { makeDocx, makeOdt, zipStored } from "./office-fixtures.ts";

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
    await expect(readSourceText("a.docx", many)).rejects.toThrow(/more than Vern reads/);
    // The part is stored, so its real size is its declared size: past the cap it is refused without being read.
    const big = zipStored([
      { name: "word/document.xml", data: new Uint8Array(OFFICE_LIMITS.maxPartBytes + 1) },
    ]);
    await expect(readSourceText("a.docx", big)).rejects.toThrow(/larger than Vern reads/);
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
    const t0 = performance.now();
    const text = await readSourceText("chapter.docx", makeDocx(paragraphs));
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(text.split("\n")).toEqual(paragraphs);
    const spans = officeTextExtractor.extract(text).spans;
    expect(spans).toHaveLength(paragraphs.filter((p) => p !== "").length);
    const last = spans.at(-1);
    expect(text.slice(0, last?.raw[0]).split("\n").length).toBe(4000);
  });
});
