import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { createOnigScanner, createOnigString } from "vscode-oniguruma";
import { INITIAL, parseRawGrammar, Registry } from "vscode-textmate";

const here = dirname(fileURLToPath(import.meta.url));
const grammarFile = join(here, "../../syntaxes/fwmd.tmLanguage.json");

type Tok = { text: string; scopes: string[] };
let tokenize: (text: string) => Tok[][];

beforeAll(async () => {
  const wasm = readFileSync(
    join(dirname(createRequire(import.meta.url).resolve("vscode-oniguruma")), "onig.wasm"),
  );
  await (await import("vscode-oniguruma")).loadWASM(
    wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
  );
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
    loadGrammar: async (scope) =>
      scope === "text.fwmd"
        ? parseRawGrammar(readFileSync(grammarFile, "utf8"), grammarFile)
        : null,
  });
  const grammar = await registry.loadGrammar("text.fwmd");
  if (!grammar) throw new Error("grammar did not load");
  tokenize = (text) => {
    // The first line gets no stack, as VS Code does; `\A` in the front matter rule needs that.
    let stack = INITIAL;
    return text.split("\n").map((line, i) => {
      const r = grammar.tokenizeLine(line, i === 0 ? null : stack);
      stack = r.ruleStack;
      return r.tokens.map((t) => ({
        text: line.slice(t.startIndex, t.endIndex),
        scopes: t.scopes.slice(1),
      }));
    });
  };
});

/** The scopes of the first token on `lines` whose text is `text`. */
function scopesOf(lines: Tok[][], text: string): string[] {
  for (const l of lines) for (const t of l) if (t.text === text) return t.scopes;
  throw new Error(`no token "${text}"`);
}

describe("fwmd grammar", () => {
  test("front matter is its own region", () => {
    const l = tokenize("---\nfwmd: 1\n---\n\n# Title");
    expect(scopesOf(l, "---")).toContain("meta.frontmatter.fwmd");
    expect(scopesOf(l, "fwmd")).toEqual(["meta.frontmatter.fwmd", "entity.name.tag.yaml"]);
    expect(scopesOf(l, " Title")).toContain("markup.heading.fwmd");
  });

  test("a bracketed span and its class and lang attributes", () => {
    const l = tokenize("The prefix [mang-]{.v} and [x]{lang=ar bold=on}.");
    expect(scopesOf(l, "mang-")).toContain("markup.span.text.fwmd");
    expect(scopesOf(l, ".v")).toContain("entity.other.attribute-class.fwmd");
    expect(scopesOf(l, "lang")).toContain("entity.other.attribute-name.fwmd");
    expect(scopesOf(l, "ar")).toContain("string.unquoted.attribute-value.fwmd");
  });

  test("a link and its guid attribute", () => {
    const l = tokenize(
      "See [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.",
    );
    expect(scopesOf(l, "palit")).toContain("string.other.link.title.fwmd");
    expect(scopesOf(l, "/lexicon/palit(2)")).toContain("markup.underline.link.fwmd");
    expect(scopesOf(l, "guid")).toContain("entity.other.attribute-name.fwmd");
  });

  test("a fenced div with interlinear labels", () => {
    const l = tokenize("::: {.interlinear}\nword: [a b]{.v}\n:::");
    expect(scopesOf(l, ":::")).toContain("punctuation.definition.div.fwmd");
    expect(scopesOf(l, "word")).toContain("keyword.other.interlinear-label.fwmd");
    expect(scopesOf(l, ".interlinear")).toContain("entity.other.attribute-class.fwmd");
  });

  test("a motif fence tags its keys", () => {
    const l = tokenize("```motif-query\nid: x\nrun: motif query forms\n```\nafter");
    expect(scopesOf(l, "motif-query")).toContain("entity.name.tag.motif-fence.fwmd");
    expect(scopesOf(l, "id")).toContain("support.type.property-name.motif-key.fwmd");
    expect(scopesOf(l, "motif query forms")).toContain("string.unquoted.motif-value.fwmd");
    expect(scopesOf(l, "after")).not.toContain("meta.fence.motif.fwmd");
  });

  test("list markers, headings and a table row", () => {
    const l = tokenize("### How\n- item\n| a | b |");
    expect(scopesOf(l, "- ".trim())).toContain("punctuation.definition.list.fwmd");
    expect(scopesOf(l, "###")).toContain("punctuation.definition.heading.fwmd");
    expect(l[2]?.[0]?.scopes.join(" ")).toContain("markup.table.fwmd");
  });
});
