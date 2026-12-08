import { describe, expect, it } from "vitest";
import {
  checkInterlinears,
  guideExportToDocument,
  isGuideExport,
  parse,
  splitGuideExport,
  unsupportedBlocks,
} from "../src/index.ts";

// A synthetic stand-in for `motif guide show --format fw-md` of a whole Guide: record files, concatenated.
const section = (n: number, discussion: string) =>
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
    `Section ${n}`,
    ":::",
    "",
    "::: {field=description}",
    "",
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
  '::: {custom-style=""}',
  "```motif-query",
  "id: q1",
  "title: Forms",
  "run: motif query forms",
  "```",
  ":::",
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
});
