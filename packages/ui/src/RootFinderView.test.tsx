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
  classes: [
    { id: "sig_n", label: "noun", sampleRoots: [] },
    ...(i === 0 ? [{ id: "sig_v", label: "verb", sampleRoots: [] }] : []),
  ],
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
    { id: "sig_n", label: "noun", sampleRoots: [] },
    { id: "sig_v", label: "verb", sampleRoots: [] },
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
    expect(screen.getByText("This PanGloss does not offer root proposals yet.")).toBeTruthy();
    // No host docs URL, no link: the view has none of its own.
    expect(screen.queryByRole("link", { name: /^Learn more/ })).toBeNull();
    expect((screen.getByRole("button", { name: "Find roots" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("has an Aa toggle that says whether it is pressed, and shows the always-on regex as a static badge", () => {
    vi.useFakeTimers();
    const p = props(base({ status: "idle", rows: [] }));
    render(<RootFinderView {...p} />);
    const aa = screen.getByRole("button", { name: "Match case" });
    expect(aa.getAttribute("aria-pressed")).toBe("true");
    // The host's filter is always a regular expression: a badge says so; there is no control that cannot be used.
    expect(screen.queryByRole("button", { name: "Regular expression" })).toBeNull();
    expect(screen.getByTitle("The filter is always a regular expression").textContent).toBe(".*");
    fireEvent.click(aa);
    expect(aa.getAttribute("aria-pressed")).toBe("false");
    act(() => void vi.advanceTimersByTime(300));
    expect(p.onFilter).toHaveBeenCalledWith({ pattern: "", caseInsensitive: true });
  });

  it("shows a candidate row with its class pill and what it explains", () => {
    render(<RootFinderView {...props(base())} />);
    const item = screen.getAllByRole("treeitem")[0] as HTMLElement;
    expect(within(item).getByText("stem0").tagName).toBe("STRONG");
    expect(within(item).getByText("noun")).toBeTruthy();
    expect(within(item).getByText("explains 3 words · 9 tokens")).toBeTruthy();
    expect(within(item).getByRole("progressbar", { name: "stem0 covers 9 tokens" })).toBeTruthy();
  });

  it("names the other classes PanGloss ranked for a stem after the best one, and only when there are some", () => {
    render(<RootFinderView {...props(base())} />);
    const [first, second] = screen.getAllByRole("treeitem") as HTMLElement[];
    expect(within(first as HTMLElement).getByText("also verb")).toBeTruthy();
    expect(within(second as HTMLElement).queryByText(/^also /)).toBeNull();
  });

  it("expands a row to its words with the stem set apart in each parse", () => {
    render(<RootFinderView {...props(base())} />);
    const stem1 = () => screen.getAllByRole("treeitem")[1] as HTMLElement;
    expect(stem1().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(stem1());
    expect(stem1().getAttribute("aria-expanded")).toBe("true");
    const tree = screen.getByRole("tree");
    expect(within(tree).getByText("word1a")).toBeTruthy();
    const stem = within(tree).getByText("stem1", { selector: "mark" });
    expect(stem.parentElement?.parentElement?.textContent).toBe("wa-stem1-ni");
    // A word with no morphs falls back to the parse text.
    expect(within(tree).getByText("stem1+b")).toBeTruthy();
  });

  it("avoids doubling edge hyphens on morphemeInfo forms and shows gloss tooltips", () => {
    const state = base({
      rows: [
        {
          key: "da",
          stem: "da",
          classId: "sig_n",
          classLabel: "noun",
          classes: [{ id: "sig_n", label: "noun", sampleRoots: [] }],
          wordCount: 1,
          tokens: 1,
          words: [
            {
              word: "tadad",
              count: 1,
              parse: "ta-da-d",
              morphs: [
                { form: "ta-", gloss: "2SG", kind: "prefix" },
                { form: "da", kind: "stem" },
                { form: "-d", gloss: "PST", kind: "suffix" },
              ],
            },
          ],
        },
      ],
    });
    render(<RootFinderView {...props(state)} />);
    fireEvent.click(screen.getAllByRole("treeitem")[0] as HTMLElement);
    const tree = screen.getByRole("tree");
    const stem = within(tree).getByText("da", { selector: "mark" });
    expect(stem.parentElement?.parentElement?.textContent).toBe("ta-da-d");
    expect(within(tree).getByTitle("2SG").textContent).toBe("ta-");
    expect(within(tree).getByTitle("PST").textContent).toBe("-d");
  });

  it("accepts and rejects one row from its own buttons", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept root stem2" }));
    expect(p.onAccept).toHaveBeenCalledWith("/p", [{ key: "k2" }]);
    fireEvent.click(screen.getByRole("button", { name: "Reject root stem0" }));
    expect(p.onReject).toHaveBeenCalledWith("/p", ["k0"]);
  });

  it("accepts the selected rows from a bar that appears with a selection", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    expect(screen.queryByRole("button", { name: /^Accept \d+ roots?$/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByLabelText("Select stem2"));
    fireEvent.click(screen.getByRole("button", { name: "Reject selected" }));
    expect(p.onReject).toHaveBeenCalledWith("/p", ["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: "Ignore words of selected" }));
    expect(p.onIgnore).toHaveBeenCalledWith("/p", ["k0", "k2"]);
    fireEvent.click(screen.getByRole("button", { name: "Accept 2 roots" }));
    expect(p.onAccept).toHaveBeenCalledWith("/p", [{ key: "k0" }, { key: "k2" }]);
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
    expect(p.onAccept).toHaveBeenCalledWith("/p", [
      { key: "k1", stem: "stemX", classId: "sig_v", gloss: "thing" },
    ]);
  });

  it("lists each class in the Edit form with up to three of its roots", () => {
    const nine = { id: "sig_n", label: "class 9/10", sampleRoots: ["nyumba", "ndege", "mbwa"] };
    const verb = { id: "sig_v", label: "verb", sampleRoots: [] };
    const p = props(
      base({
        rows: [{ ...row(0), classId: "sig_n", classLabel: "class 9/10", classes: [nine, verb] }],
        classes: [nine, verb],
      }),
    );
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    const form = screen.getByRole("form", { name: "Edit root" });
    const options = within(form)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toContain("class 9/10 (e.g. nyumba, ndege, mbwa)");
    expect(options).toContain("verb");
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
            docsUrl: "https://host.example/roots-docs",
            status: "idle",
            rows: [],
          }),
        )}
      />,
    );
    expect(screen.getByText(/does not offer root proposals yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Learn more/ }).getAttribute("href")).toBe(
      "https://host.example/roots-docs",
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

describe("RootFinderView windowing", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => row(i));

  it("draws a bounded number of rows for a large list", () => {
    render(<RootFinderView {...props(base({ rows: many(5000) }))} />);
    const drawn = screen.getAllByRole("treeitem").length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThanOrEqual(windowOf([{ top: 0, height: ROW_HEIGHT }], 0).end + 30);
    expect(screen.getByText("5,000 candidate roots".replace(",", "")).textContent).toContain(
      "5000",
    );
    expect(screen.queryByText("stem4999")).toBeNull();
  });

  it("keeps the list bounded when many rows are open, and scrolls to later rows", () => {
    render(<RootFinderView {...props(base({ rows: many(5000) }))} />);
    fireEvent.click(screen.getAllByRole("treeitem")[0] as HTMLElement);
    expect(screen.getAllByRole("treeitem").length).toBeLessThan(40);
    const viewport = document.querySelector(".vern-roots-viewport") as HTMLElement;
    viewport.scrollTop = 2000 * ROW_HEIGHT;
    fireEvent.scroll(viewport);
    expect(screen.getAllByRole("treeitem").length).toBeLessThan(40);
    expect(screen.queryByText("stem0")).toBeNull();
  });

  it("does not render the other rows again when one is selected or opened", () => {
    let reads = 0;
    const counted = (i: number): RootRowState => {
      const r = row(i);
      return Object.defineProperty({ ...r }, "stem", {
        enumerable: true,
        get() {
          reads++;
          return `stem${i}`;
        },
      });
    };
    const rows = [counted(0), counted(1), counted(2), counted(3)];
    render(<RootFinderView {...props(base({ rows }))} />);
    const settle = reads;
    expect(settle).toBeGreaterThan(0);
    fireEvent.click(screen.getByLabelText("Select stem3"));
    // Only stem3 renders again (its own reads); the three others are skipped.
    const perRow = settle / 4;
    expect(reads - settle).toBeLessThanOrEqual(perRow * 1.5 + 2);
    expect(VIEWPORT_HEIGHT).toBeGreaterThan(0);
  });

  const scrollTo = (top: number) => {
    const viewport = document.querySelector(".vern-roots-viewport") as HTMLElement;
    viewport.scrollTop = top;
    fireEvent.scroll(viewport);
  };

  it("keeps what was typed in a row's editor when the row scrolls out of the window and back", () => {
    render(<RootFinderView {...props(base({ rows: many(5000) }))} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Stem"), { target: { value: "stemTyped" } });
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "a gloss" } });
    scrollTo(2000 * ROW_HEIGHT);
    expect(screen.queryByLabelText("Stem")).toBeNull();
    scrollTo(0);
    expect((screen.getByLabelText("Stem") as HTMLInputElement).value).toBe("stemTyped");
    expect((screen.getByLabelText("Gloss") as HTMLInputElement).value).toBe("a gloss");
  });

  it("forgets the draft when the editor is closed", () => {
    render(<RootFinderView {...props(base())} />);
    const edit = () => screen.getByRole("button", { name: "Edit root stem0" });
    fireEvent.click(edit());
    fireEvent.change(screen.getByLabelText("Stem"), { target: { value: "stemTyped" } });
    fireEvent.click(edit());
    expect(screen.queryByLabelText("Stem")).toBeNull();
    fireEvent.click(edit());
    expect((screen.getByLabelText("Stem") as HTMLInputElement).value).toBe("stem0");
  });

  it("End and Home reach the last and first candidate of the whole list, which say where they are", () => {
    render(<RootFinderView {...props(base({ rows: many(5000) }))} />);
    const first = screen.getAllByRole("treeitem")[0] as HTMLElement;
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(first.getAttribute("aria-setsize")).toBe("5000");
    first.focus();
    fireEvent.keyDown(first, { key: "End" });
    const last = document.activeElement as HTMLElement;
    expect(last.textContent).toContain("stem4999");
    expect(last.getAttribute("aria-posinset")).toBe("5000");
    fireEvent.keyDown(last, { key: "Home" });
    expect((document.activeElement as HTMLElement).textContent).toContain("stem0");
    expect((document.activeElement as HTMLElement).getAttribute("aria-posinset")).toBe("1");
  });

  it("rows say where they are without any DOM write from the view", () => {
    const state = base({ rows: many(5000) });
    const { container, rerender } = render(<RootFinderView {...props(state)} />);
    const first = screen.getAllByRole("treeitem")[0] as HTMLElement;
    expect(first.getAttribute("aria-posinset")).toBe("1");
    expect(first.getAttribute("aria-setsize")).toBe("5000");
    // A layout effect that re-sets the attributes on a commit shows up as a mutation record, even for the same value.
    const watch = new MutationObserver(() => {});
    watch.observe(container, {
      attributes: true,
      subtree: true,
      attributeFilter: ["aria-posinset", "aria-setsize"],
    });
    rerender(<RootFinderView {...props(state)} />);
    expect(watch.takeRecords()).toHaveLength(0);
    watch.disconnect();
  });

  it("keeps an open editor's draft when a different row is accepted", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Stem"), { target: { value: "stemTyped" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept root stem1" }));
    expect(p.onAccept).toHaveBeenCalledWith("/p", [{ key: "k1" }]);
    expect((screen.getByLabelText("Stem") as HTMLInputElement).value).toBe("stemTyped");
    // Accepting the edited row itself closes its editor.
    fireEvent.click(screen.getByRole("button", { name: "Accept root stem0" }));
    expect(screen.queryByLabelText("Stem")).toBeNull();
  });

  it("Home at the top focuses the first candidate at once, and leaves no focus request behind", () => {
    render(<RootFinderView {...props(base({ rows: many(5000) }))} />);
    const items = screen.getAllByRole("treeitem");
    const third = items[2] as HTMLElement;
    third.focus();
    fireEvent.keyDown(third, { key: "Home" });
    expect((document.activeElement as HTMLElement).getAttribute("aria-posinset")).toBe("1");
    // A later render must not pull focus back to the first row.
    const other = screen.getAllByRole("treeitem")[4] as HTMLElement;
    other.focus();
    fireEvent.click(screen.getByLabelText("Select stem5"));
    expect(document.activeElement).toBe(other);
  });

  it("windowOf covers the viewport with overscan and an empty list", () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({
      top: i * ROW_HEIGHT,
      height: ROW_HEIGHT,
    }));
    const w = windowOf(items, 100 * ROW_HEIGHT);
    expect(w.start).toBeLessThanOrEqual(100);
    expect(w.end).toBeGreaterThan(100 + Math.floor(VIEWPORT_HEIGHT / ROW_HEIGHT));
    expect(w.end - w.start).toBeLessThan(40);
    expect(windowOf([], 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("ticks and drafts belong to the project they were made for (#654)", () => {
  const two = [
    { project: "/p", label: "Swahili" },
    { project: "/q", label: "Digo" },
  ];
  const of = (project: string) => base({ project, projects: two });
  const box = () => screen.getByRole("checkbox", { name: "Select stem0" }) as HTMLInputElement;

  it("shows none of them on another project's row with the same stem, nor on coming back", () => {
    const p = props(of("/p"));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(box());
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "for /p only" } });
    // The project changes between the tick and Accept.
    rerender(<RootFinderView {...p} state={of("/q")} />);
    expect(box().checked).toBe(false);
    expect(screen.queryByRole("button", { name: /^Accept \d/ })).toBeNull();
    expect(screen.queryByLabelText("Gloss")).toBeNull();
    rerender(<RootFinderView {...p} state={of("/p")} />);
    expect(box().checked).toBe(false);
    expect(screen.queryByLabelText("Gloss")).toBeNull();
    expect(p.onAccept).not.toHaveBeenCalled();
  });

  it("names the project its rows were shown for on every action", () => {
    const p = props(of("/q"));
    render(<RootFinderView {...p} />);
    fireEvent.click(box());
    fireEvent.click(screen.getByRole("button", { name: "Accept 1 root" }));
    expect(p.onAccept).toHaveBeenCalledWith("/q", [{ key: "k0" }]);
    fireEvent.click(box());
    fireEvent.click(screen.getByRole("button", { name: "Ignore words of selected" }));
    expect(p.onIgnore).toHaveBeenCalledWith("/q", ["k0"]);
  });
});

