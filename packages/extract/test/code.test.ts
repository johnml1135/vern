import { beforeAll, describe, expect, it } from "vitest";
import { createCodeExtractors, type Extractor, type Span } from "../src/index.ts";
import { nodeModulesLoader } from "./code-wasm.ts";

let ex: Record<string, Extractor>;
beforeAll(async () => {
  ex = await createCodeExtractors(nodeModulesLoader);
}, 60_000);

const texts = (lang: string, src: string) =>
  (ex[lang] as Extractor).extract(src).map((s) => s.text);

/** The raw slice a decoded range maps to. */
function rawOf(src: string, s: Span, a: number, b: number): string {
  const [x, y] = s.map.rangeToRaw([a, b]);
  return src.slice(x, y);
}

describe("code extractor golden cases", () => {
  it("typescript: line, block, JSDoc and escapes", () => {
    const src = [
      "// First line of a note.",
      "//   second line, indented",
      "const a = 1; // trailing remark here",
      "/** Returns the *sum*.",
      " * Second doc line.",
      " * @param x the value",
      " */",
      'const s = "Hello \\"wörld\\"\\n 😀 \\u00e9 \\u{1F600}";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: JS source text under test
      "const t = `Dear ${name}, welcome back`;",
      "const url = 'https://example.com/a/b';",
      "const id = 'some_identifier';",
      "// eslint-disable-next-line no-console",
      "// @ts-ignore",
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "First line of a note.\nsecond line, indented",
      "trailing remark here",
      "Returns the *sum*.\nSecond doc line.\n@param x the value",
      'Hello "wörld"\n 😀 é 😀',
      "Dear , welcome back",
    ]);
  });

  it("javascript is its own grammar", () => {
    expect(texts("javascript", "/* a block here */ var x = 'two words';")).toEqual([
      "a block here",
      "two words",
    ]);
  });

  it("python: comments, docstrings, raw and f-strings, bytes", () => {
    const src = [
      "#!/usr/bin/env python",
      "# A comment about this.",
      "# type: ignore",
      "def f(x):",
      '    """Summary line.',
      "",
      "    Detail line.",
      '    """',
      '    a = "tab\\there \\xe9 \\N{BULLET}"',
      '    b = r"raw \\n text"',
      '    c = f"hello {x!r:>{w}} {{braces}} done"',
      '    d = b"bytes are not text"',
      '    e = "one" "two words"',
      "    return a",
    ].join("\n");
    expect(texts("python", src)).toEqual([
      "A comment about this.",
      "Summary line.\n\nDetail line.",
      "tab\there é ",
      "raw \\n text",
      "hello  {braces} done",
      "two words",
    ]);
  });

  it("csharp: xml docs, verbatim, interpolated and raw strings", () => {
    const src = [
      '/// <summary>Gets the <see cref="X"/> name &amp; id.</summary>',
      "class A {",
      '  string a = "Line\\tone \\u00e9";',
      '  string b = @"say ""hi"" to c:\\dir";',
      '  string c = $"Total {n} items {{ok}}";',
      '  string d = """',
      "      raw text here",
      "      second line",
      '      """;',
      "}",
    ].join("\n");
    expect(texts("csharp", src)).toEqual([
      "Gets the  name & id.",
      "Line\tone é",
      'say "hi" to c:\\dir',
      "Total  items {ok}",
      "raw text here\nsecond line",
    ]);
  });

  it("rust: doc comments, nested blocks, raw strings and continuations", () => {
    const src = [
      "//! Crate docs here.",
      "/// Item docs.",
      "/// More docs.",
      "fn f() {",
      '    let a = "tab\\there \\u{e9} and \\x41";',
      '    let b = r#"raw "quoted" text"#;',
      '    let c = b"byte string here";',
      '    println!("hello {} and {name:?}", x);',
      '    let d = "long \\',
      '        continued line";',
      "    /* outer /* nested */ end */",
      "}",
    ].join("\n");
    expect(texts("rust", src)).toEqual([
      "Crate docs here.",
      "Item docs.\nMore docs.",
      "tab\there é and A",
      'raw "quoted" text',
      "hello {} and {name:?}",
      "long continued line",
      "outer /* nested */ end",
    ]);
  });

  it("offsets are exact after astral characters and CRLF", () => {
    const src = '😀😀;\r\n// naïve 😀 note\r\n// second 漢字 line\r\nlet s = "x 😀 \\n y";\r\n';
    const spans = (ex.typescript as Extractor).extract(src);
    expect(spans.map((s) => s.text)).toEqual(["naïve 😀 note\nsecond 漢字 line", "x 😀 \n y"]);
    const c = spans[0] as Span;
    const i = c.text.indexOf("😀");
    expect(rawOf(src, c, i, i + 2)).toBe("😀");
    const nl = c.text.indexOf("\n");
    expect(rawOf(src, c, nl, nl + 1)).toBe("\r\n");
    const s = spans[1] as Span;
    expect(rawOf(src, s, 5, 6)).toBe("\\n");
  });

  it("keeps non-prose strings out", () => {
    const src = [
      'const a = ["userName", "https://example.com/a", "./src/my file.ts", "%s: %d", "{0} {1}"];',
      'const b = ["snake_case_id", "yyyy-MM-dd HH:mm", "a === b", "Cancel", "", "C:\\\\Program Files\\\\x"];',
    ].join("\n");
    expect(texts("typescript", src)).toEqual([]);
  });

  it("tolerates unterminated and empty input", () => {
    expect(texts("typescript", "")).toEqual([]);
    expect(() => texts("python", 'x = "never closed')).not.toThrow();
    expect(() => texts("rust", "/* open")).not.toThrow();
  });
});
