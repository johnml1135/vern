import { describe, expect, it } from "vitest";
import {
  checkInterlinears,
  guideExportToDocument,
  isGuideExport,
  parse,
  parseGuideExport,
  splitGuideExport,
  unsupportedBlocks,
} from "../src/index.ts";

// A synthetic stand-in for `motif guide show --format fw-md` of a whole Guide: record files, concatenated.
const section = (n: number, discussion: string, title = `Section ${n}`, desc = "") =>
  [
    "---",
    "fwmd: 1",
    `record: "/lists/GDR/GDR-${n}"`,
    `guid: 00000000-0000-0000-0000-00000000000${n}`,
    'parent: ""',
    `position: ${n}`,
    "---",
    "",
    "::: {field=title}",
    title,
    ":::",
    "",
    "::: {field=description}",
    desc,
    ":::",
    "",
    "::: {field=discussion}",
    discussion,
    ":::",
    "",
  ].join("\n");

const query = [
  "### Queries",
  "",
  "```motif-query",
  "id: q1",
  "title: Forms",
  "run: motif query forms",
  "```",
].join("\n");
const example = [
  "### Examples",
  "",
  "::: {.interlinear}",
  "word: [ab]{.v}",
  "morphemes: [a-b]{.v}",
  "gloss: x-y",
  "translation: it",
  ":::",
].join("\n");
const text = [section(1, `${query}\n\nText of one.`), section(2, example)].join("\n");

describe("Guide export (record files, one per section)", () => {
  it("is recognised, and a document is not", () => {
    expect(isGuideExport(text)).toBe(true);
    expect(isGuideExport("---\nfwmd: 1\n---\n\nHello\n")).toBe(false);
  });

  it("splits into sections with title and discussion", () => {
    const s = splitGuideExport(text);
    expect(s.map((x) => [x.record, x.title])).toEqual([
      ["/lists/GDR/GDR-1", "Section 1"],
      ["/lists/GDR/GDR-2", "Section 2"],
    ]);
    expect(s[1]?.discussion).toContain("::: {.interlinear}");
    expect(s[1]?.discussion.trimEnd().endsWith(":::")).toBe(true);
  });

  it("reads as one document with no error, headings per section, fences and interlinears kept", async () => {
    const conv = guideExportToDocument(text);
    const doc = parse(conv);
    expect(doc.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(doc.blocks.filter((b) => b.kind === "heading").length).toBe(4);
    expect(doc.blocks.filter((b) => b.kind === "interlinear").length).toBe(1);
    expect(unsupportedBlocks(doc).map((u) => u.fence)).toEqual(["motif-query"]);
    const checks = await checkInterlinears(doc, { unavailable: "no-project" });
    expect(checks.interlinears[0]?.findings).toEqual([]);
  });

  it("treats an old export's empty custom-style div around a fence as an ordinary div, flagged not hidden", () => {
    const wrapped = [
      '::: {custom-style=""}',
      "```motif-query",
      "id: q1",
      "run: x",
      "```",
      ":::",
    ].join("\n");
    const doc = parseGuideExport(section(1, `${wrapped}\n\nAfter.`));
    expect(doc.blocks.some((b) => b.kind === "div")).toBe(true);
    expect(doc.findings.map((f) => f.id)).toEqual(["fwmd.syntax.unsupported-markup"]);
    expect(JSON.stringify(doc.blocks)).toContain("After.");
  });

  it("keeps description text and collapses a title's whitespace", () => {
    const t = section(1, "Body.", "Two\nlines", "About it.");
    const s = splitGuideExport(t)[0];
    expect(s?.description).toBe("About it.");
    const d = guideExportToDocument(t);
    expect(d).toContain("# Two lines");
    expect(d).toContain("About it.");
  });

  it("does not take front matter without a record key for a section", () => {
    expect(isGuideExport("---\nfwmd: 1\nguid: x\n---\n\nText\n")).toBe(false);
    expect(splitGuideExport(`---\nfwmd: 1\n---\n\n${section(1, "x")}`).map((s) => s.title)).toEqual(
      ["Section 1"],
    );
  });

  it("reads CRLF and BOM exports the same as LF", () => {
    const crlf = `\uFEFF${text.replace(/\n/g, "\r\n")}`;
    expect(isGuideExport(crlf)).toBe(true);
    expect(splitGuideExport(crlf)).toEqual(splitGuideExport(text));
    expect(guideExportToDocument(crlf)).toBe(guideExportToDocument(text));
  });

  it("anchors each section heading on its guid, with parent and position", () => {
    const doc = parseGuideExport(text);
    const h = doc.blocks.filter((b) => b.kind === "heading" && b.level === 1);
    expect(h.map((b) => b.kind === "heading" && b.guid)).toEqual([
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-000000000002",
    ]);
    expect(h[1]?.kind === "heading" && h[1].position).toBe(2);
  });

  it("falls back to the record id for an untitled section and nests discussion headings below", () => {
    const d = guideExportToDocument(section(5, "### Sub", ""));
    expect(d).toContain("# GDR-5");
    const doc = parse(d);
    expect(doc.blocks.map((b) => b.kind === "heading" && b.level)).toEqual([1, 3]);
  });

  it("accepts a field with a writing system and keeps the first title", () => {
    const t = section(1, "x").replace("{field=title}", "{field=title ws=ta}");
    expect(splitGuideExport(t)[0]?.title).toBe("Section 1");
  });

  it("ignores fence-like lines inside code fences", () => {
    const d = ["```motif-query", "id: q", "run: x", "::: weird", "```", "", "after"].join("\n");
    const s = splitGuideExport(`${section(1, d)}\n${section(2, "two")}`);
    expect(s.map((x) => x.title)).toEqual(["Section 1", "Section 2"]);
    expect(s[0]?.unclosed).toBe(false);
    expect(s[0]?.discussion).toContain("after");
  });

  it("reports an unclosed div and does not swallow the next section", () => {
    const bad = section(1, "::: {.interlinear}\nword: a").replace(/\n:::\n\n$/, "\n");
    const t = `${bad}\n${section(2, "two")}`;
    const s = splitGuideExport(t);
    expect(s.map((x) => x.title)).toEqual(["Section 1", "Section 2"]);
    expect(s[1]?.discussion).toBe("two");
    expect(parseGuideExport(t).findings.map((f) => f.id)).toContain("fwmd.export.unclosed-field");
  });
});
