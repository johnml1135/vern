// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LexiconSearchRow, WorkspaceOutcome } from "@vern/engine";
import { ADDED_STEMS_NOTE } from "@vern/engine/added-stems-note";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntryChoice, MorphemeSearchReply, SearchState } from "./protocol.ts";
import css from "./SearchView.css?inline";
import { SearchView } from "./SearchView.tsx";
import { membaca } from "./sample.ts";

afterEach(cleanup);

const occ = (line: number, start = line * 10) => ({
  path: "notes/a.txt",
  line,
  column: 0,
  start,
  end: start + 7,
});
const outcome: WorkspaceOutcome = {
  hits: [
    {
      wordform: "membaca",
      answer: "confirmed",
      analyses: membaca.analyses,
      occurrences: [occ(0), occ(4)],
      occurrenceCount: 9,
      perFile: { "notes/a.txt": 9 },
    },
    {
      wordform: "bacaan",
      answer: "maybe",
      analyses: [],
      occurrences: [occ(2)],
      occurrenceCount: 1,
      perFile: { "notes/a.txt": 1 },
    },
    {
      wordform: "baca",
      answer: "undecided",
      reason: "confirm.stopped",
      analyses: [],
      occurrences: [],
      occurrenceCount: 0,
      perFile: {},
    },
  ],
  counts: { confirmed: 1, maybe: 1, undecided: 1, no: 4 },
  deadlineSettled: 0,
  files: 3,
  skipped: ["x.bin"],
  readErrors: [],
  problemFiles: [],
  wordforms: 7,
  truncated: 0,
  resolved: [{ token: "read", kind: "gloss", entries: 1, msas: 2 }],
  omitted: { files: 0, oversize: 0, overTotal: 0 },
  coverage: { words: { searched: 7, total: 7 }, files: { searched: 3, total: 4 } },
  tokens: { confirmed: 9, maybe: 1, undecided: 0, no: 0 },
  confirm: { survivors: 3, parsed: 3, stopped: false },
};
const view = (state: Partial<SearchState>, extra = {}) => {
  const props = {
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onScope: vi.fn(),
    onOpen: vi.fn(),
    onExport: vi.fn(),
    onTrace: vi.fn(),
    onEntries: vi.fn(async (): Promise<EntryChoice[] | null> => []),
    onMorphemes: vi.fn(
      async (): Promise<MorphemeSearchReply> => ({
        kind: "ok",
        outcome: {
          rows: [],
          totalMatched: 0,
          didYouMean: null,
          counts: { kind: {}, category: {}, slot: {} },
        },
      }),
    ),
    ...extra,
  };
  render(<SearchView state={{ query: "", status: "idle", ...state }} {...props} />);
  return props;
};

