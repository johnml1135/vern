// @vitest-environment happy-dom

import { cleanup, render, screen, within } from "@testing-library/react";
import { parse } from "@vern/fwmd";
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
});
