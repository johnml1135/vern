// A Guide arrives from a shared project, and the plugin's `{...}` syntax sets attributes (#318 review): every route
// to the page ends in the allow-list of guide-sanitise.ts.
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { renderGuideBlocks } from "./guide-html.ts";
import { cleanFontName, sanitiseGuideHtml } from "./guide-sanitise.ts";

const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
const draw = (body: string, fm = FM) =>
  renderGuideBlocks(parse(fm + body, { tableStyles: GDR_TABLE_STYLES }))
    .filter((h) => h !== undefined)
    .join("");

describe("Guide text cannot set what the page owns", () => {
  it("keeps a javascript: address set by an attribute out of a link", () => {
    const html = draw('[a](https://x.example){href="javascript:alert(1)"}\n');
    expect(html).not.toContain("javascript");
    expect(html).not.toMatch(/href="javascript/i);
  });
  it("drops an author's style and id, on a link, a span, a paragraph", () => {
    const html = draw(
      '[a](https://x.example){style="position:fixed;inset:0;background:red" id="root"}\n\n[b]{style="color:red" id="root"}\n\ntext {style="position:fixed" #root}\n',
    );
    expect(html).not.toContain("position");
    expect(html).not.toContain("color:red");
    expect(html).not.toContain('id="root"');
  });
  it("keeps the plugin's own src out of reach: a replaced image address, srcset and a data URL", () => {
    const html = draw(
      '![i](https://x.example/y.png){src="https://evil.example/t.png" srcset="https://evil.example/s.png 2x"}\n',
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("srcset");
  });
  it("cleans a font name that tries to leave its CSS string", () => {
    const html = draw(
      "[x]{lang=seh}\n",
      FM.replace(
        "analysis: en",
        "analysis: en\nwriting-systems:\n  seh:\n    font: \"A'; color: red; background: url(https://evil.example/x); x:'\"",
      ),
    );
    // One CSS string: no quote, semicolon or bracket in it, so nothing after the name is a declaration.
    expect(html).toMatch(/style="font-family: '[^';()]*'"/);
    expect(html).not.toMatch(/url\(/);
  });
  it("drops event handlers, data-* and the page's own class names, with a link, a span, a heading", () => {
    const html = draw(
      '[a](https://x.example){onclick="alert(1)" onmouseover="x" data-guid="g" class="vern-guide-block vscode-button"}\n\n# Head {onclick="x" data-a="b" .vern-guide-html #app}\n\n[s]{onfocus="x" data-q="1" class="vern-guide-run codicon"}\n',
    );
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).not.toContain("data-");
    expect(html).not.toContain("vern-guide");
    expect(html).not.toContain("vscode-");
    expect(html).not.toContain("codicon");
    expect(html).not.toContain('id="app"');
  });
  it("drops the same attacks in a pipe table's cells", () => {
    const html = draw(
      '| a | b |\n|---|---|\n| [x](https://x.example){href="javascript:1" style="position:fixed" id="root"} | [y]{onclick="z"} |\n',
    );
    expect(html).not.toContain("javascript");
    expect(html).not.toContain("position");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain('id="root"');
    expect(html).toContain("<table");
  });
  it("drops the same attacks in a gloss table, its tiers and its block's attributes", () => {
    const html = draw(
      '```{.gloss #ex-1 onclick="x" style="position:fixed" data-x="1"}\n\\tx [a](https://x.example){href="javascript:1" style="color:red" id="root"}\n\\ft he [went]{onclick="y"}\n```\n',
    );
    expect(html).toContain("gloss");
    // A tier's text is text (the plugin does not read markup there): it may show the words, never act on them.
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toMatch(
      /\s(href|style|onclick|data-x|id)="(javascript|position|color|y|1|root)/,
    );
    expect(html).not.toContain("position:fixed");
    expect(html).not.toContain('data-x="1"');
    expect(html).not.toContain('id="root"');
  });
  it("keeps what the preview uses: lang, dir, a font-family, the example's id and number, a safe link", () => {
    const html = draw(
      "[x]{lang=seh}\n\n```{.gloss #ex-1}\n\\tx a\n\\ft b\n```\n\nSee [(1)](#ex-1) and [site](https://example.org/).\n",
    );
    expect(html).toMatch(/<span lang="seh" dir="ltr" style="font-family: 'Charis SIL'">/);
    expect(html).toContain('id="ex-1"');
    expect(html).toContain('class="example-number"');
    expect(html).toContain('href="#ex-1"');
    expect(html).toContain('href="https://example.org/"');
  });
});

describe("a link to FieldWorks data keeps its jump to the section", () => {
  const GUID = "7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
  it("writes #guid-<guid> from a well-formed guid, and no other address", () => {
    const html = draw(`[Sec](/grammar/Sec){.name guid=${GUID}}\n`);
    expect(html).toContain(`href="#guid-${GUID}"`);
    expect(html).toContain(`data-guid="${GUID}"`);
    expect(html).not.toContain("/grammar/Sec");
  });
  it("drops a guid that is not well formed, and an address the author sets beside it", () => {
    const bad = draw('[Sec](/grammar/Sec){.name guid="not a guid\\"x"}\n');
    expect(bad).not.toContain("href");
    expect(bad).not.toContain("data-guid");
    const set = draw(`[Sec](/grammar/Sec){guid=${GUID} href="javascript:alert(1)"}\n`);
    expect(set).toContain(`href="#guid-${GUID}"`);
    expect(set).not.toContain("javascript");
  });
  it("keeps the guid- id prefix for the section anchors: an example block cannot take one", () => {
    const html = draw("::: {#guid-abc .example}\n\ntext\n\n:::\n");
    expect(html).not.toContain('id="guid-abc"');
  });
});

describe("sanitiseGuideHtml on any HTML", () => {
  it("removes scripts, comments, unknown tags, srcset, handlers and odd quoting", () => {
    const out = sanitiseGuideHtml(
      '<script>alert(1)</script><!-- c --><p onclick=x style=\'position:fixed\' class="gloss other"><a href=" javascript:1">a</a><img src=x onerror=y alt="pic"><iframe src="x"></iframe><svg onload=1></p>',
    );
    expect(out).not.toMatch(
      /script|iframe|svg|onclick|onerror|onload|position|javascript|<img|<!--/i,
    );
    expect(out).toContain('<p class="gloss">');
    expect(out).toContain("pic");
  });
  it("reads attribute values as the browser does: an entity cannot hide a scheme or a quote", () => {
    const out = sanitiseGuideHtml(
      '<a href="java&#x73;cript:alert(1)">a</a><span lang="seh" style="font-family: &#x27;A&#x27;; color: red; x:&#x27;">b</span>',
    );
    expect(out).not.toContain("script");
    expect(out).toMatch(/style="font-family: '[^';()]*'"/);
  });
  it("cleanFontName drops quotes, backslashes, brackets, semicolons and control characters", () => {
    expect(cleanFontName("A'\";\\(){}<>\u0007B")).toBe("AB");
  });
});
