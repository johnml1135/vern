// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RootFinderState, RootRowState } from "./protocol.ts";
import { ROW_HEIGHT, RootFinderView, VIEWPORT_HEIGHT, windowOf } from "./RootFinderView.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const row = (i: number): RootRowState => ({
  key: `k${i}`,
  stem: `stem${i}`,
  classId: "sig_n",
  classLabel: "noun",
  wordCount: 3,
  tokens: 9,
  words: [
    { word: `word${i}a`, count: 5, parse: `stem${i}+a` },
    { word: `word${i}b`, count: 4, parse: "" },
  ],
});
const base = (over: Partial<RootFinderState> = {}): RootFinderState => ({
  availability: "ready",
  projects: [{ project: "/p", label: "Swahili" }],
  project: "/p",
  filter: { pattern: "", caseInsensitive: false },
  matching: 12,
  tokens: 40,
  status: "done",
  progress: { done: 12, total: 12 },
  rows: [row(0), row(1), row(2)],
  classes: [
    { id: "sig_n", label: "noun" },
    { id: "sig_v", label: "verb" },
  ],
  notes: [],
  ...over,
});
const props = (state: RootFinderState) => ({
  state,
  onFilter: vi.fn(),
  onRun: vi.fn(),
  onCancel: vi.fn(),
  onAccept: vi.fn(),
  onReject: vi.fn(),
  onIgnore: vi.fn(),
});

describe("windowOf", () => {
  it("draws only the rows in view plus an overscan, clamped to the list", () => {
    expect(windowOf(500, 0)).toEqual({ start: 0, end: 9 + 4 });
    expect(windowOf(500, 100 * ROW_HEIGHT)).toEqual({ start: 96, end: 100 + 9 + 4 });
    expect(windowOf(5, 10_000)).toEqual({ start: 0, end: 5 });
    expect(windowOf(0, 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("RootFinderView lexicon refusal", () => {
  it("shows that PanGloss refused the saved roots and says why", () => {
    render(<RootFinderView {...props(base({ lexiconRefused: "grammar fingerprint mismatch" }))} />);
    expect(screen.getByRole("alert").textContent).toContain("grammar fingerprint mismatch");
  });
});

describe("RootFinderView", () => {
  it("shows the live count and runs", () => {
    const p = props(base({ status: "idle", rows: [] }));
    render(<RootFinderView {...p} />);
    expect(screen.getByRole("status").textContent).toContain("12 unknown words match, 40 tokens.");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(p.onRun).toHaveBeenCalledOnce();
  });

  it("sends the filter after typing stops and offers Cancel while running", () => {
    vi.useFakeTimers();
    const p = props(base({ status: "idle", rows: [] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.change(screen.getByLabelText("Word filter (regular expression)"), {
      target: { value: "^ki" },
    });
    expect(p.onFilter).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(300));
    expect(p.onFilter).toHaveBeenCalledWith({ pattern: "^ki", caseInsensitive: false });
    rerender(<RootFinderView {...p} state={base({ status: "running", rows: [] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onCancel).toHaveBeenCalledOnce();
  });

  it("says quietly that PanGloss lacks root proposals, and does not offer Run", () => {
    const p = props(
      base({
        availability: "no-stems",
        message: "This PanGloss does not offer root proposals yet.",
        status: "idle",
        rows: [],
      }),
    );
    render(<RootFinderView {...p} />);
    expect(screen.getByRole("note").textContent).toBe(
      "This PanGloss does not offer root proposals yet.",
    );
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("draws only the rows in view for a long list", () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(i));
    render(<RootFinderView {...props(base({ rows }))} />);
    const drawn = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(drawn.length).toBe(windowOf(300, 0).end);
    expect(drawn.length).toBeLessThan(20);
    expect(VIEWPORT_HEIGHT / ROW_HEIGHT).toBe(9);
    fireEvent.scroll(screen.getByRole("listbox"), { target: { scrollTop: 200 * ROW_HEIGHT } });
    expect(screen.getByText("stem200")).toBeTruthy();
    expect(screen.queryByText("stem0")).toBeNull();
  });

  it("accepts, rejects and ignores the selected rows", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByLabelText("Select stem2"));
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(p.onReject).toHaveBeenCalledWith(["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: "Ignore words" }));
    expect(p.onIgnore).toHaveBeenCalledWith(["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: /^Accept \(2\)/ }));
    expect(p.onAccept).toHaveBeenCalledWith([{ key: "k0" }, { key: "k2" }]);
  });

  it("shows a row's words with their parses and accepts an edited stem, class and gloss", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "stem1" }));
    const detail = screen.getByRole("region", { name: "Root stem1" });
    expect(within(detail).getByText("word1a")).toBeTruthy();
    expect(within(detail).getByText("stem1+a")).toBeTruthy();
    const form = within(detail).getByRole("form", { name: "Edit root" });
    fireEvent.change(within(form).getByLabelText("Stem"), { target: { value: "stemX" } });
    fireEvent.change(within(form).getByLabelText("Class"), { target: { value: "sig_v" } });
    fireEvent.change(within(form).getByLabelText("Gloss"), { target: { value: "thing" } });
    fireEvent.click(within(form).getByRole("button", { name: "Accept edited root" }));
    expect(p.onAccept).toHaveBeenCalledWith([
      { key: "k1", stem: "stemX", classId: "sig_v", gloss: "thing" },
    ]);
  });
});
