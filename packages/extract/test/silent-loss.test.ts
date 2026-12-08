import { SaxesParser } from "saxes";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Parser } from "web-tree-sitter";
import { type Extractor, markdownExtractor, xmlExtractor } from "../src/index.ts";
import { allExtractors } from "./code-wasm.ts";

afterEach(() => vi.restoreAllMocks());

describe("extractors never lose text silently", () => {
  let ex: Record<string, Extractor>;
  beforeAll(async () => {
    ex = await allExtractors();
  }, 60_000);

  it("code: a parse that returns no tree warns over the whole file", () => {
    vi.spyOn(Parser.prototype, "parse").mockReturnValue(null);
    const src = "// a note\n";
    const r = (ex.typescript as Extractor).extract(src);
    expect(r.spans).toEqual([]);
    expect(r.diagnostics).toMatchObject([
      { severity: "warning", code: "code.parse-failed", raw: [0, src.length] },
    ]);
  });

  it("xml: a parser that throws is reported as xml.malformed", () => {
    vi.spyOn(SaxesParser.prototype, "write").mockImplementation(() => {
      throw new Error("boom");
    });
    const r = xmlExtractor.extract("<r>hello</r>");
    expect(r.diagnostics).toMatchObject([
      { severity: "error", code: "xml.malformed", message: "boom" },
    ]);
  });

  it("markdown: a text node without a position is reported, not dropped", async () => {
    vi.resetModules();
    vi.doMock("mdast-util-from-markdown", () => ({
      fromMarkdown: () => ({
        type: "root",
        children: [{ type: "paragraph", children: [{ type: "text", value: "lost words" }] }],
      }),
    }));
    const { markdownExtractor: mocked } = await import("../src/markdown.ts");
    const r = mocked.extract("lost words");
    expect(r.diagnostics).toMatchObject([
      { severity: "warning", code: "markdown.unpositioned-text" },
    ]);
    vi.doUnmock("mdast-util-from-markdown");
    expect(markdownExtractor.extract("kept words").spans[0]?.text).toBe("kept words");
  });
});
