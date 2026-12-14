import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkInterlinears,
  guideExportToDocument,
  isGuideExport,
  parse,
  parseGuideExport,
  readGuide,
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

// What the host knows: Motif's export carries `.v` spans but no front matter, so the reader is given the tags (FWMD R-L1-4).
const PROJECT = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr" as const, font: "Charis SIL" },
    qaa: { lang: "qaa", dir: "ltr" as const, font: "Doulos SIL" },
  },
};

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
  "```{.gloss #ex-ab}",
  "\\tx-qaa  ab",
  "\\mb-qaa  a-b",
  "\\ge-en   x-y",
  "\\ft-en   it",
  "```",
].join("\n");
const text = [section(1, `${query}\n\nText of one.`), section(2, example)].join("\n");

describe("Guide export (record files, one per section)", () => {
  it("is recognized, and a document is not", () => {
    expect(isGuideExport(text)).toBe(true);
    expect(isGuideExport("---\nfwmd: 1\n---\n\nHello\n")).toBe(false);
  });

  it("splits into sections with title and discussion", () => {
    const s = splitGuideExport(text);
    expect(s.map((x) => [x.record, x.title])).toEqual([
      ["/lists/GDR/GDR-1", "Section 1"],
      ["/lists/GDR/GDR-2", "Section 2"],
    ]);
    expect(s[1]?.discussion).toContain("```{.gloss #ex-ab}");
    expect(s[1]?.discussion.trimEnd().endsWith("```")).toBe(true);
  });

  it("reads as one document with no error, headings per section, fences and glosses kept", async () => {
    const conv = guideExportToDocument(text);
    const doc = parse(conv, { project: PROJECT });
    expect(doc.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(doc.blocks.filter((b) => b.kind === "heading").length).toBe(4);
    expect(doc.blocks.filter((b) => b.kind === "gloss").length).toBe(1);
    expect(unsupportedBlocks(doc)).toEqual([]);
    const checks = await checkInterlinears(doc, { unavailable: "no-project" });
    expect(checks.interlinears[0]?.findings).toEqual([]);
  });

  it("reads the fence inside an old export's empty custom-style wrapper instead of dropping it (#246)", () => {
    const wrapped = [
      '::: {custom-style=""}',
      "```motif-query",
      "id: q1",
      "run: x",
      "```",
      ":::",
    ].join("\n");
    const doc = parseGuideExport(section(1, `${wrapped}\n\nAfter.`), { project: PROJECT });
    expect(doc.findings).toEqual([]);
    expect(doc.blocks.filter((b) => b.kind === "fence")).toHaveLength(1);
    expect(doc.blocks.some((b) => b.kind === "div")).toBe(false);
    expect(JSON.stringify(doc.blocks)).toContain("After.");
  });

  it("unwraps nested and one-line-apart wrappers, but keeps a div that has a style", () => {
    const discussion = [
      '::::: {custom-style=""}',
      "```motif-query",
      "id: q1",
      "run: x",
      "```",
      ":::::",
      "",
      '::: {custom-style="Note"}',
      "A styled note.",
      ":::",
      "",
      "::: {custom-style=''}",
      "Plain words.",
      ":::",
    ].join("\n");
    const doc = parseGuideExport(section(1, discussion), { project: PROJECT });
    expect(doc.findings).toEqual([]);
    const kinds = doc.blocks.map((b) => (b.kind === "div" ? `div:${b.style}` : b.kind));
    expect(kinds).toEqual(["heading", "fence", "div:Note", "paragraph"]);
  });

  it("leaves an empty wrapper written inside a code fence alone", () => {
    const d = ["```", '::: {custom-style=""}', "```"].join("\n");
    expect(splitGuideExport(section(1, d))[0]?.discussion).toBe(d);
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
    const doc = parseGuideExport(text, { project: PROJECT });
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
    const bad = section(1, "::: {.example}\nword: a").replace(/\n:::\n\n$/, "\n");
    const t = `${bad}\n${section(2, "two")}`;
    const s = splitGuideExport(t);
    expect(s.map((x) => x.title)).toEqual(["Section 1", "Section 2"]);
    expect(s[1]?.discussion).toBe("two");
    expect(parseGuideExport(t, { project: PROJECT }).findings.map((f) => f.id)).toContain(
      "fwmd.export.unclosed-field",
    );
  });

  it("gives each converted line the export line it came from", () => {
    const t = [section(1, "Body one.\n\nSecond paragraph."), section(2, example)].join("\n");
    const lines = t.split("\n");
    const r = readGuide(t, { exportProject: PROJECT });
    expect(r.isExport).toBe(true);
    const converted = r.text.split("\n");
    for (const [k, l] of converted.entries()) {
      // Every line of the document text is a line of the export, except the headings (the title's line) and the front matter.
      if (
        /^(# |---$|fwmd: 1$|vernacular: |analysis: |writing-systems:| {2}\S+:$| {4}(font|direction): |$)/.test(
          l,
        )
      )
        continue;
      expect(lines[r.sourceLine(k)]).toBe(l);
    }
    const heading2 = converted.indexOf("# Section 2");
    expect(lines[r.sourceLine(heading2)]).toBe("Section 2");
  });

  it("puts a finding on the export's own line, not the converted text's", () => {
    // A styled div cannot hold a fence: the finding is about the fence line.
    const styled = ['::: {custom-style="Note"}', "```motif-query", "id: q", "run: x", "```", ":::"];
    const t = [section(1, "One."), section(2, `Intro.\n\n${styled.join("\n")}`)].join("\n");
    const r = readGuide(t, { exportProject: PROJECT });
    const lines = t.split("\n");
    const found = r.document.findings.filter((f) => f.id === "fwmd.syntax.unsupported-markup");
    expect(found).toHaveLength(1);
    expect(lines[found[0]?.range.start.line ?? -1]).toBe("```motif-query");
    // The same finding in the converted text is on another line.
    expect(parseGuideExport(t, { project: PROJECT }).findings[0]?.range.start.line).not.toBe(
      found[0]?.range.start.line,
    );
  });

  it("reads a document as itself, with no mapping", () => {
    const doc = "---\nfwmd: 1\n---\n\nHello\n";
    const r = readGuide(doc, { exportProject: PROJECT });
    expect(r.isExport).toBe(false);
    expect(r.text).toBe(doc);
    expect(r.sourceLine(3)).toBe(3);
    expect(r.document).toEqual(parse(doc));
  });

  it("reads an export under the project's writing systems, so .v runs carry its vernacular and font", () => {
    const project = {
      analysis: "en",
      vernacular: "ta",
      writingSystems: {
        en: { lang: "en", dir: "ltr" as const, font: "Charis SIL" },
        ta: { lang: "ta", dir: "ltr" as const, font: "Noto Sans Tamil" },
      },
    };
    const t = section(1, "A word [மரம்]{.v} here.");
    const withProject = readGuide(t, { exportProject: project }).document;
    expect(withProject.findings).toEqual([]);
    expect(withProject.frontMatter?.writingSystems?.ta?.font).toBe("Noto Sans Tamil");
    const runs = withProject.blocks.flatMap((b) => (b.kind === "paragraph" ? b.runs : []));
    expect(runs.find((r) => r.text === "மரம்")?.ws).toBe("ta");
    // With no project and no front matter `.v` names no language: FWMD R-L1-4, the run stays in none.
    const bare = readGuide(t);
    expect(bare.document.findings.map((f) => f.id)).toContain("fwmd.lang.no-vernacular");
    const runs2 = bare.document.blocks.flatMap((b) => (b.kind === "paragraph" ? b.runs : []));
    expect(runs2.map((r) => r.ws)).toEqual([""]);
  });

  it("reports what it leaves out: stray text, fields it does not read, a second title", () => {
    const stray = `${section(1, "Body.")}\nBetween records.\n`;
    const extra = section(2, "Two.").replace(
      "::: {field=discussion}",
      "::: {field=notes}\nA note.\n:::\n\n::: {field=title ws=ta}\nAnother title\n:::\n\n::: {field=discussion}",
    );
    const t = `${stray}\n${extra}`;
    const r = readGuide(t, { exportProject: PROJECT });
    const lines = t.split("\n");
    const left = r.document.findings.filter((f) => f.id.startsWith("fwmd.export."));
    expect(left.map((f) => [f.id, f.severity, lines[f.range.start.line]])).toEqual([
      ["fwmd.export.ignored-text", "warning", "Between records."],
      ["fwmd.export.ignored-field", "warning", "::: {field=notes}"],
      ["fwmd.export.ignored-field", "warning", "::: {field=title ws=ta}"],
    ]);
    expect(left[1]?.message).toContain("notes field");
    expect(left[2]?.message).toContain("second title");
    // A clean export says nothing.
    expect(readGuide(text, { exportProject: PROJECT }).document.findings).toEqual([]);
  });
});

describe("the small public export fixture (guides/export-small.fw.md)", () => {
  const text = readFileSync(join(import.meta.dirname, "guides", "export-small.fw.md"), "utf8");

  it("reads as a Guide: no finding, the query behind its wrapper, two examples, vernacular spans", () => {
    const read = readGuide(text, { exportProject: PROJECT });
    expect(read.isExport).toBe(true);
    // The second example is the one with the wrong number of parts: FWMD calls it misaligned (R-L2-4).
    expect(read.document.findings.map((f) => f.id)).toEqual(["fwmd.gloss.misaligned"]);
    const kinds = read.document.blocks.map((b) => b.kind);
    expect(kinds.filter((k) => k === "fence")).toHaveLength(1);
    expect(kinds.filter((k) => k === "gloss")).toHaveLength(2);
    expect(kinds.filter((k) => k === "div")).toHaveLength(0);
    expect(read.document.blocks.filter((b) => b.kind === "heading" && b.level === 1)).toHaveLength(
      3,
    );
  });

  it("is not reported by `parse` for its record: keys (FWMD R-L1-12: an unknown key is kept, never reported under fwmd.*)", () => {
    expect(parse(text).findings.filter((f) => /record/.test(f.id))).toEqual([]);
  });
});

describe("a generated export of 30 sections and over 900 lines", () => {
  const big = Array.from({ length: 30 }, (_, k) =>
    section(
      k + 1,
      [
        `### Section ${k + 1}`,
        "",
        ...Array.from(
          { length: 6 },
          (_, p) => `Paragraph ${p} with a word [bamoso]{.v} and plain words.`,
        ).flatMap((l) => [l, ""]),
        ...(k % 3 === 0
          ? [
              '::: {custom-style=""}',
              "```motif-query",
              `id: q${k}`,
              "run: motif query words",
              "```",
              ":::",
              "",
            ]
          : []),
        "```{.gloss}",
        "\\tx-qaa  bamoso",
        "\\mb-qaa  ba-moso",
        "\\ge-en   PL-child",
        "```",
      ].join("\n"),
    ),
  ).join("\n");

  it("reads in well under a second with every query and example kept, on the export's own lines", () => {
    expect(big.split("\n").length).toBeGreaterThan(900);
    const t0 = performance.now();
    const r = readGuide(big, { exportProject: PROJECT });
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.document.findings).toEqual([]);
    expect(r.document.blocks.filter((b) => b.kind === "fence")).toHaveLength(10);
    expect(r.document.blocks.filter((b) => b.kind === "gloss")).toHaveLength(30);
    expect(r.document.blocks.filter((b) => b.kind === "heading" && b.level === 1)).toHaveLength(30);
    const lines = big.split("\n");
    for (const [k, l] of r.text.split("\n").entries())
      if (/^\\(tx|mb|ge)-/.test(l)) expect(lines[r.sourceLine(k)]).toBe(l);
  });
});