describe("SearchView", () => {
  it("runs the typed query on Search and not when it is empty", () => {
    const p = view({});
    const button = screen.getByRole("button", { name: "Search" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "AV | root.class:Verb" } });
    fireEvent.click(button);
    expect(p.onRun).toHaveBeenCalledWith("AV | root.class:Verb");
  });

  it("shows Cancel while running and calls onCancel", () => {
    const p = view({ status: "running", query: "AV" });
    expect(screen.getByRole("status").textContent).toContain("Searching");
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onCancel).toHaveBeenCalled();
  });

  it("says a search was cancelled", () => {
    view({ status: "cancelled" });
    expect(screen.getByRole("status").textContent).toBe("Search cancelled.");
  });

  it("leads the headline with what was searched of what there was, then the words and tokens of each answer", () => {
    // The fixture read 3 of 4 files (one has no reader) and stopped one word before its parse.
    view({ status: "done", outcome });
    expect(screen.getByRole("status").textContent).toBe(
      "Partial: searched 7 of 7 words in 3 of 4 files. 1 confirmed (9 tokens) · 1 maybe (1 token) · 1 undecided (0 tokens) in at least 1 file with hits",
    );
    cleanup();
    view({
      status: "done",
      outcome: {
        ...outcome,
        counts: { ...outcome.counts, undecided: 0 },
        hits: outcome.hits.filter((h) => h.answer !== "undecided"),
        coverage: { words: { searched: 7, total: 7 }, files: { searched: 4, total: 4 } },
        skipped: [],
      },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Searched 7 of 7 words in 4 of 4 files. 1 confirmed (9 tokens) · 1 maybe (1 token) in at least 1 file with hits",
    );
  });

  it("a cut by the wordform limit is in the headline, not only in a note", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        truncated: 10_000,
        coverage: {
          words: { searched: 20_000, total: 30_188 },
          files: { searched: 450, total: 450 },
        },
      },
    });
    expect(screen.getByRole("status").textContent).toMatch(
      /^Partial: searched 20,000 of 30,188 words in 450 of 450 files\./,
    );
    expect(screen.getByText(/10188 words \(10000 occurrences\) were not searched/)).toBeTruthy();
  });

  it("shows how many survivors are parsed while it runs, and that Cancel keeps them", () => {
    view({
      status: "running",
      query: "AV",
      progress: {
        files: 40,
        wordforms: 900,
        screened: 900,
        confirmed: 3,
        maybe: 400,
        confirming: { done: 312, total: 700 },
      },
    });
    expect(
      screen.getByText(/Parsing the words the screen could not rule out: 312 of 700/),
    ).toBeTruthy();
    expect(screen.getByText(/Cancel now keeps what is parsed/)).toBeTruthy();
  });

  it("says plainly which words were left unparsed by a stop", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        confirm: { survivors: 700, parsed: 312, stopped: true },
        hits: [
          { ...(outcome.hits[1] as (typeof outcome.hits)[number]), reason: "confirm.stopped" },
        ],
      },
    });
    expect(screen.getByRole("status").textContent).toContain(
      "Stopped: 312 of 700 words were parsed",
    );
    expect(screen.getByText(/1 words were not parsed, so they stay Maybe/)).toBeTruthy();
  });

  it("while it runs, shows the hits so far and says the list is cut to the first ones (M1, S2)", () => {
    view({
      status: "running",
      query: "AV",
      outcome: {
        ...outcome,
        counts: { confirmed: 600, maybe: 100, undecided: 0, no: 5 },
      },
      partial: true,
    });
    expect(screen.getAllByText("membaca").length).toBeGreaterThan(0);
    expect(screen.getByText(/Listing the first 3 words while the search runs/)).toBeTruthy();
    cleanup();
    view({ status: "done", outcome });
    expect(screen.queryByText(/Listing the first/)).toBeNull();
  });

  it("copies the hits as TSV and saves them as CSV", () => {
    const p = view({ status: "done", outcome });
    fireEvent.click(screen.getByRole("button", { name: "Copy as TSV" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as CSV" }));
    expect(p.onExport.mock.calls).toEqual([["copy-tsv"], ["save-csv"]]);
    cleanup();
    view({ status: "running", outcome, query: "AV" });
    expect(screen.queryByRole("button", { name: "Copy as TSV" })).toBeNull();
  });

  it("filters hits with Confirmed, Maybe and Undecided chips that carry counts", () => {
    view({ status: "done", outcome });
    const confirmed = screen.getByRole("button", { name: "Confirmed 1" });
    const maybe = screen.getByRole("button", { name: "Maybe 1" });
    expect(screen.getByRole("button", { name: "Undecided 1" })).toBeTruthy();
    expect(confirmed.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("bacaan")).toBeTruthy();
    fireEvent.click(maybe);
    expect(maybe.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("bacaan")).toBeNull();
    expect(screen.getAllByText("membaca").length).toBeGreaterThan(0);
    fireEvent.click(confirmed);
    expect(screen.queryByText("membaca")).toBeNull();
  });

  it("groups hits by file as expandable treeitems with child hits; Enter on a hit opens its place", () => {
    const p = view({ status: "done", outcome });
    const tree = within(screen.getByRole("tree", { name: "Results" }));
    const file = tree.getByRole("treeitem", { name: /notes\/a\.txt/ });
    expect(file.getAttribute("aria-expanded")).toBe("true");
    expect(file.getAttribute("aria-level")).toBe("1");
    expect(file.getAttribute("title")).toBe("notes/a.txt");
    expect(within(file).getByText("3")).toBeTruthy();
    const rows = tree.getAllByRole("treeitem");
    expect(rows.map((r) => r.getAttribute("aria-level"))).toEqual(["1", "2", "2", "2", "1", "2"]);
    expect(rows.slice(1, 4).map((r) => r.textContent)).toEqual([
      expect.stringContaining("membaca"),
      expect.stringContaining("bacaan"),
      expect.stringContaining("membaca"),
    ]);
    expect(rows[1]?.querySelector("mark")?.textContent).toBe("membaca");
    expect(rows.filter((r) => r.querySelector("button"))).toEqual([]);
    fireEvent.keyDown(rows[3] as HTMLElement, { key: "Enter" });
    expect(p.onOpen).toHaveBeenCalledWith(occ(4));
    fireEvent.click(rows[2] as HTMLElement);
    expect(p.onOpen).toHaveBeenCalledWith(occ(2));
    expect(within(rows[1] as HTMLElement).getByText(/meN \(AV\) \+ baca \(read\)/)).toBeTruthy();
    expect(screen.getByText(/\+7 more/)).toBeTruthy();
    // The hit without a place is a leaf that opens nothing.
    fireEvent.click(rows[5] as HTMLElement);
    expect(p.onOpen).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(file, { key: "ArrowLeft" });
    expect(file.getAttribute("aria-expanded")).toBe("false");
    expect(tree.getAllByRole("treeitem")).toHaveLength(3);
    fireEvent.keyDown(file, { key: "ArrowRight" });
    expect(tree.getAllByRole("treeitem")).toHaveLength(6);
  });

  it("walks the tree with arrow keys and has a single tab stop", () => {
    view({ status: "done", outcome });
    const items = screen.getAllByRole("treeitem");
    expect(items.filter((i) => i.getAttribute("tabindex") === "0")).toHaveLength(1);
    (items[0] as HTMLElement).focus();
    fireEvent.keyDown(items[0] as HTMLElement, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
  });

  it("lists a hit with no place under its own heading and shows its reason", () => {
    view({ status: "done", outcome });
    expect(screen.getByText("not parsed: the search was stopped first")).toBeTruthy();
    expect(screen.getByRole("treeitem", { name: /No location/ }).getAttribute("title")).toBe(
      "No location",
    );
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain("No (4)");
    expect(screen.getByText("gloss read: 2 analyses in 1 entry")).toBeTruthy();
  });

  it("has no horizontal overflow rules missing: long paths and words wrap", () => {
    expect(css).toMatch(/overflow-x:\s*hidden/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/min-width:\s*0/);
    expect(css).not.toMatch(/white-space:\s*nowrap(?![^}]*text-overflow)/);
  });

  it("keeps the found word readable and cuts the analysis first in narrow sidebars (#586)", () => {
    const labelBlock = css.match(/\.vern-search\s+\.vern-tree-label\s*\{([^}]*)\}/)?.[1] ?? "";
    const cappedLabelBlock =
      css.match(
        /\.vern-search\s+\.vern-tree-row:has\(\.vern-tree-description:not\(:empty\)\)\s*>\s*\.vern-tree-label\s*\{([^}]*)\}/,
      )?.[1] ?? "";
    const descBlock = css.match(/\.vern-search\s+\.vern-tree-description\s*\{([^}]*)\}/)?.[1] ?? "";
    const emptyDescBlock =
      css.match(/\.vern-search\s+\.vern-tree-description:empty\s*\{([^}]*)\}/)?.[1] ?? "";
    const iconBlock =
      css.match(/\.vern-search\s+\.vern-tree-row\s*>\s*\.codicon\s*\{([^}]*)\}/)?.[1] ?? "";
    const badgeBlock = css.match(/\.vern-search\s+\.vern-badge\s*\{([^}]*)\}/)?.[1] ?? "";

    // Scoped to .vern-search so RootFinderView keeps its layout (#586).
    // Word keeps its natural width (flex-grow: 0, basis: auto) and caps at 70% only beside a non-empty description.
    expect(labelBlock).toMatch(/flex:\s*0\s+1\s+auto/);
    expect(labelBlock).toMatch(/overflow:\s*hidden/);
    expect(labelBlock).toMatch(/text-overflow:\s*ellipsis/);
    expect(cappedLabelBlock).toMatch(/max-width:\s*70%/);
    // Analysis has flex-basis 0 so it absorbs all overflow and truncates before the word does.
    expect(descBlock).toMatch(/flex:\s*1\s+1\s+0/);
    expect(descBlock).toMatch(/min-width:\s*0/);
    expect(descBlock).toMatch(/overflow:\s*hidden/);
    expect(descBlock).toMatch(/text-overflow:\s*ellipsis/);
    expect(descBlock).toMatch(/white-space:\s*nowrap/);
    expect(emptyDescBlock).toMatch(/display:\s*none/);
    // Icons and count badges never shrink or clip.
    expect(iconBlock).toMatch(/flex:\s*none|flex-shrink:\s*0/);
    expect(badgeBlock).toMatch(/flex:\s*none|flex-shrink:\s*0/);
    // File group rows keep the count badge visible when long paths truncate.
    expect(css).toMatch(/\.vern-file-name\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(
      /\.vern-search\s+\.vern-tree-row\[aria-expanded\]\s*>\s*\.vern-tree-label\s*\{[^}]*display:\s*flex/,
    );
  });

  it("omits description for an untraced confirmed hit with no extra parts (#586)", () => {
    const bareHit: WorkspaceOutcome["hits"][number] = {
      wordform: "சென்றிருப்பார்களாம்",
      answer: "confirmed",
      analyses: [],
      occurrences: [occ(0)],
      occurrenceCount: 1,
      perFile: { "notes/a.txt": 1 },
    };
    view({
      status: "done",
      outcome: {
        ...outcome,
        hits: [bareHit],
        counts: { confirmed: 1, maybe: 0, undecided: 0, no: 0 },
      },
    });
    const tree = within(screen.getByRole("tree", { name: "Results" }));
    const fileRow = tree.getByRole("treeitem", { name: /notes\/a\.txt/ });
    expect(fileRow.getAttribute("title")).toBe("notes/a.txt");
    const hitRow = tree.getAllByRole("treeitem").find((r) => r.getAttribute("aria-level") === "2");
    expect(hitRow?.querySelector(".vern-tree-label")?.textContent).toContain("சென்றிருப்பார்களாம்");
    expect(hitRow?.querySelector(".vern-tree-description")).toBeNull();
  });

  it("shows both the full Tamil word and full analysis in the row hover tooltip (#586)", () => {
    const tamilHit: WorkspaceOutcome["hits"][number] = {
      wordform: "சென்றான்",
      answer: "confirmed",
      analyses: [
        {
          id: "a1",
          index: 0,
          surface: "சென்றான்",
          guessed: false,
          morphs: [
            {
              form: "செல்",
              formWs: "ta",
              headword: "செல்",
              gloss: "go",
              glossWs: "en",
              kind: "stem",
              guessed: false,
              entryId: "e1",
              formId: "f1",
              msaId: "m1",
            },
            {
              form: "த",
              formWs: "ta",
              headword: "த",
              gloss: "PST",
              glossWs: "en",
              kind: "inflectional",
              guessed: false,
              entryId: "e2",
              formId: "f2",
              msaId: "m2",
            },
            {
              form: "ஆன்",
              formWs: "ta",
              headword: "ஆன்",
              gloss: "3SG.M",
              glossWs: "en",
              kind: "inflectional",
              guessed: false,
              entryId: "e3",
              formId: "f3",
              msaId: "m3",
            },
          ],
        },
      ],
      occurrences: [occ(0)],
      occurrenceCount: 1,
      perFile: { "notes/a.txt": 1 },
    };
    view({
      status: "done",
      outcome: {
        ...outcome,
        hits: [tamilHit],
        counts: { confirmed: 1, maybe: 0, undecided: 0, no: 0 },
      },
    });
    const row = within(screen.getByRole("tree", { name: "Results" }))
      .getAllByRole("treeitem")
      .find((r) => r.getAttribute("aria-level") === "2");
    expect(row).toBeTruthy();
    expect(row?.querySelector(".vern-tree-label")?.textContent).toContain("சென்றான்");
    expect(row?.querySelector(".vern-tree-label")?.textContent).toContain(":1");
    expect(row?.querySelector(".vern-tree-description")?.textContent).toBe(
      "செல் (go) + த (PST) + ஆன் (3SG.M)",
    );
    const title = row?.getAttribute("title") ?? "";
    expect(title).toContain("சென்றான் :1");
    expect(title).toContain("செல் (go) + த (PST) + ஆன் (3SG.M)");
  });

  it("says how many words were not screened in time", () => {
    view({ status: "done", outcome: { ...outcome, deadlineSettled: 1 } });
    expect(
      screen.getByText(/1 word was not screened in time and was checked by parsing/),
    ).toBeTruthy();
    cleanup();
    view({ status: "done", outcome: { ...outcome, deadlineSettled: 3 } });
    expect(screen.getByText(/3 words were not screened in time and were checked/)).toBeTruthy();
  });

  it("notes skipped files and wordforms left out", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        truncated: 12,
        coverage: { words: { searched: 7, total: 9 }, files: { searched: 3, total: 4 } },
      },
    });
    expect(screen.getByText(/2 words \(12 occurrences\) were not searched/)).toBeTruthy();
    expect(screen.getByText(/1 files have no reader/)).toBeTruthy();
  });

  it("says which readers failed and lists the files with extraction problems", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        readErrors: [
          { path: "a.cs", message: "could not load the C# grammar: boom" },
          { path: "b.cs", message: "could not load the C# grammar: boom" },
        ],
        problemFiles: ["x.xml", "y.json"],
      },
    });
    expect(screen.getByText(/could not load the C# grammar: boom/)).toBeTruthy();
    expect(screen.getByText(/2 files had extraction problems/)).toBeTruthy();
    expect(screen.getByText("x.xml")).toBeTruthy();
  });

  it("names the setting to raise for every limit that cut the search", () => {
    const limits = { maxFiles: 50000, maxFileBytes: 10_000_000, maxWordforms: 500000 };
    view({
      status: "done",
      outcome: {
        ...outcome,
        truncated: 7,
        limits,
        coverage: { words: { searched: 500000, total: 500003 }, files: { searched: 3, total: 17 } },
        omitted: { files: 12, oversize: 2, overTotal: 0 },
      },
    });
    expect(screen.getByText(/12 files were not read: more than 50000 files/)).toBeTruthy();
    expect(screen.getByText("vern.search.maxFiles")).toBeTruthy();
    expect(screen.getByText(/2 files were skipped: over 10 MB/)).toBeTruthy();
    expect(screen.getByText("vern.search.maxFileSizeMB")).toBeTruthy();
    expect(screen.getByText(/3 words \(7 occurrences\) were not searched/)).toBeTruthy();
    expect(screen.getByText("vern.search.maxWordforms")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/^Partial: searched 500,000 of 500,003/);
  });

  it("asks for a folder scope and shows the one in force", () => {
    const p = view({ scope: "corpus/tam" });
    expect(screen.getByText("Folder: corpus/tam")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "This folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose folder..." }));
    fireEvent.click(screen.getByRole("button", { name: "Whole workspace" }));
    expect(p.onScope.mock.calls).toEqual([["current"], ["pick"], ["workspace"]]);
  });

  it("shows progress and the hits so far while running", () => {
    view({
      status: "running",
      partial: true,
      progress: { files: 120, wordforms: 900, screened: 800, confirmed: 1, maybe: 2 },
      outcome,
    });
    expect(screen.getByText(/120 files read, 900 words found, 800 screened/)).toBeTruthy();
    expect(screen.getByText(/^Partial result so far/)).toBeTruthy();
  });

  it("says how many words the script prescreen dropped", () => {
    view({ status: "done", outcome: { ...outcome, prescreened: 35440 } });
    expect(screen.getByText(/35440 words with no letter in the project's script/)).toBeTruthy();
  });

  it("says nothing about limits when none were hit", () => {
    view({ status: "done", outcome });
    expect(screen.queryByText(/left out: over/)).toBeNull();
  });

  it("marks a hit found through its lowercase form", () => {
    const hits = [
      { ...(outcome.hits[1] as WorkspaceOutcome["hits"][number]), via: "lowercase" as const },
    ];
    view({ status: "done", outcome: { ...outcome, hits } });
    expect(screen.getByText("found as lowercase")).toBeTruthy();
  });

  it("states how the search differs from Motif's morph query", () => {
    view({ status: "done", outcome });
    const note = screen.getByRole("note", { name: "Differences from Motif" });
    expect(note.textContent).toContain("lowercase");
    expect(note.textContent).toContain("vernacular");
  });

  it("says when the files hold no words", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        hits: [],
        wordforms: 0,
        counts: { confirmed: 0, maybe: 0, undecided: 0, no: 0 },
      },
    });
    expect(screen.getByText("No words were found in the workspace files.")).toBeTruthy();
  });

  it.each([
    ["query_refused", "The grammar did not accept this query"],
    ["query_absent", "Nothing in this query is in the grammar"],
    ["no_match", "Nothing in the project matches"],
    ["something_else", "The search failed"],
  ])("shows %s as an alert with a plain headline and the engine's message", (code, headline) => {
    view({ status: "error", error: { code, message: "root x: refused (mark.unknown-id)" } });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(headline);
    expect(alert.textContent).toContain("mark.unknown-id");
    expect(alert.textContent).toContain(code);
  });
});

