// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { checkInterlinears, parse, parseGuideExport, readGuide } from "@vern/fwmd";
import { afterEach, describe, expect, it } from "vitest";
import { GuideView } from "./GuideView.tsx";
import type { GuideQueryResult } from "./protocol.ts";
import { sampleGuide } from "./sampleGuide.ts";

afterEach(cleanup);

const tableStyles = { header: "GDR Table Header", row: "GDR Table Row" };
const view = (text = sampleGuide) => render(<GuideView document={parse(text, { tableStyles })} />);

describe("GuideView", () => {
  it("has a Run checks button only where the host passes one (#270)", async () => {
    view();
    expect(screen.queryByRole("button", { name: "Run checks" })).toBeNull();
    cleanup();
    let calls = 0;
    const results = [{ state: "ran" }, { state: "no-project" }];
    render(
      <GuideView
        document={parse(sampleGuide, { tableStyles })}
        onRunChecks={async () => results[calls++] ?? { state: "ran" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run checks" }));
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Run checks" }));
    expect((await screen.findByRole("status")).textContent).toContain("Open a FieldWorks project");
  });

  it("renders headings and text", () => {
    view();
    expect(screen.getByRole("heading", { name: "GDR-7 Plural prefix" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "How it works" })).toBeTruthy();
  });

  it("gives each run its writing system's language, direction and font", () => {
    const { container } = view();
    const ar = container.querySelector('[lang="ar"]') as HTMLElement;
    expect(ar.textContent).toBe("كتاب".normalize("NFD"));
    expect(ar.getAttribute("lang")).toBe("ar");
    expect(ar.getAttribute("dir")).toBe("rtl");
    expect(ar.style.fontFamily).toContain("Scheherazade New");
    const v = container.querySelector('span[lang="qaa"]') as HTMLElement;
    expect(v.getAttribute("lang")).toBe("qaa");
    expect(v.style.fontFamily).toContain("Doulos SIL");
  });

  it("draws a lang div with its language and direction, and an explicit dir beats the front matter (FWMD R-L1-1, R-L1-9)", () => {
    const text = `---\nfwmd: 1\nvernacular: "qaa"\nwriting-systems:\n  ar:\n    font: "Scheherazade New"\n    direction: ltr\n---\n\n::: {lang=ar dir=rtl}\n\nنص\n\n:::\n\n[x]{lang=ar}\n`;
    const { container } = view(text);
    const div = container.querySelector("div[lang]") as HTMLElement;
    expect(div.getAttribute("lang")).toBe("ar");
    expect(div.getAttribute("dir")).toBe("rtl");
    // A span with no dir takes the front matter's direction.
    const spans = [...container.querySelectorAll('span[lang="ar"]')] as HTMLElement[];
    expect(spans.at(-1)?.getAttribute("dir")).toBe("ltr");
  });

  it("gives unmarked text no language: no lang attribute (FWMD L1)", () => {
    const { container } = view("---\nfwmd: 1\n---\n\nplain words\n");
    expect(container.querySelector("[lang]")).toBeNull();
  });

  it("renders the interlinear as aligned columns with the translation", () => {
    const { container } = view();
    const il = container.querySelector("table.gloss") as HTMLElement;
    const word = il.querySelectorAll("tr.tx td");
    const gloss = il.querySelectorAll("tr.ge td");
    expect([...word].map((c) => c.textContent)).toEqual(["bakhanhun", "bamoso"]);
    expect([...gloss].map((c) => c.textContent)).toEqual(["PL-", "house-", "LOC", "PL-", "child"]);
    expect(within(il).getByText(/in the houses, the children/)).toBeTruthy();
    expect(container.querySelector("pre.gloss-invalid")).toBeNull();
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
    const table = document.querySelector("table:not(.gloss)") as HTMLElement;
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Form", "Gloss"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
  });

  it("shows a misaligned gloss as written, invalid", () => {
    const { container } = view("```{.gloss}\n\\tx-qaa  a b\n\\mb-qaa  a\n\\ge-en   x y\n```\n");
    expect(container.querySelector("pre.gloss-invalid")?.textContent).toContain("\\tx-qaa");
    expect(container.querySelector("table.gloss")).toBeNull();
  });

  it("renders a javascript: link as text with no href, and keeps an https link", () => {
    const { container } = view("[x](javascript:alert(1)) and [y](https://example.org/a)\n");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.org/a"]);
    expect(container.textContent).toContain("x");
  });

  it("strips quotes from a font name taken from the front matter", () => {
    const text = `---\nfwmd: 1\nvernacular: "qaa"\nanalysis: "en"\nwriting-systems:\n  en:\n    font: 'Bad"; color: red'\n---\n\n[hi]{.a}\n`;
    const { container } = view(text);
    const run = container.querySelector('span[lang="en"]') as HTMLElement;
    expect(run.style.color).toBe("");
  });

  describe("engine checks", () => {
    const text = `\`\`\`{.gloss}
\\tx-qaa  bakhanhun bamoso
\\mb-qaa  ba-khanhu-n ba-moso
\\ge-en   PL-house-LOC PL-child
\`\`\`

\`\`\`motif-query
id: q
run: motif query forms --where kind=plural
\`\`\`

\`\`\`motif-claim
id: c
words: q
expect: kind=plural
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
      const il = document.querySelector("table.gloss") as HTMLElement;
      const aside = screen.getByLabelText("Engine check");
      expect(il.contains(aside)).toBe(false);
      expect(aside.getAttribute("data-source")).toBe("engine");
      expect(aside.textContent).toContain("vern.guide.interlinear-not-parsing");
      expect(aside.textContent).toContain("vern.guide.interlinear-analysis-differs");
      expect(aside.textContent).toContain("not Guide text");
      expect(aside.textContent).toContain("vern check");
      expect(il.querySelectorAll("tr.tx td[data-check]")).toHaveLength(2);
      expect(
        [...il.querySelectorAll("tr.tx td[data-check]")].map((e) => e.getAttribute("data-check")),
      ).toEqual(["not-parsing", "morphemes-differ"]);
    });

    it("says why a claim block is not run; a query block is run by the host, so it has no such note", async () => {
      const c = await checks();
      render(<GuideView document={parse(text, { tableStyles })} checks={c} />);
      const note = screen.getByLabelText("Not run in Vern");
      expect(note.textContent).toContain("corpus");
      expect(
        screen
          .getAllByLabelText("Not run in Vern")
          .map((n) => n.closest("[data-block]")?.getAttribute("data-block")),
      ).toEqual(["2"]);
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
      expect(screen.getByLabelText("Engine check").textContent).toContain("not run yet");
    });
  });

  it("renders a tier with no tag in the Guide's vernacular", () => {
    const { container } = view(
      "---\nfwmd: 1\nvernacular: qaa\nanalysis: en\n---\n\n```{.gloss}\n\\tx  ab cd\n\\mb  a-b c-d\n\\ge  x-y z-w\n```\n",
    );
    const il = container.querySelector("table.gloss") as HTMLElement;
    expect([...il.querySelectorAll("tr.tx td")].map((c) => c.textContent)).toEqual(["ab", "cd"]);
    expect(il.querySelector("tr.tx td")?.getAttribute("lang")).toBe("qaa");
  });

  it("a link to FieldWorks data jumps to the section that carries its guid", () => {
    const guid = "7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
    const doc = parseGuideExport(
      `---\nfwmd: 1\nrecord: /lists/GDR/GDR-1\nguid: ${guid}\n---\n\n::: {field=title}\nOne\n:::\n`,
    );
    const link = parse(
      `---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nSee [One](/grammar/One){.name guid=${guid}}.\n`,
      { tableStyles },
    );
    const { container } = render(
      <>
        <GuideView document={link} />
        <GuideView document={doc} />
      </>,
    );
    const href = container.querySelector("a[data-guid]")?.getAttribute("href");
    expect(href).toBe(`#guid-${guid}`);
    // The jump lands on the section's own anchor.
    expect(
      container.querySelector(`[id="${(href ?? "").slice(1)}"]`)?.getAttribute("data-block"),
    ).not.toBeNull();
  });

  it("gives a section heading its guid as an anchor", () => {
    const doc = parseGuideExport(
      "---\nfwmd: 1\nrecord: /lists/GDR/GDR-1\nguid: abc-1\n---\n\n::: {field=title}\nOne\n:::\n",
    );
    const { container } = render(<GuideView document={doc} />);
    expect(container.querySelector("[data-block]")?.id).toBe("guid-abc-1");
  });
});

describe("GuideView live query results (#14)", () => {
  const text = `---\nfwmd: 1\n---\n\nSome text.\n\n\`\`\`motif-query\nid: q\nrun: motif query words --where AV\n\`\`\`\n`;
  const doc = parse(text, { tableStyles });
  const counts = { confirmed: 1, maybe: 1, undecided: 1, no: 4 };
  const done: GuideQueryResult = {
    block: 1,
    query: "AV",
    state: "done",
    project: "/p.fwdata",
    counts,
    hitsOmitted: 3,
    files: 2,
    wordforms: 7,
    truncated: 0,
    readErrors: 0,
    hits: [
      {
        wordform: "bamoso",
        answer: "confirmed",
        occurrences: 2,
        first: { path: "a.md", line: 4, column: 0, start: 0, end: 6 },
      },
      { wordform: "bahanu", answer: "maybe", reason: "confirm.incomplete", occurrences: 1 },
      { wordform: "ka", answer: "undecided", reason: "fake.no-analysis", occurrences: 1 },
    ],
  };
  const show = (q: GuideQueryResult) => render(<GuideView document={doc} queries={[q]} />);

  it("shows nothing without results", () => {
    render(<GuideView document={doc} />);
    expect(screen.queryByLabelText("Query result")).toBeNull();
  });

  it("lists confirmed, maybe, undecided and no, apart from the Guide text and the definition card", () => {
    show(done);
    const aside = screen.getByLabelText("Query result");
    const card = screen.getByLabelText("Query definition");
    expect(card.contains(aside)).toBe(false);
    expect(aside.getAttribute("data-source")).toBe("engine");
    expect(aside.getAttribute("data-state")).toBe("done");
    expect(aside.textContent).toContain("read only, not Guide text");
    expect(aside.textContent).toContain("1 use it, 1 maybe, 1 undecided, 4 no");
    expect(aside.textContent).toContain("7 distinct words of 2 file(s)");
    const rows = [...aside.querySelectorAll("tbody tr")].map((r) => [
      r.getAttribute("data-answer"),
      r.textContent,
    ]);
    expect(rows).toEqual([
      ["confirmed", "bamosouses it2 (a.md:5)"],
      ["maybe", "bahanumaybe (the parse did not finish)1"],
      ["undecided", "kaundecided (fake.no-analysis)1"],
    ]);
    expect(aside.textContent).toContain("3 more word(s) not listed");
  });

  it("says which keys of the block vern ignored", () => {
    show({ ...done, ignored: ["expect", "sort"] });
    expect(screen.getByLabelText("Query result").textContent).toContain(
      "Ignored in Vern: expect, sort",
    );
  });

  it("says plainly when no word matched", () => {
    show({
      ...done,
      hits: [],
      hitsOmitted: 0,
      counts: { ...counts, confirmed: 0, maybe: 0, undecided: 0 },
    });
    expect(screen.getByLabelText("Query result").textContent).toContain("No word matched.");
  });

  it("shows a refused query as an alert with the build's message", () => {
    show({
      block: 1,
      state: "refused",
      code: "query_refused",
      message: "the screen refused the query (mark.stale-id)",
    });
    const aside = screen.getByLabelText("Query result");
    expect(aside.getAttribute("data-state")).toBe("refused");
    expect(within(aside).getByRole("alert").textContent).toContain("mark.stale-id");
  });

  it("shows a query vern cannot run as an error, never a silent skip", () => {
    show({
      block: 1,
      state: "error",
      code: "unsupported_query",
      message: "vern cannot run --group: only --where is supported",
    });
    const aside = screen.getByLabelText("Query result");
    expect(aside.getAttribute("data-state")).toBe("error");
    expect(within(aside).getByRole("alert").textContent).toContain("Cannot run this query");
    expect(aside.textContent).toContain("--group");
  });

  it.each([
    ["no-project", "No FieldWorks project is open"],
    ["no-grammar", "No Vern project has this Guide's language"],
    ["engine-not-loaded", "Run checks"],
  ] as const)("says why a %s query was not run", (reason, words) => {
    show({ block: 1, state: "not-loaded", reason });
    expect(screen.getByLabelText("Query result").textContent).toContain(words);
  });

  it("shows a skipped query's reason", () => {
    show({ block: 1, state: "skipped", message: "Only the first 8 queries of a Guide are run." });
    expect(screen.getByLabelText("Query result").textContent).toContain("Only the first 8");
  });

  it("puts the result under its own block only", () => {
    const { container } = show({ ...done, block: 0 });
    expect(container.querySelector('[data-block="1"] [aria-label="Query result"]')).toBeNull();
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

describe("what the reader could not read (#246)", () => {
  const section = (discussion: string) =>
    [
      "---",
      "fwmd: 1",
      'record: "/lists/GDR/GDR-1"',
      "guid: 00000000-0000-0000-0000-000000000001",
      'parent: ""',
      "position: 1",
      "---",
      "",
      "::: {field=title}",
      "One",
      ":::",
      "",
      "::: {field=discussion}",
      discussion,
      ":::",
      "",
    ].join("\n");
  const fence = ["```motif-query", "id: q1", "title: Forms", "run: motif query words", "```"].join(
    "\n",
  );
  const wrapped = (open: string) => `${open}\n${fence}\n:::`;

  it("shows the query card of a block an old export wrapped in an empty custom-style div", () => {
    render(<GuideView document={parseGuideExport(section(wrapped('::: {custom-style=""}')))} />);
    expect(screen.getAllByLabelText("Query definition")).toHaveLength(1);
    expect(screen.queryByLabelText("Could not be read")).toBeNull();
  });

  it("says so, with the first problem and its line, when the reader left something out", () => {
    const text = section(wrapped('::: {custom-style="Note"}'));
    render(<GuideView document={readGuide(text).document} />);
    const note = screen.getByLabelText("Could not be read");
    expect(note.textContent).toContain("1 problem in this file");
    expect(note.textContent).toContain("A block marker inside a styled div must be escaped");
    // The line is the export's own (1-based), not the converted text's.
    const line = text.split("\n").indexOf("```motif-query") + 1;
    expect(note.textContent).toContain(`(line ${line})`);
  });

  it("is not shown for a Guide the reader read whole", () => {
    view();
    expect(screen.queryByLabelText("Could not be read")).toBeNull();
  });

  it("also says so for text an export has and the reader does not show, and for a working copy's errors", () => {
    const text = `${section("Body.")}\nA stray line.\n`;
    const { container } = render(<GuideView document={readGuide(text).document} />);
    const note = container.querySelector('[aria-label="Could not be read"]');
    expect(note?.textContent).toContain("1 problem in this file");
    expect(note?.textContent).toContain("Text between the fields of /lists/GDR/GDR-1 is not shown");
    cleanup();
    render(<GuideView document={parse('::: {custom-style="Note"}\n```\nx\n```\n:::\n')} />);
    expect(screen.getByLabelText("Could not be read").textContent).toContain("(line ");
  });
});
