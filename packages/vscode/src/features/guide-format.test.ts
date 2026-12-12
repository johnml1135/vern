import { type Block, type Run, readGuide } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { formatGuide, GUIDE_PARSE } from "./guide-format.ts";
import { planFromTemplate } from "./guide-working-copy.ts";

// Tamil written as FieldWorks text in the sample is NFC: U+0BCA (o), U+0BCB (oo) and U+0BCC (au) are one code
// point each. NFD splits each into two (U+0BC6/U+0BC7/U+0BC6 plus a vowel sign).
const NFC = ["\u0BAA\u0BCA\u0BA9\u0BCD", "\u0B95\u0BCB\u0BB2\u0BCD", "\u0B95\u0BCC\u0BA9\u0BCD"];
const project = { analysis: "en", vernacular: "ta", writingSystems: {} };

describe("Format Document keeps the form the text was written in", () => {
  test("a Tamil working copy in NFC is returned unchanged and still NFC", () => {
    const base = planFromTemplate({
      kind: "section",
      title: "Nouns",
      project,
      folder: "/wc",
      projectPath: undefined,
    })?.text;
    if (base === undefined) throw new Error("no plan");
    const text = `${base}\n${NFC.join(" ")}\n`;
    expect(NFC.every((w) => w === w.normalize("NFC"))).toBe(true);
    const out = formatGuide(text);
    expect(out).toBeDefined();
    for (const w of NFC) expect(out).toContain(w);
    expect(out).toBe(out?.normalize("NFC"));
  });

  test("text written in NFD stays NFD", () => {
    const base = planFromTemplate({
      kind: "section",
      title: "Nouns",
      project,
      folder: "/wc",
      projectPath: undefined,
    })?.text;
    const nfd = NFC.map((w) => w.normalize("NFD"));
    const out = formatGuide(`${base}\n${nfd.join(" ")}\n`);
    for (const w of nfd) expect(out).toContain(w);
  });

  test("a Tamil section title in NFC survives a new working copy and a format", () => {
    const title = `${NFC[0]} ${NFC[1]}`;
    const plan = planFromTemplate({
      kind: "section",
      title,
      project,
      folder: "/wc",
      projectPath: undefined,
    });
    expect(plan?.text).toContain(title);
    expect(formatGuide(plan?.text ?? "")).toContain(title);
  });

  test("a document with an error is not formatted", () => {
    expect(formatGuide("::: nonsense-open\n")).toBeUndefined();
  });
});

describe("readGuide with the host's options keeps the form the text was written in (#247, #244)", () => {
  const nfd = NFC.map((w) => w.normalize("NFD"));
  const words = (blocks: Block[]) =>
    blocks.flatMap((b): Run[] => (b.kind === "paragraph" ? b.runs : [])).map((r) => r.text);
  const section = (body: string) =>
    [
      "---",
      "fwmd: 1",
      'record: "/lists/GDR/GDR-1"',
      "guid: 00000000-0000-0000-0000-000000000001",
      'parent: ""',
      "position: 1",
      "---",
      "",
      "::: {field=title}",
      "One",
      ":::",
      "",
      "::: {field=discussion}",
      body,
      ":::",
      "",
    ].join("\n");

  test("a working copy in NFD is read as NFD, an NFC one as NFC", () => {
    expect(words(readGuide(`${nfd.join(" ")}\n`, GUIDE_PARSE).document.blocks)).toEqual([
      nfd.join(" "),
    ]);
    expect(words(readGuide(`${NFC.join(" ")}\n`, GUIDE_PARSE).document.blocks)).toEqual([
      NFC.join(" "),
    ]);
  });

  test("an export in NFD is read as NFD, an NFC one as NFC", () => {
    const read = (w: string[]) => readGuide(section(w.join(" ")), GUIDE_PARSE);
    expect(read(nfd).isExport).toBe(true);
    expect(words(read(nfd).document.blocks)).toContain(nfd.join(" "));
    expect(words(read(NFC).document.blocks)).toContain(NFC.join(" "));
  });
});