describe("SearchView empty answer (#297)", () => {
  const ga: EntryChoice = { id: "g1", form: "ga", category: "v", gloss: "go" };

  it("when nothing matches, says what can be typed, with examples from the grammar", async () => {
    const onEntries = vi.fn(
      async (q: unknown): Promise<EntryChoice[] | null> =>
        typeof q === "object" && q !== null && "sample" in q ? [ga] : [],
    );
    view(
      {
        query: "நான்",
        status: "error",
        error: { code: "no_match", message: 'no analysis has the gloss "நான்"' },
      },
      { onEntries },
    );
    const hint = await screen.findByRole("note", { name: "What to type" });
    expect(hint.textContent).toContain("word parts, not the words in your text");
    // The grammar's examples come with the sample answer, which can be drawn after the note.
    await waitFor(() => {
      expect(hint.textContent).toContain("short name for it, such as root.class:v");
      expect(hint.textContent).toContain("a meaning, the way the grammar writes it, such as go");
      expect(hint.textContent).toContain("ga");
    });
    expect(onEntries).toHaveBeenCalledWith({ sample: true });
  });

  it("with no lexicon, still says what can be typed, with a general example", async () => {
    view(
      { query: "x", status: "error", error: { code: "no_match", message: "m" } },
      { onEntries: vi.fn(async () => null) },
    );
    const hint = await screen.findByRole("note", { name: "What to type" });
    expect(hint.textContent).toContain("word parts, not the words in your text");
    expect(hint.textContent).toContain("root.class:Verb");
  });

  it("is not shown for other errors", () => {
    view({ query: "x", status: "error", error: { code: "query_refused", message: "m" } });
    expect(screen.queryByRole("note", { name: "What to type" })).toBeNull();
  });
});

