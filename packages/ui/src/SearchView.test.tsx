// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { WorkspaceOutcome } from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchState } from "./protocol.ts";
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
  const props = { onRun: vi.fn(), onCancel: vi.fn(), onOpen: vi.fn(), ...extra };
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

  it("shows confirmed, maybe, undecided and no with counts, and the hits' places", () => {
    const p = view({ status: "done", outcome });
    expect(screen.getByRole("status").textContent).toBe(
      "1 confirmed, 1 maybe, 1 undecided, 4 no, of 7 wordforms in 3 files.",
    );
    const confirmed = within(screen.getByRole("region", { name: "Confirmed" }));
    expect(confirmed.getByText("membaca")).toBeTruthy();
    expect(confirmed.getByText(/meN \(AV\) \+ baca \(read\)/)).toBeTruthy();
    expect(confirmed.getByText("+7 more")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Maybe" })).getByText("bacaan")).toBeTruthy();
    const undecided = within(screen.getByRole("region", { name: "Undecided" }));
    expect(undecided.getByText("confirm.limit")).toBeTruthy();
    expect(screen.getByRole("region", { name: "No" }).textContent).toContain("No (4)");
    expect(screen.getByText("gloss read: 2 analyses in 1 entry")).toBeTruthy();
    fireEvent.click(confirmed.getByRole("button", { name: "notes/a.txt:5" }));
    expect(p.onOpen).toHaveBeenCalledWith(occ(4));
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
