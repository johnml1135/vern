// @vitest-environment happy-dom

import { cleanup, render, screen, within } from "@testing-library/react";
import { checkInterlinears, parse, parseGuideExport } from "@vern/fwmd";
import { afterEach, describe, expect, it } from "vitest";
import { GuideView } from "./GuideView.tsx";
import { sampleGuide } from "./sampleGuide.ts";

afterEach(cleanup);

const tableStyles = { header: "GDR Table Header", row: "GDR Table Row" };
const view = (text = sampleGuide) => render(<GuideView document={parse(text, { tableStyles })} />);

describe("GuideView", () => {
  it("renders headings and text", () => {
    view();
    expect(screen.getByRole("heading", { name: "GDR-7 Plural prefix" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "How it works" })).toBeTruthy();
  });

  it("gives each run its writing system's language, direction and font", () => {
    const { container } = view();
    const ar = container.querySelector('[data-ws="ar"]') as HTMLElement;
    expect(ar.textContent).toBe("كتاب".normalize("NFD"));
    expect(ar.getAttribute("lang")).toBe("ar");
    expect(ar.getAttribute("dir")).toBe("rtl");
    expect(ar.style.fontFamily).toContain("Scheherazade New");
    const v = container.querySelector('[data-ws="qaa"]') as HTMLElement;
    expect(v.getAttribute("lang")).toBe("qaa");
    expect(v.style.fontFamily).toContain("Doulos SIL");
  });

  it("renders the interlinear as aligned columns with the translation", () => {
    view();
    const il = screen.getByLabelText("Interlinear gloss");
    const word = il.querySelectorAll('[data-line="word"]');
    const gloss = il.querySelectorAll('[data-line="gloss"]');
    expect([...word].map((c) => c.textContent)).toEqual(["bakhanhun", "bamoso"]);
    expect([...gloss].map((c) => c.textContent)).toEqual(["PL-house-LOC", "PL-child"]);
    expect(within(il).getByText("in the houses, the children")).toBeTruthy();
    expect(il.getAttribute("data-misaligned")).toBeNull();
  });

  it("renders query and claim blocks as read-only definition cards", () => {
    const { container } = view();
    const query = screen.getByLabelText("Query definition");
    expect(within(query).getByText("Plural forms")).toBeTruthy();
    expect(within(query).getByText("motif query forms --where kind=plural").tagName).toBe("CODE");
    expect(screen.getByLabelText("Claim definition").textContent).toContain(
      "Every plural noun starts with ba-.",
    );
    expect(container.querySelectorAll("input, button, textarea")).toHaveLength(0);
  });

  it("renders tables with a header row", () => {
    view();
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Form", "Gloss"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
  });

  it("marks a misaligned interlinear", () => {
    view("::: {.interlinear}\nword: a b\nmorphemes: a\ngloss: x y\n:::\n");
    expect(screen.getByLabelText("Interlinear gloss").getAttribute("data-misaligned")).toBe("true");
  });

  it("renders a javascript: link as text with no href, and keeps an https link", () => {
    const { container } = view("[x](javascript:alert(1)) and [y](https://example.org/a)\n");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.org/a"]);
    expect(container.textContent).toContain("x");
  });

  it("strips quotes from a font name taken from the front matter", () => {
    const text = `---\nfwmd: 1\nanalysis: "en"\nvernacular: "qaa"\nwritingSystems:\n  en:\n    lang: "en"\n    dir: "ltr"\n    font: 'Bad"; color: red'\n---\n\nhi\n`;
    const { container } = view(text);
    const run = container.querySelector('[data-ws="en"]') as HTMLElement;
    expect(run.style.color).toBe("");
  });

  describe("engine checks", () => {
    const text = `::: {.interlinear}
word: [bakhanhun bamoso]{.v}
morphemes: [ba-khanhu-n ba-moso]{.v}
gloss: PL-house-LOC PL-child
:::

\`\`\`motif-query
id: q
run: motif query forms --where kind=plural
\`\`\`
`;
    const morph = (form: string, gloss: string) => ({ form, headword: form, gloss });
    const checks = async () =>
      checkInterlinears(parse(text, { tableStyles }), {
        analyze: async (w) => ({
          ok: true,
          value:
            w === "bamoso"
              ? {
                  status: "ok",
                  capped: false,
                  analyses: [{ morphs: [morph("ba", "PL"), morph("mosu", "child")] }],
                }
              : { status: "no-parse", capped: false, analyses: [] },
        }),
      });

    it("shows nothing extra without checks", () => {
      view(text);
      expect(screen.queryByLabelText("Engine check")).toBeNull();
    });

    it("puts the result in a labelled aside outside the Guide text, with Motif's codes", async () => {
      const c = await checks();
      render(<GuideView document={parse(text, { tableStyles })} checks={c} />);
      const il = screen.getByLabelText("Interlinear gloss");
      const aside = screen.getByLabelText("Engine check");
      expect(il.contains(aside)).toBe(false);
      expect(aside.getAttribute("data-source")).toBe("engine");
      expect(aside.textContent).toContain("vern.guide.interlinear-not-parsing");
      expect(aside.textContent).toContain("vern.guide.interlinear-analysis-differs");
      expect(aside.textContent).toContain("not Guide text");
      expect(aside.textContent).toContain("vern check");
      expect(il.querySelectorAll('[data-line="check"]')).toHaveLength(2);
      expect(
        [...il.querySelectorAll('[data-line="check"]')].map((e) => e.getAttribute("data-status")),
      ).toEqual(["not-parsing", "morphemes-differ"]);
    });

    it("says why a query block is not run", async () => {
      const c = await checks();
      render(<GuideView document={parse(text, { tableStyles })} checks={c} />);
      const note = screen.getByLabelText("Not run in Vern");
      expect(note.textContent).toContain("corpus");
    });

    it("shows the cap note and the no-project state", async () => {
      const c = await checkInterlinears(parse(text, { tableStyles }), {
        unavailable: "no-project",
      });
      render(
        <GuideView
          document={parse(text, { tableStyles })}
          checks={{ ...c, note: "Only the first 1 distinct words were analyzed." }}
        />,
      );
      expect(screen.getByLabelText("Engine check note").textContent).toContain("first 1");
      expect(screen.getByLabelText("Engine check").textContent).toContain("no project");
    });

    it("says when the engine is not loaded", async () => {
      const c = await checkInterlinears(parse(text, { tableStyles }), {
        unavailable: "engine-not-loaded",
      });
      render(<GuideView document={parse(text, { tableStyles })} checks={c} />);
      expect(screen.getByLabelText("Engine check").textContent).toContain("engine not loaded");
    });
  });

  it("renders an interlinear whose labels are capitalised", () => {
    const text =
      "---\nfwmd: 1\n---\n\n::: {.interlinear}\nWord: ab cd\nMorphemes: a-b c-d\nGloss: x-y z-w\n:::\n";
    view(text);
    const il = screen.getByLabelText("Interlinear gloss");
    expect([...il.querySelectorAll('[data-line="word"]')].map((c) => c.textContent)).toEqual([
      "ab",
      "cd",
    ]);
  });

  it("gives a section heading its guid as an anchor", () => {
    const doc = parseGuideExport(
      "---\nfwmd: 1\nrecord: /lists/GDR/GDR-1\nguid: abc-1\n---\n\n::: {field=title}\nOne\n:::\n",
    );
    const { container } = render(<GuideView document={doc} />);
    expect(container.querySelector("h1")?.id).toBe("guid-abc-1");
  });
});

