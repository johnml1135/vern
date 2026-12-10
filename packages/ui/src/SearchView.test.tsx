// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { WorkspaceOutcome } from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntryChoice, SearchState } from "./protocol.ts";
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
    },
    {
      wordform: "bacaan",
      answer: "maybe",
      analyses: [],
      occurrences: [occ(2)],
      occurrenceCount: 1,
    },
    {
      wordform: "baca",
      answer: "undecided",
      reason: "confirm.limit",
      analyses: [],
      occurrences: [],
      occurrenceCount: 0,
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
  projectsLeftOut: [],
  resolved: [{ token: "read", kind: "gloss", entries: 1, msas: 2 }],
  omitted: { files: 0, oversize: 0, overTotal: 0, listingCapped: false },
};
const view = (state: Partial<SearchState>, extra = {}) => {
  const props = {
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onOpen: vi.fn(),
    onEntries: vi.fn(async () => [] as EntryChoice[]),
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

  it("says the counts in one line", () => {
    view({ status: "done", outcome });
    expect(screen.getByRole("status").textContent).toBe(
      "1 confirmed · 1 maybe · 1 undecided in 3 files",
    );
    cleanup();
    view({ status: "done", outcome: { ...outcome, counts: { ...outcome.counts, undecided: 0 } } });
    expect(screen.getByRole("status").textContent).toBe("1 confirmed · 1 maybe in 3 files");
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

  it("groups hits by file with a count badge, collapsible, and opens a hit's place on click", () => {
    const p = view({ status: "done", outcome });
    const tree = within(screen.getByRole("tree", { name: "Results" }));
    const file = tree.getByRole("button", { name: /notes\/a\.txt/ });
    expect(file.getAttribute("aria-expanded")).toBe("true");
    expect(within(file).getByText("3")).toBeTruthy();
    const rows = tree.getAllByRole("treeitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("membaca"),
      expect.stringContaining("bacaan"),
      expect.stringContaining("membaca"),
      expect.stringContaining("baca"),
    ]);
    expect(rows[0]?.querySelector("mark")?.textContent).toBe("membaca");
    expect(within(rows[3] as HTMLElement).queryByRole("button")).toBeNull();
    fireEvent.click(within(rows[2] as HTMLElement).getByRole("button"));
    expect(p.onOpen).toHaveBeenCalledWith(occ(4));
    expect(within(rows[0] as HTMLElement).getByText(/meN \(AV\) \+ baca \(read\)/)).toBeTruthy();
    expect(screen.getByText(/\+7 more/)).toBeTruthy();
    fireEvent.click(file);
    expect(file.getAttribute("aria-expanded")).toBe("false");
    expect(tree.getAllByRole("treeitem")).toHaveLength(1);
  });

  it("lists a hit with no place under its own heading and shows its reason", () => {
    view({ status: "done", outcome });
    expect(screen.getByText("confirm.limit")).toBeTruthy();
    expect(screen.getByRole("button", { name: /No location/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain("No (4)");
    expect(screen.getByText("gloss read: 2 analyses in 1 entry")).toBeTruthy();
  });

  it("has no horizontal overflow rules missing: long paths and words wrap", () => {
    expect(css).toMatch(/overflow-x:\s*hidden/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/min-width:\s*0/);
    expect(css).not.toMatch(/white-space:\s*nowrap(?![^}]*text-overflow)/);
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
    view({ status: "done", outcome: { ...outcome, truncated: 12 } });
    expect(screen.getByText(/12 wordforms were left out/)).toBeTruthy();
    expect(screen.getByText(/1 files have no reader/)).toBeTruthy();
  });

  it("names the grammar projects the wordform limit left out", () => {
    view({ status: "done", outcome: { ...outcome, projectsLeftOut: ["ind"] } });
    expect(
      screen.getByText(/Not searched.*: ind\. Raise the result limit.*include it\./),
    ).toBeTruthy();
    cleanup();
    view({ status: "done", outcome: { ...outcome, projectsLeftOut: ["ind", "sme"] } });
    expect(screen.getByText(/: ind, sme\. .*include them\./)).toBeTruthy();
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

  it("says which files the limits left out", () => {
    view({
      status: "done",
      outcome: {
        ...outcome,
        omitted: { files: 12, oversize: 2, overTotal: 3, listingCapped: true },
      },
    });
    expect(screen.getByText(/12 files were left out: over the file limit/)).toBeTruthy();
    expect(screen.getByText(/2 files were skipped: over the size limit/)).toBeTruthy();
    expect(screen.getByText(/3 files were left out: over the total size limit/)).toBeTruthy();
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

describe("SearchView morpheme picker", () => {
  const choices: EntryChoice[] = [
    { id: "GUID-1", form: "ga", category: "v", gloss: "go" },
    { id: "GUID-2", form: "gambar", category: "n", gloss: "picture" },
  ];
  it("lists entries as form · category · 'gloss' while typing", async () => {
    const onEntries = vi.fn(async () => choices);
    view({}, { onEntries });
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "ga" } });
    const list = await screen.findByRole("listbox");
    expect(onEntries).toHaveBeenCalledWith({ text: "ga" });
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["ga · v · 'go'", "gambar · n · 'picture'"]);
  });

  it("choosing an entry sets the query to entry:<id> without ever showing the id", async () => {
    const p = view({}, { onEntries: vi.fn(async () => choices) });
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "ga" } });
    fireEvent.click(await screen.findByRole("option", { name: "ga · v · 'go'" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.body.textContent).not.toContain("GUID-1");
    expect((screen.getByLabelText("Query") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Remove ga · v · 'go'" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("entry:GUID-1");
  });

  it("joins picked entries and free text with |, and a picked entry can be removed", async () => {
    const p = view({}, { onEntries: vi.fn(async () => choices) });
    const input = screen.getByLabelText("Query");
    fireEvent.change(input, { target: { value: "ga" } });
    fireEvent.click(await screen.findByRole("option", { name: "ga · v · 'go'" }));
    fireEvent.change(input, { target: { value: "root.class:Verb" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("entry:GUID-1 | root.class:Verb");
    fireEvent.click(screen.getByRole("button", { name: "Remove ga · v · 'go'" }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenLastCalledWith("root.class:Verb");
  });

  it("shows a query that names an entry by the entry's label, not its id", async () => {
    const onEntries = vi.fn(async () => [choices[0] as EntryChoice]);
    view({ query: "entry:GUID-1 | AV" }, { onEntries });
    expect(await screen.findByRole("button", { name: "Remove ga · v · 'go'" })).toBeTruthy();
    expect(onEntries).toHaveBeenCalledWith({ id: "GUID-1" });
    expect((screen.getByLabelText("Query") as HTMLInputElement).value).toBe("AV");
    expect(document.body.textContent).not.toContain("GUID-1");
  });

  it("still runs plain free text unchanged", () => {
    const p = view({});
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: "read" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(p.onRun).toHaveBeenCalledWith("read");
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
    });
    spy.mockRestore();
    expect(screen.getAllByText("baca")).toHaveLength(2);
    expect(screen.getByText("Indonesian")).toBeTruthy();
    expect(screen.getByText("Malay")).toBeTruthy();
    expect(errors).toEqual([]);
  });
});
