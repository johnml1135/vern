import { beforeAll, describe, expect, it } from "vitest";
import { createCodeExtractors, type Extractor, MAX_CODE_LENGTH, type Span } from "../src/index.ts";
import { allExtractors, nodeModulesLoader } from "./code-wasm.ts";

let ex: Record<string, Extractor>;
beforeAll(async () => {
  ex = await allExtractors();
}, 60_000);

const texts = (lang: string, src: string) =>
  (ex[lang] as Extractor).extract(src).spans.map((s) => s.text);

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
      "outer  nested  end",
    ]);
  });

  it("offsets are exact after astral characters and CRLF", () => {
    const src = '😀😀;\r\n// naïve 😀 note\r\n// second 漢字 line\r\nlet s = "x 😀 \\n y";\r\n';
    const spans = (ex.typescript as Extractor).extract(src).spans;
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

  it("keeps ordinary comments that start like a directive word", () => {
    const src = [
      "// global state is shared between calls",
      "const a = 1;",
      "// region of the map is set here",
      "const b = 2;",
      "// eslint-disable-next-line no-console",
      "const c = 3;",
      "/* global foo, bar */",
      "//#region Helpers",
      "//# sourceMappingURL=a.js.map",
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "global state is shared between calls",
      "region of the map is set here",
    ]);
  });

  it("keeps messages with one prose word plus placeholders or an ellipsis", () => {
    const src = [
      'a("Hello, {name}!"); a("{} files"); a("%d files"); a("Loading..."); a("Loading\u2026");',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: JS source text under test
      "a(`${n} files`);",
      // not prose: placeholder-only, format-only, identifiers with a placeholder
      'a("{0}"); a("%d/%d"); a("{} {}"); a("user_{id}"); a("{n}"); a("Cancel");',
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "Hello, {name}!",
      "{} files",
      "%d files",
      "Loading...",
      "Loading\u2026",
      " files",
    ]);
    expect(texts("rust", 'let a = "Hello, {name}!"; let b = "{} files"; let c = "{0}";')).toEqual([
      "Hello, {name}!",
      "{} files",
    ]);
    expect(texts("python", 'a = f"Hello, {name}!"\nb = "%d files"\nc = "%s"')).toEqual([
      "Hello, !",
      "%d files",
    ]);
  });

  it("uses one line-break convention: CRLF decodes to a newline in comments and strings", () => {
    const src = "const t = `one two\r\nthree four`;\r\n";
    const [s] = (ex.typescript as Extractor).extract(src).spans;
    expect(s?.text).toBe("one two\nthree four");
    expect(rawOf(src, s as Span, 7, 8)).toBe("\r\n");
  });

  it("reports unterminated strings and comments and oversize input as diagnostics", () => {
    const ts = ex.typescript as Extractor;
    expect(ts.extract("const s = 'Dear user wait now;\n").diagnostics.map((d) => d.code)).toContain(
      "code.unterminated-string",
    );
    const cs = ex.csharp as Extractor;
    expect(cs.extract('var s = "Dear user wait now;\n').diagnostics.map((d) => d.code)).toContain(
      "code.unterminated-string",
    );
    expect(ts.extract("/* never closed here").diagnostics.map((d) => d.code)).toContain(
      "code.unterminated-comment",
    );
    const big = ts.extract(`// a note\n${" ".repeat(MAX_CODE_LENGTH)}`);
    expect(big.spans).toEqual([]);
    expect(big.diagnostics[0]?.code).toBe("code.too-large");
  });

  it("does not cache a failed load", async () => {
    await expect(
      createCodeExtractors(async () => Promise.reject(new Error("boom"))).get("python"),
    ).rejects.toThrow("boom");
    const set = createCodeExtractors(nodeModulesLoader);
    await expect(set.get("python")).resolves.toHaveProperty("id", "code-python");
  });

  it("loads each grammar only when its language is first asked for", async () => {
    const loaded: string[] = [];
    const set = createCodeExtractors(async (file) => {
      // the runtime is initialised once per process; only grammar loads are counted
      if (file !== "web-tree-sitter") loaded.push(file);
      return nodeModulesLoader(file);
    });
    expect(loaded).toEqual([]);
    await set.get("python");
    expect(loaded).toEqual(["tree-sitter-python"]);
    await Promise.all([set.get("python"), set.get("python")]);
    expect(loaded).toEqual(["tree-sitter-python"]);
    await set.get("csharp");
    expect(loaded).toEqual(["tree-sitter-python", "tree-sitter-c-sharp"]);
  });

  it("html strings: the text content is prose, tags and attributes are markup", () => {
    const src = [
      "a(\"<div class='x'>Hello world</div>\");",
      'a("<p>Save <b>all</b> files now</p>");',
      'a("<br/>"); a("<div class=\'x\'></div>");',
      'a("Use a Vector<int> for the list");',
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "Hello world",
      "Save all files now",
      "Use a Vector<int> for the list",
    ]);
    const s = (ex.typescript as Extractor).extract(src).spans[0] as Span;
    expect(rawOf(src, s, 0, 5)).toBe("Hello");
    expect(s.raw[0]).toBe(src.indexOf("Hello"));
  });

  it("drops code-shaped strings: SQL, HTTP headers, MIME lists", () => {
    const src = [
      'a("SELECT name FROM users WHERE id = 1");',
      'a("INSERT INTO users VALUES (1, 2)");',
      'a("Content-Type: application/json");',
      'a("application/json, text/plain");',
      'a("Cache-Control: no-cache, no-store");',
      // kept: prose that shares words with the decoys
      'a("Select a file from the list"); a("Update your settings now");',
      'a("Note: the file is saved");',
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "Select a file from the list",
      "Update your settings now",
      "Note: the file is saved",
    ]);
  });

  it("skips commented-out code but keeps comments that mention code", () => {
    const src = [
      "// const x = foo(bar);",
      "// if (x) {",
      "//   y = 2;",
      "// }",
      "const a = 1;",
      "// call foo() to reset the counter.",
      "const b = 1;",
      "/* return total; */",
      "/* The total = sum of parts. */",
    ].join("\n");
    expect(texts("typescript", src)).toEqual([
      "call foo() to reset the counter.",
      "The total = sum of parts.",
    ]);
    expect(texts("python", "# x = compute(1)\n# print(x)\n\n# Print the result here.\n")).toEqual([
      "Print the result here.",
    ]);
    // doc comments are always prose
    expect(texts("rust", "/// let x = 1;\nfn f() {}")).toEqual(["let x = 1;"]);
  });

  it("keeps lowercase prose comments that start or end like code", () => {
    const lines = [
      "for example:",
      "import the data from the server",
      "using the cache;",
      "Placeholders are {name} and {count}",
    ];
    const src = lines.map((l) => `// ${l}\nconst a = 1;`).join("\n");
    expect(texts("typescript", src)).toEqual(lines);
    expect(texts("python", "# if needed:\nx = 1\n# from the user\ny = 2")).toEqual([
      "if needed:",
      "from the user",
    ]);
  });

  it("csharp /// keeps generic text but drops XML doc tags", () => {
    const src =
      '/// <summary>Returns a List<string> of <see cref="X"/> names.</summary>\nclass A {}';
    expect(texts("csharp", src)).toEqual(["Returns a List<string> of  names."]);
  });

  it("block comments: a leading * is markup only before whitespace", () => {
    expect(texts("typescript", "/* *bold* start\n*bold* second */")).toEqual([
      "*bold* start\n*bold* second",
    ]);
    expect(texts("typescript", "/**\n * Doc line one.\n * Doc line two.\n */")).toEqual([
      "Doc line one.\nDoc line two.",
    ]);
  });
});