describe("RootFinderView notes dropped ticks and unfinished edits (#661)", () => {
  const reloaded = (project: string, label = "Swahili"): RootFinderState =>
    base({
      project,
      projects: [{ project, label }],
      status: "idle",
      rows: [],
      notes: [`${label} was reloaded, so its candidate roots were dropped.`],
    });
  const two = [
    { project: "/p", label: "Swahili" },
    { project: "/q", label: "Digo" },
  ];
  const of = (project: string, over: Partial<RootFinderState> = {}) =>
    base({ project, projects: two, ...over });
  const notesText = () => screen.queryAllByRole("note").map((n) => n.textContent ?? "");

  it("notes both dropped ticks and a half-typed edit (with stem and gloss) on reload", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByLabelText("Select stem2"));
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem1" }));
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "book" } });

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(screen.queryByLabelText("Gloss")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Accept \d/ })).toBeNull();
    expect(notesText()).toContain(
      'Cleared 2 ticks and your unfinished edit for stem1 (gloss "book").',
    );
  });

  it("notes only ticks when only rows were ticked on reload", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toContain("Cleared 1 tick.");
  });

  it("notes only an unfinished edit when only stem or class was changed on reload", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Class"), { target: { value: "sig_v" } });

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toContain("Cleared your unfinished edit for stem0.");
  });

  it("notes an unfinished edit when only the stem was changed on reload", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Stem"), { target: { value: "stemEdited" } });

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toContain("Cleared your unfinished edit for stem0.");
  });

  it("shows no extra dropped note for whitespace-only gloss or padded unchanged stem", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Stem"), { target: { value: "  stem0  " } });
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "   " } });

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);
  });

  it("keeps a fresh reload note when a filter debounce timer started before the reload fires", () => {
    vi.useFakeTimers();
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.change(screen.getByLabelText("Word filter (regular expression)"), {
      target: { value: "^k" },
    });
    // Reload arrives before the 250 ms debounce fires.
    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toContain("Cleared 1 tick.");
    act(() => void vi.advanceTimersByTime(300));
    expect(notesText()).toContain("Cleared 1 tick.");
  });

  it("shows no extra dropped note on reload when nothing was ticked or edited", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    // Opening Edit without changing any field does not count as lost typing.
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));

    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);
  });

  it("shows no dropped note when accepting a ticked or edited row", () => {
    const p = props(base());
    render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem1" }));
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "book" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept edited root" }));
    expect(p.onAccept).toHaveBeenCalledWith("/p", [
      { key: "k1", stem: "stem1", classId: "sig_n", gloss: "book" },
    ]);
    expect(notesText()).toEqual([]);
  });

  it("does not count ticked rows that were already rejected before reload", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByLabelText("Select stem1"));
    // Host removes stem0 after Reject; selected still holds its key internally.
    rerender(
      <RootFinderView
        {...p}
        state={base({
          project: "/p",
          projects: [{ project: "/p", label: "Swahili" }],
          rows: [row(1), row(2)],
        })}
      />,
    );
    rerender(<RootFinderView {...p} state={reloaded("/p-reloaded")} />);
    expect(notesText()).toContain("Cleared 1 tick.");
  });

  it("notes dropped ticks and draft when switching language A -> B, and clears the note on B -> A", () => {
    const p = props(of("/p"));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));
    fireEvent.click(screen.getByRole("button", { name: "Edit root stem0" }));
    fireEvent.change(screen.getByLabelText("Gloss"), { target: { value: "for /p only" } });

    rerender(<RootFinderView {...p} state={of("/q")} />);
    expect(notesText()).toEqual([
      'Cleared 1 tick and your unfinished edit for stem0 (gloss "for /p only") from Swahili.',
    ]);

    rerender(<RootFinderView {...p} state={of("/p")} />);
    expect(notesText()).toEqual([]);
  });

  it("notes dropped ticks when the last open project closes", () => {
    const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
    const { rerender } = render(<RootFinderView {...p} />);
    fireEvent.click(screen.getByLabelText("Select stem0"));

    rerender(
      <RootFinderView
        {...p}
        state={base({
          project: undefined,
          projects: [],
          status: "idle",
          rows: [],
          notes: [],
        })}
      />,
    );
    expect(notesText()).toEqual(["Cleared 1 tick from Swahili."]);
  });

  it("clears the dropped note when starting a new run, filtering, ticking, or editing", () => {
    vi.useFakeTimers();
    const runReloadScenario = (after: (showRows: () => void) => void) => {
      cleanup();
      const p = props(base({ project: "/p", projects: [{ project: "/p", label: "Swahili" }] }));
      const { rerender } = render(<RootFinderView {...p} />);
      fireEvent.click(screen.getByLabelText("Select stem0"));
      rerender(<RootFinderView {...p} state={reloaded("/p-new")} />);
      expect(notesText()).toContain("Cleared 1 tick.");
      const showRows = () =>
        rerender(
          <RootFinderView
            {...p}
            state={base({ project: "/p-new", projects: [{ project: "/p-new", label: "Swahili" }] })}
          />,
        );
      after(showRows);
      expect(notesText()).not.toContain("Cleared 1 tick.");
    };

    // 1. Find roots clears the note.
    runReloadScenario(() => {
      fireEvent.click(screen.getByRole("button", { name: "Find roots" }));
    });

    // 2. Ticking a new row clears the note.
    runReloadScenario((showRows) => {
      showRows();
      fireEvent.click(screen.getByLabelText("Select stem1"));
    });

    // 3. Opening Edit clears the note.
    runReloadScenario((showRows) => {
      showRows();
      fireEvent.click(screen.getByRole("button", { name: "Edit root stem1" }));
    });

    // 4. Changing the filter clears the note once sent.
    runReloadScenario(() => {
      fireEvent.change(screen.getByLabelText("Word filter (regular expression)"), {
        target: { value: "^k" },
      });
      act(() => void vi.advanceTimersByTime(300));
    });
  });
});
