// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RootFinderState, RootRowState } from "./protocol.ts";
import { RootFinderView } from "./RootFinderView.tsx";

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
    {
      word: `word${i}a`,
      count: 5,
      parse: `wa-stem${i}-ni`,
      morphs: [
        { form: "wa", kind: "prefix" },
        { form: `stem${i}`, kind: "stem" },
        { form: "ni", kind: "suffix" },
      ],
    },
    { word: `word${i}b`, count: 4, parse: `stem${i}+b` },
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
    expect(screen.getByRole("status").textContent).toContain("12 unknown words match · 40 tokens");
    fireEvent.click(screen.getByRole("button", { name: "Find roots" }));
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
    expect((screen.getByRole("button", { name: "Find roots" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("has Aa and regex toggles that say whether they are pressed", () => {
    vi.useFakeTimers();
    const p = props(base({ status: "idle", rows: [] }));
    render(<RootFinderView {...p} />);
    const aa = screen.getByRole("button", { name: "Match case" });
    expect(aa.getAttribute("aria-pressed")).toBe("true");
    // The host's filter is always a regular expression: the toggle says so and cannot be turned off.
    const re = screen.getByRole("button", { name: "Regular expression" }) as HTMLButtonElement;
    expect(re.getAttribute("aria-pressed")).toBe("true");
    expect(re.disabled).toBe(true);
    fireEvent.click(aa);
    expect(aa.getAttribute("aria-pressed")).toBe("false");
    act(() => void vi.advanceTimersByTime(300));
    expect(p.onFilter).toHaveBeenCalledWith({ pattern: "", caseInsensitive: true });
  });

  it("shows a candidate row with its class pill and what it explains", () => {
    render(<RootFinderView {...props(base())} />);
    const item = screen.getAllByRole("listitem")[0] as HTMLElement;
    expect(within(item).getByText("stem0").tagName).toBe("STRONG");
    expect(within(item).getByText("noun")).toBeTruthy();
    expect(within(item).getByText("explains 3 words · 9 tokens")).toBeTruthy();
    expect(within(item).getByRole("meter")).toBeTruthy();
  });

  it("expands a row to its words with the stem set apart in each parse", () => {
    render(<RootFinderView {...props(base())} />);
    const item = screen.getAllByRole("listitem")[1] as HTMLElement;
    const toggle = within(item).getByRole("button", { name: /Show words of stem1/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(item).getByText("word1a")).toBeTruthy();
    const stem = within(item).getByText("stem1", { selector: "mark" });
    expect(stem.parentElement?.parentElement?.textContent).toBe("wa-stem1-ni");
    // A word with no morphs falls back to the parse text.
    expect(within(item).getByText("stem1+b")).toBeTruthy();
  });

  it("accepts and rejects one row from its own buttons", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept root stem2" }));
    expect(p.onAccept).toHaveBeenCalledWith([{ key: "k2" }]);
    fireEvent.click(screen.getByRole("button", { name: "Reject root stem0" }));
    expect(p.onReject).toHaveBeenCalledWith(["k0"]);
  });

  it("accepts the selected rows from a bar that appears with a selection", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    expect(screen.queryByRole("button", { name: /^Accept \d+ roots?$/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByLabelText("Select stem2"));
    fireEvent.click(screen.getByRole("button", { name: "Reject selected" }));
    expect(p.onReject).toHaveBeenCalledWith(["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: "Ignore words of selected" }));
    expect(p.onIgnore).toHaveBeenCalledWith(["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: "Accept 2 roots" }));
    expect(p.onAccept).toHaveBeenCalledWith([{ key: "k0" }, { key: "k2" }]);
  });

  it("edits a root and accepts the edited stem, class and gloss", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem1" }));
    const form = screen.getByRole("form", { name: "Edit root" });
    fireEvent.change(within(form).getByLabelText("Stem"), { target: { value: "stemX" } });
    fireEvent.change(within(form).getByLabelText("Class"), { target: { value: "sig_v" } });
    fireEvent.change(within(form).getByLabelText("Gloss"), { target: { value: "thing" } });
    fireEvent.click(within(form).getByRole("button", { name: "Accept edited root" }));
    expect(p.onAccept).toHaveBeenCalledWith([
      { key: "k1", stem: "stemX", classId: "sig_v", gloss: "thing" },
    ]);
  });

  it("names every root a batch accept could not take, never silently", () => {
    const failures = [
      { key: "k0", stem: "stem0", reason: "unknown class nope" },
      { key: "gone", stem: "gone", reason: "no longer a candidate" },
    ];
    render(<RootFinderView {...props(base({ failures }))} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("2 roots could not be accepted");
    expect(alert.textContent).toContain("stem0: unknown class nope");
    expect(alert.textContent).toContain("gone: no longer a candidate");
  });

  it("shows the empty state with a Learn more link when PanGloss lacks proposals", () => {
    render(
      <RootFinderView
        {...props(
          base({
            availability: "no-stems",
            message: "This PanGloss does not offer root proposals yet.",
            status: "idle",
            rows: [],
          }),
        )}
      />,
    );
    expect(screen.getByRole("img", { name: "Information" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Learn more/ }).getAttribute("href")).toContain(
      "sidebar.md",
    );
  });

  it("clears the selection and counts the candidates", () => {
    render(<RootFinderView {...props(base())} />);
    expect(screen.getByText("3 candidate roots")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("button", { name: /^Accept \d+ roots?$/ })).toBeNull();
  });

  it("does not show the unsupported empty state when PanGloss does offer proposals", () => {
    render(<RootFinderView {...props(base({ rows: [] }))} />);
    expect(screen.queryByRole("link", { name: /^Learn more/ })).toBeNull();
  });
});