describe("GuideView FieldWorks references", () => {
  const guid = "70000000-0000-0000-0000-000000000001";
  const doc = parse(`See [the text](/objects/${guid}){.name guid=${guid}}.\n`);
  const references = {
    [guid]: {
      guid,
      kind: "text" as const,
      source: "First text, paragraph 1",
      paragraphs: [{ runs: [{ ws: "xx", text: "ba memba" }] }],
      omitted: 2,
    },
  };

  it("shows the linked FieldWorks text after its block, read only and with its source", () => {
    render(<GuideView document={doc} references={references} />);
    const fw = screen.getByLabelText("FieldWorks text");
    expect(fw.getAttribute("data-source")).toBe("fieldworks");
    expect(within(fw).getByText("First text, paragraph 1")).toBeTruthy();
    expect(within(fw).getByText("ba memba")).toBeTruthy();
    expect(within(fw).getByText(/read only\. Changes go through Motif/)).toBeTruthy();
    expect(within(fw).getByText("2 more paragraph(s) not shown")).toBeTruthy();
    expect(fw.querySelector("[contenteditable], input, textarea")).toBeNull();
  });

  it("shows nothing for a link that is not a FieldWorks text", () => {
    render(<GuideView document={doc} references={{}} />);
    expect(screen.queryByLabelText("FieldWorks text")).toBeNull();
  });
});
