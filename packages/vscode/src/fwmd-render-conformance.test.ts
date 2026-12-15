// Render parity (#318): the Guide preview's text, drawn through markdown-it-fwmd block by block, is the standard's own
// expected.html for every fixture of fwmd-fixtures/ (one pinned commit, VENDORED.md there), joined back together. A
// fixture it does not meet is a named gap in fwmd-conformance-gaps.json; a gap that passes fails the run.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { renderGuideBlocks } from "@vern/ui/guide-html";
import { describe, expect, it } from "vitest";
import { normalizeHtml } from "./fwmd-normalize-html.ts";

const fwmdTest = join(dirname(fileURLToPath(import.meta.url)), "../../fwmd/test");
const dir = join(fwmdTest, "fwmd-fixtures");
const gaps = JSON.parse(readFileSync(join(fwmdTest, "fwmd-conformance-gaps.json"), "utf8")) as {
  render: Record<string, { reason: string; actual: string }>;
};
const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, "expected.html")));

// Normalised as the standard's own runner does (conformance/normalize.py), so attribute order and whitespace do not count.
const drawn = (name: string) =>
  normalizeHtml(
    renderGuideBlocks(
      parse(readFileSync(join(dir, name, "input.md"), "utf8"), { tableStyles: GDR_TABLE_STYLES }),
    )
      .filter((h) => h !== undefined)
      .join(""),
  );

describe("the preview's HTML equals the standard's expected.html", () => {
  it("covers every level", () => {
    for (const level of ["l0", "l1", "l2", "l3"])
      expect(
        names.some((n) => n.startsWith(`${level}-`)),
        level,
      ).toBe(true);
  });
  for (const name of names) {
    const want = readFileSync(join(dir, name, "expected.html"), "utf8");
    const gap = gaps.render[name];
    if (gap !== undefined)
      it(`${name}: known gap (${gap.reason})`, () => {
        expect(
          drawn(name),
          "this gap now passes: remove it from fwmd-conformance-gaps.json",
        ).not.toBe(want);
        // A gap that turns into a different wrong answer fails too: the answer is pinned.
        expect(drawn(name)).toBe(gap.actual);
      });
    else it(name, () => expect(drawn(name)).toBe(want));
  }
  it("names no gap for a fixture that is not there", () => {
    for (const n of Object.keys(gaps.render)) expect(names, n).toContain(n);
  });
});

describe("what vern adds around the plugin", () => {
  const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
  it("keeps raw HTML as text (html: false)", () => {
    const html = renderGuideBlocks(
      parse(`${FM}<b>x</b> and <script>alert(1)</script> [y]{lang=seh}\n`),
    );
    const all = html.join("");
    expect(all).not.toContain("<script");
    expect(all).not.toContain("<b>");
    expect(all).toContain("&lt;script&gt;");
  });
  it("numbers examples over the whole document, not per block", () => {
    const g = (id: string) => `\`\`\`{.gloss #${id}}\n\\tx a\n\\ft b\n\`\`\`\n\n`;
    const html = renderGuideBlocks(parse(`${FM}${g("one")}text\n\n${g("two")}`));
    expect(html.join("")).toContain('<span class="example-number">(2)</span>');
  });
  it("gives a tag the Guide does not declare the project's font and direction; the Guide's own entry wins", () => {
    const doc = parse(
      "---\nfwmd: 1\nvernacular: seh\nanalysis: en\nwriting-systems:\n  seh:\n    font: Charis SIL\n---\n\n[x]{lang=ar} [y]{lang=seh}\n",
    );
    const html = renderGuideBlocks(doc, {
      ar: { font: "Scheherazade New", direction: "rtl" },
      seh: { font: "Other" },
    }).join("");
    expect(html).toContain('lang="ar" dir="rtl" style="font-family: \'Scheherazade New\'"');
    expect(html).toContain("Charis SIL");
    expect(html).not.toContain("Other");
  });
});