describe("SearchView results", () => {
  const many = (n: number): WorkspaceOutcome => ({
    ...outcome,
    hits: Array.from({ length: n }, (_, i) => ({
      wordform: `w${i}`,
      answer: "confirmed" as const,
      analyses: [],
      occurrences: [occ(i)],
      occurrenceCount: 1,
      perFile: { "notes/a.txt": 1 },
    })),
    counts: { confirmed: n, maybe: 0, undecided: 0, no: 0 },
    resolved: [],
  });

  it("shows a capped number of rows with a Show more button", () => {
    view({ status: "done", outcome: many(450) });
    const tree = within(screen.getByRole("tree", { name: "Results" }));
    expect(tree.getAllByRole("treeitem")).toHaveLength(1 + 200);
    fireEvent.click(screen.getByRole("button", { name: `Show ${200} more (250 not shown)` }));
    expect(tree.getAllByRole("treeitem")).toHaveLength(1 + 2 * 200);
    fireEvent.click(screen.getByRole("button", { name: "Show 50 more (50 not shown)" }));
    expect(tree.getAllByRole("treeitem")).toHaveLength(1 + 450);
    expect(screen.queryByRole("button", { name: /Show .* more/ })).toBeNull();
  });

  it("asks the host to trace only the rows shown, and again for each batch Show more adds (#284)", () => {
    const o = many(450);
    const untraced = {
      ...o,
      hits: o.hits.map((h) => ({ ...h, untraced: { form: h.wordform } })),
    };
    const onTrace = vi.fn();
    view({ status: "done", outcome: untraced }, { onTrace });
    expect(onTrace).toHaveBeenCalledTimes(1);
    expect(onTrace.mock.calls[0]?.[0]).toHaveLength(200);
    expect(onTrace.mock.calls[0]?.[0][0]).toEqual({ wordform: "w0" });
    fireEvent.click(screen.getByRole("button", { name: "Show 200 more (250 not shown)" }));
    expect(onTrace).toHaveBeenCalledTimes(2);
    expect(onTrace.mock.calls[1]?.[0]).toHaveLength(200);
    expect(onTrace.mock.calls[1]?.[0][0]).toEqual({ wordform: "w200" });
  });

  it("traces a screenful of the shown rows while the search runs, the rest once it ends, and never a hit already traced (#322)", () => {
    const o = many(100);
    const untraced = (n: number) => ({
      ...o,
      hits: o.hits.map((h, i) => (i < n ? { ...h, untraced: { form: h.wordform } } : h)),
    });
    const onTrace = vi.fn();
    view({ status: "running", outcome: untraced(100) }, { onTrace });
    expect(onTrace).toHaveBeenCalledTimes(1);
    expect(onTrace.mock.calls[0]?.[0]).toHaveLength(40);
    cleanup();
    // Once done, the rest of the shown rows are asked for (a fresh view: the host caps what a run traced early).
    const done = vi.fn();
    view({ status: "done", outcome: untraced(100) }, { onTrace: done });
    expect(done.mock.calls[0]?.[0]).toHaveLength(100);
    cleanup();
    const none = vi.fn();
    view({ status: "done", outcome: o }, { onTrace: none });
    expect(none).not.toHaveBeenCalled();
  });

  it("asks again for the rows a capped run's first pass traced once the run is done (#322)", () => {
    const o = many(100);
    const untraced = {
      ...o,
      hits: o.hits.map((h) => ({ ...h, untraced: { form: h.wordform } })),
    };
    const onTrace = vi.fn();
    const props = {
      onRun: vi.fn(),
      onCancel: vi.fn(),
      onScope: vi.fn(),
      onOpen: vi.fn(),
      onExport: vi.fn(),
      onTrace,
      onEntries: vi.fn(async (): Promise<EntryChoice[] | null> => []),
      onMorphemes: vi.fn(
        async (): Promise<MorphemeSearchReply> => ({
          kind: "ok",
          outcome: {
            rows: [],
            totalMatched: 0,
            didYouMean: null,
            counts: { kind: {}, category: {}, slot: {} },
          },
        }),
      ),
    };
    const { rerender } = render(
      <SearchView state={{ query: "", status: "running", outcome: untraced }} {...props} />,
    );
    expect(onTrace.mock.calls[0]?.[0]).toHaveLength(40);
    // The second pass builds new hits: none of them is traced, whatever the first pass asked for.
    const second = { ...untraced, hits: untraced.hits.map((h) => ({ ...h })) };
    rerender(<SearchView state={{ query: "", status: "done", outcome: second }} {...props} />);
    expect(onTrace.mock.calls[1]?.[0]).toHaveLength(100);
  });

  it("a hit row carries its full analysis text as a tooltip", () => {
    view({ status: "done", outcome });
    const row = within(screen.getByRole("tree", { name: "Results" }))
      .getAllByRole("treeitem")
      .find((r) => r.textContent?.includes("membaca"));
    const title = row?.getAttribute("title") ?? "";
    expect(title).toContain("membaca");
    expect(title).toContain(membaca.analyses[0]?.morphs[0]?.headword ?? "NONE");
    expect(title.length).toBeGreaterThan("membaca".length);
  });

  it("moves focus to the first newly shown row when Show more shows the last batch", () => {
    view({ status: "done", outcome: many(450) });
    fireEvent.click(screen.getByRole("button", { name: "Show 200 more (250 not shown)" }));
    const button = screen.getByRole("button", { name: "Show 50 more (50 not shown)" });
    button.focus();
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name: /Show .* more/ })).toBeNull();
    const items = within(screen.getByRole("tree", { name: "Results" })).getAllByRole("treeitem");
    expect(document.activeElement).toBe(items[1 + 400]);
  });

  it("counts the files that have hits, not the files scanned", () => {
    view({
      status: "done",
      outcome: {
        ...many(3),
        files: 40,
        coverage: { words: { searched: 7, total: 7 }, files: { searched: 40, total: 40 } },
        tokens: { confirmed: 3, maybe: 0, undecided: 0, no: 0 },
      },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Searched 7 of 7 words in 40 of 40 files. 3 confirmed (3 tokens) · 0 maybe (0 tokens) in 1 file with hits",
    );
    cleanup();
    const two = many(2);
    const [h0, h1] = two.hits as [
      WorkspaceOutcome["hits"][number],
      WorkspaceOutcome["hits"][number],
    ];
    view({
      status: "done",
      outcome: {
        ...two,
        files: 40,
        hits: [h0, { ...h1, occurrences: [{ ...occ(1), path: "notes/b.txt" }] }],
      },
    });
    expect(screen.getByRole("status").textContent).toContain("in 2 files with hits");
    expect(screen.getByRole("status").textContent).not.toContain("40");
  });

  it("does not re-render rows when a chip or a collapse changes something else", () => {
    let reads = 0;
    const counted = (name: string, answer: "confirmed" | "maybe", path: string) => {
      const hit = {
        wordform: name,
        answer,
        occurrences: [{ ...occ(1), path }],
        occurrenceCount: 1,
      } as unknown as WorkspaceOutcome["hits"][number];
      Object.defineProperty(hit, "analyses", {
        get() {
          reads++;
          return [];
        },
      });
      return hit;
    };
    const hits = [
      counted("aaa", "confirmed", "a.txt"),
      counted("bbb", "maybe", "b.txt"),
      counted("ccc", "confirmed", "a.txt"),
    ];
    view({ status: "done", outcome: { ...outcome, hits } });
    const first = reads;
    expect(first).toBeGreaterThan(0);
    // Hide "Maybe": the other rows are the same objects, so none re-renders.
    fireEvent.click(screen.getByRole("button", { name: "Maybe 1" }));
    expect(reads).toBe(first);
    // Collapse a file: the rows that stay do not re-render.
    fireEvent.keyDown(screen.getByRole("treeitem", { name: /a\.txt/ }), { key: "Enter" });
    expect(reads).toBe(first);
  });

  it("never prints an entry id in the resolved line: it shows the entry's label", async () => {
    const resolved = [
      { token: "GUID-1", kind: "entry", entries: 1, msas: 2 },
      { token: "0f8fad5b-d9cb-469f-a165-70867728950e", kind: "entry", entries: 1, msas: 1 },
    ] as unknown as WorkspaceOutcome["resolved"];
    const onEntries = vi.fn(async () => [{ id: "GUID-1", form: "ga", category: "v", gloss: "go" }]);
    view(
      { status: "done", query: "entry:GUID-1", outcome: { ...outcome, resolved } },
      { onEntries },
    );
    await screen.findByRole("button", { name: "Remove ga · v · 'go'" });
    expect(screen.getByText(/entry ga: 2 analyses in 1 entry/)).toBeTruthy();
    expect(screen.getByText(/an entry: 1 analysis in 1 entry/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("GUID-1");
    expect(document.body.textContent).not.toContain("0f8fad5b");
  });
});

describe("SearchView morpheme picker", () => {
  const rows: LexiconSearchRow[] = [
    {
      entryGuid: "GUID-1",
      senseGuid: "SENSE-1",
      msaGuid: "MSA-1",
      kind: "root",
      form: "ga",
      category: "v",
      gloss: "go",
      matchedField: "form",
      matchedSpans: [{ start: 0, end: 2 }],
      score: 0,
    },
    {
      entryGuid: "GUID-2",
      senseGuid: "SENSE-2",
      msaGuid: "MSA-2",
      kind: "suffix",
      form: "-an",
      category: "v",
      slot: "terminal-PNG",
      gloss: "3SG.M",
      matchedField: "gloss",
      matchedSpans: [{ start: 0, end: 3 }],
      score: 0.1,
    },
  ];
  const okMorphemes = (list = rows): MorphemeSearchReply => ({
    kind: "ok",
    outcome: {
      rows: list,
      totalMatched: list.length,
      didYouMean: null,
      counts: { kind: { root: 1, suffix: 1 }, category: { v: 2 }, slot: { "terminal-PNG": 1 } },
    },
  });

  it("lists morphemes via search.morphemes while typing", async () => {
    const onMorphemes = vi.fn(async () => okMorphemes());
    view({}, { onMorphemes });
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "ga" } });
    const list = await screen.findByRole("listbox");
    expect(onMorphemes).toHaveBeenCalledWith(expect.objectContaining({ query: "ga" }));
    const opts = within(list).getAllByRole("option");
    expect(opts).toHaveLength(2);
    expect(opts[0]?.textContent).toContain("ga");
    expect(opts[0]?.textContent).toContain("go");
  });

  it("is keyboard-usable: Down moves the active option, Enter chooses an affix as msa:<msaGuid>", async () => {
    const p = view({}, { onMorphemes: vi.fn(async () => okMorphemes()) });
    const input = screen.getByRole("combobox", { name: "Query" });
    fireEvent.change(input, { target: { value: "ga" } });
    const list = await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.getAttribute("aria-selected")),
    ).toEqual(["false", "true"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.onRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("msa:MSA-2");
  });

  it("says no lexicon is loaded instead of showing an empty list", async () => {
    view(
      {},
      { onMorphemes: vi.fn(async (): Promise<MorphemeSearchReply> => ({ kind: "no-project" })) },
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Query" }), { target: { value: "ga" } });
    expect(await screen.findByText(/No lexicon is loaded/)).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("a query's entry chip says no lexicon is loaded, not that the entry is missing", async () => {
    view({ query: "entry:GUID-1" }, { onEntries: vi.fn(async () => null) });
    expect(
      await screen.findByRole("button", { name: /Remove entry \(no lexicon loaded\)/ }),
    ).toBeTruthy();
    expect(screen.getByText(/No lexicon is loaded/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("not in this project");
  });

  it("choosing a root sense sets the query to entry:<entryGuid>:<msaGuid> without ever showing the id", async () => {
    const p = view({}, { onMorphemes: vi.fn(async () => okMorphemes()) });
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "ga" } });
    const list = await screen.findByRole("listbox");
    const opts = within(list).getAllByRole("option");
    expect(opts[0]).toBeDefined();
    if (opts[0]) fireEvent.click(opts[0]);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.body.textContent).not.toContain("GUID-1");
    expect((screen.getByLabelText("Query") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Remove ga · v · 'go'" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("entry:GUID-1:MSA-1");
  });

  it("joins picked entries and free text with |, and a picked entry can be removed", async () => {
    const p = view({}, { onMorphemes: vi.fn(async () => okMorphemes()) });
    const input = screen.getByLabelText("Query");
    fireEvent.change(input, { target: { value: "ga" } });
    const list = await screen.findByRole("listbox");
    const opt = within(list).getAllByRole("option")[0];
    expect(opt).toBeDefined();
    if (opt) fireEvent.click(opt);
    fireEvent.change(input, { target: { value: "root.class:Verb" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("entry:GUID-1:MSA-1 | root.class:Verb");
    fireEvent.click(screen.getByRole("button", { name: "Remove ga · v · 'go'" }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenLastCalledWith("root.class:Verb");
  });

  it("shows a query that names an entry by the entry's label, not its id", async () => {
    const onEntries = vi.fn(async () => [{ id: "GUID-1", form: "ga", category: "v", gloss: "go" }]);
    view({ query: "entry:GUID-1 | AV" }, { onEntries });
    expect(await screen.findByRole("button", { name: "Remove ga · v · 'go'" })).toBeTruthy();
    expect(onEntries).toHaveBeenCalledWith({ id: "GUID-1" });
    expect((screen.getByLabelText("Query") as HTMLInputElement).value).toBe("AV");
    expect(document.body.textContent).not.toContain("GUID-1");
  });

  it("marks a picked suffix as whole grapheme clusters, never splitting a Tamil syllable (#368)", async () => {
    const suffix: EntryChoice = { id: "GUID-T", form: "-ான்", category: "sfx", gloss: "3sg.m" };
    const hit = { ...(outcome.hits[0] as WorkspaceOutcome["hits"][number]), wordform: "என்பான்" };
    view(
      { query: "entry:GUID-T", status: "done", outcome: { ...outcome, hits: [hit] } },
      { onEntries: vi.fn(async () => [suffix]) },
    );
    await screen.findByRole("button", { name: /Remove/ });
    expect(document.querySelector("mark.vern-hit-word")?.textContent).toBe("பான்");
  });

  it("still runs plain free text unchanged", () => {
    const p = view({});
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "read" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("read");
  });

  it("closes the morpheme popup when Search is clicked or Enter submits free text", async () => {
    const p = view({}, { onMorphemes: vi.fn(async () => okMorphemes()) });
    const input = screen.getByLabelText("Query");
    fireEvent.change(input, { target: { value: "ga" } });
    await screen.findByRole("listbox");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("ga");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(input, { target: { value: "go" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.onRun).toHaveBeenLastCalledWith("go");
    expect(p.onRun).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("suppresses the morpheme popup for JSON queries starting with {", () => {
    const onMorphemes = vi.fn(async () => okMorphemes());
    view({}, { onMorphemes });
    fireEvent.change(screen.getByLabelText("Query"), {
      target: { value: '{"version":"motif.query.v2"}' },
    });
    expect(onMorphemes).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("SearchView hits from several projects", () => {
  it("shows each hit's project and keeps the same wordform from two projects as two rows", () => {
    const hit = (project: string): WorkspaceOutcome["hits"][number] => ({
      wordform: "baca",
      answer: "maybe",
      analyses: [],
      occurrences: [],
      occurrenceCount: 0,
      perFile: {},
      project,
    });
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => void errors.push(a));
    view({
      status: "done",
      query: "x",
      outcome: {
        ...outcome,
        hits: [hit("/cache/a1/Indonesian.fwdata"), hit("/cache/b2/Malay.fwdata")],
      },
      hitProjects: {
        "/cache/a1/Indonesian.fwdata": "Indonesian",
        "/cache/b2/Malay.fwdata": "Malay",
      },
    });
    spy.mockRestore();
    expect(screen.getAllByText("baca")).toHaveLength(2);
    expect(screen.getByText("Indonesian")).toBeTruthy();
    expect(screen.getByText("Malay")).toBeTruthy();
    expect(errors).toEqual([]);
  });
});

describe("SearchView hits from two projects of one name (#677)", () => {
  it("names each as the host does, on the row and in its tooltip", async () => {
    const hit = (project: string): WorkspaceOutcome["hits"][number] => ({
      wordform: "baca",
      answer: "maybe",
      analyses: [],
      occurrences: [],
      occurrenceCount: 0,
      perFile: {},
      project,
    });
    view({
      status: "done",
      query: "x",
      outcome: { ...outcome, hits: [hit("/s/1/tam.fwdata"), hit("/s/2/tam.fwdata")] },
      hitProjects: { "/s/1/tam.fwdata": "tam (tam)", "/s/2/tam.fwdata": "tam (tam-old)" },
    });
    expect(screen.getByText("tam (tam-old)")).toBeTruthy();
    expect(screen.getByTitle(/tam \(tam\)/)).toBeTruthy();
  });
});

describe("SearchView when a second project of the same name is added (#677)", () => {
  it("keeps the picker open with what it read, though the project's name changes", async () => {
    const onMorphemes = vi.fn(async (): Promise<MorphemeSearchReply> => ({ kind: "no-project" }));
    const at = (state: SearchState) => (
      <SearchView
        state={state}
        onRun={() => {}}
        onCancel={() => {}}
        onScope={() => {}}
        onOpen={() => {}}
        onExport={() => {}}
        onTrace={() => {}}
        onEntries={async () => null}
        onMorphemes={onMorphemes}
      />
    );
    const state: SearchState = {
      query: "",
      status: "idle",
      project: "tam",
      projectId: "/fw/tam/tam.fwdata",
    };
    const { rerender } = render(at(state));
    fireEvent.change(screen.getByRole("combobox", { name: "Query" }), { target: { value: "ga" } });
    await screen.findByText(/No lexicon is loaded/);
    rerender(at({ ...state, project: "tam (tam)" }));
    expect(screen.getByText(/No lexicon is loaded/)).toBeTruthy();
  });
});

describe("SearchView takes the cursor when its webview gains focus", () => {
  const idle: SearchState = { status: "idle", query: "" };
  const view = (state: SearchState = idle) => (
    <SearchView
      state={state}
      onRun={() => {}}
      onCancel={() => {}}
      onScope={() => {}}
      onOpen={() => {}}
      onExport={() => {}}
      onTrace={() => {}}
      onEntries={async () => null}
      onMorphemes={async () => ({ kind: "no-project" })}
    />
  );
  const gainFocus = () => fireEvent.focus(window);
  // A webview VS Code has not focused: the document has no focus until a test says it does.
  beforeEach(() => vi.spyOn(document, "hasFocus").mockReturnValue(false));
  afterEach(() => vi.restoreAllMocks());

  it("focuses the query box when the window gains focus and nothing in the view has it", () => {
    render(view());
    const box = screen.getByRole("combobox", { name: "Query" });
    expect(document.activeElement).not.toBe(box);
    gainFocus();
    expect(document.activeElement).toBe(box);
  });

  it("leaves focus alone when the person already focused another control", () => {
    render(
      <>
        {view()}
        <button type="button">elsewhere</button>
      </>,
    );
    const other = screen.getByRole("button", { name: "elsewhere" });
    other.focus();
    gainFocus();
    expect(document.activeElement).toBe(other);
  });

  it("does not take the cursor when a query arrived with the reveal (the search is running)", () => {
    render(view({ status: "running", query: "AV" }));
    gainFocus();
    expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Query" }));
  });

  it("focuses on mount when the webview already has focus (it loaded after the focus was given)", () => {
    vi.mocked(document.hasFocus).mockReturnValue(true);
    render(view());
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Query" }));
  });

  it("does not take focus on mount when the webview does not have it (startup restore)", () => {
    render(view());
    expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Query" }));
  });
});

describe("SearchView's No group", () => {
  const done = (over: Partial<WorkspaceOutcome>) =>
    view({ status: "done", query: "AV", outcome: { ...outcome, ...over } });

  it("says PanGloss's grammar rules the No words out", () => {
    done({});
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain(
      "PanGloss's grammar rules these words out, so they are not listed",
    );
  });

  it("says when a search did not look at Added stems, and not otherwise (vern#707)", () => {
    done({ addedStemsUnsearched: true });
    expect(screen.getByText(ADDED_STEMS_NOTE).getAttribute("role")).toBe("note");
    cleanup();
    done({});
    expect(screen.queryByText(ADDED_STEMS_NOTE)).toBeNull();
  });

  it("does not say the grammar ruled out words on Added stems the search did not look at (vern#707)", () => {
    done({ addedStemsUnsearched: true });
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain(
      "PanGloss's grammar rules these words out, or they are built on stems you added, which this search did not look at. They are not listed",
    );
    cleanup();
    done({});
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain(
      "PanGloss's grammar rules these words out, so they are not listed",
    );
  });
});

describe("SearchView when another project is picked (#644)", () => {
  const view = (state: SearchState) => (
    <SearchView
      state={state}
      onRun={() => {}}
      onCancel={() => {}}
      onScope={() => {}}
      onOpen={() => {}}
      onExport={() => {}}
      onTrace={() => {}}
      onEntries={async () => [{ id: "e1", form: "padi", category: "v", gloss: "read" }]}
      onMorphemes={async () => ({ kind: "no-project" })}
    />
  );

  it("drops the chosen morphemes and keeps the typed text", async () => {
    const state: SearchState = { query: "AV | entry:e1", status: "idle", projectEpoch: 0 };
    const { rerender } = render(view(state));
    expect(await screen.findByText(/padi/)).toBeTruthy();
    const box = screen.getByRole<HTMLInputElement>("combobox", { name: "Query" });
    fireEvent.change(box, { target: { value: "typed" } });

    rerender(view({ ...state, projectEpoch: 1 }));

    expect(screen.queryByText(/padi/)).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Query" }).value).toBe("typed");
  });

  it("drops the morpheme list's category and slot filters", async () => {
    const onMorphemes = vi.fn(async (): Promise<MorphemeSearchReply> => ({ kind: "no-project" }));
    const at = (state: SearchState) => (
      <SearchView
        state={state}
        onRun={() => {}}
        onCancel={() => {}}
        onScope={() => {}}
        onOpen={() => {}}
        onExport={() => {}}
        onTrace={() => {}}
        onEntries={async () => null}
        onMorphemes={onMorphemes}
      />
    );
    const state: SearchState = { query: "", status: "idle", projectEpoch: 0 };
    const { rerender } = render(
      at({ ...state, picker: { query: "pa", category: "v", slot: "s1" } }),
    );
    await waitFor(() => expect(onMorphemes).toHaveBeenCalled());
    rerender(at({ ...state, projectEpoch: 1 }));
    onMorphemes.mockClear();

    fireEvent.change(screen.getByRole("combobox", { name: "Query" }), {
      target: { value: "pad" },
    });

    await waitFor(() => expect(onMorphemes).toHaveBeenCalled());
    expect(onMorphemes).toHaveBeenLastCalledWith({ query: "pad", limit: 50 });
  });
});

describe("SearchView when a project is added or removed (#650)", () => {
  it("says in one line that the results do not include an added project, and searches only when asked", () => {
    const p = view({ status: "done", query: "AV", outcome, notSearched: ["second"] });
    expect(
      screen.getByText("These results do not include second, added since this search."),
    ).toBeTruthy();
    expect(screen.getByRole("tree")).toBeTruthy();
    expect(p.onRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Search again" }));
    expect(p.onRun).toHaveBeenCalledWith("AV");
  });

  it("says why the results went when a searched project is removed", () => {
    const p = view({ status: "idle", query: "AV", removed: ["second"] });
    expect(
      screen.getByText(
        "second was removed. It was open for that search, so the results were cleared.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Type a query to search the workspace.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search again" }));
    expect(p.onRun).toHaveBeenCalledWith("AV");
  });

  it("says only the removed project's hits were removed when other results remain (#651)", () => {
    const p = view({ status: "done", query: "AV", outcome, removed: ["second"] });
    expect(
      screen.getByText("second was removed. Its hits were removed from these results."),
    ).toBeTruthy();
    expect(screen.getByRole("tree")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search again" }));
    expect(p.onRun).toHaveBeenCalledWith("AV");
  });
});
