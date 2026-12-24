// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Entry } from "@vern/fieldworks/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalysisPanel, shortGrammarId } from "./AnalysisPanel.tsx";
import { silfwLink } from "./EntryCard.tsx";
import type { PanelState } from "./protocol.ts";
import {
  arabicEntries,
  arabicState,
  capword,
  documentState,
  membaca,
  membacanya,
  membacaz,
  sampleEntries,
  sampleState,
  selectionState,
  waefrathi,
  xqzvk,
} from "./sample.ts";

afterEach(cleanup);

const none = async (_id: string): Promise<Entry | undefined> => undefined;
const show = (state: PanelState, loadEntry = none, extra = {}) =>
  render(<AnalysisPanel state={state} loadEntry={loadEntry} {...extra} />);
const withWord = (analysis: PanelState["analysis"]): PanelState => ({ ...sampleState, analysis });

describe("AnalysisPanel header and status", () => {
  it("shows the word in the vernacular font with a parsed (n) chip", () => {
    const { container } = show(withWord(membacanya));
    const heading = screen.getByRole("heading", { name: "membacanya" });
    const span = heading.querySelector("span") as HTMLElement;
    expect(span.getAttribute("lang")).toBe("id");
    expect(span.style.fontFamily).toContain("Charis");
    expect(screen.getByText("parsed (2)")).toBeTruthy();
    expect(container.querySelector(".vern-pill")?.getAttribute("data-tone")).toBe("ok");
  });

  it.each([
    [waefrathi, "not recognized"],
    [xqzvk, "has a letter this language does not use"],
    [capword, "too many possible readings; stopped"],
    [membacaz, "guessed (1)"],
  ])("labels %s", (analysis, label) => {
    show(withWord(analysis));
    expect(screen.getByText(label)).toBeTruthy();
  });

  it("asks for a word before there is one", () => {
    show({ ws: [] });
    expect(screen.getByText("Put the cursor in a word.")).toBeTruthy();
  });

  it("shows a host message", () => {
    show({ ws: [], message: "Vern: pick a project" });
    expect(screen.getByRole("alert").textContent).toBe("Vern: pick a project");
  });
});

const rowsOf = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent));

describe("AnalysisPanel interlinear tabs", () => {
  it("gives one tab per analysis, headed A1, A2, and switches the table", () => {
    show(withWord(membacanya));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["A1", "A2"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(rowsOf(screen.getByRole("table", { name: "Analysis 1" }))).toEqual([
      ["Word", "membacanya"],
      ["Morphemes", "meⁿ", "baca"],
      ["Lex. Entries", "meN", "baca"],
      ["Lex. Gloss", "AV", "read"],
      ["Lex. Gram. Info.", "v", "v"],
    ]);
    fireEvent.click(tabs[1] as HTMLElement);
    expect(rowsOf(screen.getByRole("table", { name: "Analysis 2" }))[3]).toEqual([
      "Lex. Gloss",
      "AV2",
      "read",
    ]);
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[1]?.id);
  });

  it("moves between tabs with the arrow keys, Home and End", () => {
    show(withWord(membacanya));
    const [a1, a2] = screen.getAllByRole("tab") as [HTMLElement, HTMLElement];
    a1.focus();
    fireEvent.keyDown(a1, { key: "ArrowRight" });
    expect(a2.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(a2);
    expect(a2.tabIndex).toBe(0);
    expect(a1.tabIndex).toBe(-1);
    fireEvent.keyDown(a2, { key: "ArrowRight" });
    expect(a1.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(a1, { key: "End" });
    expect(a2.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(a2, { key: "Home" });
    expect(a1.getAttribute("aria-selected")).toBe("true");
  });

  it("clamps the selected tab when a refresh brings fewer analyses", () => {
    const { rerender } = show(withWord(membacanya));
    fireEvent.click(screen.getAllByRole("tab")[1] as HTMLElement);
    expect(screen.getAllByRole("tab")[1]?.getAttribute("aria-selected")).toBe("true");
    rerender(<AnalysisPanel state={withWord(membaca)} loadEntry={none} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("table", { name: "Analysis 1" })).toBeTruthy();
  });

  it("shows the index's headwords, with affix markers, in the Lex. Entries row", () => {
    const heads = { "c0ea3a41-9c3c-4927-a464-82f99e378e8e": "meN-" };
    show({ ...withWord(membaca), headwords: heads });
    expect(rowsOf(screen.getByRole("table", { name: "Analysis 1" }))[2]).toEqual([
      "Lex. Entries",
      "meN-",
      "baca",
    ]);
  });

  it("shows a single A1 tab for a single analysis", () => {
    show(withWord(membaca));
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["A1"]);
    expect(screen.getByRole("table", { name: "Analysis 1" })).toBeTruthy();
  });

  it("marks guessed morphs and puts the slot in a tooltip", () => {
    const { container } = show(arabicState);
    const cells = container.querySelectorAll(".vern-il-morphemes .vern-il-col");
    expect(cells[0]?.getAttribute("data-guessed")).toBe("false");
    expect(cells[1]?.getAttribute("title")).toBe("inflectional, slot Possessor (optional)");
    cleanup();
    const guessed = show(withWord(membacaz));
    const roots = guessed.container.querySelectorAll(".vern-il-morphemes .vern-il-col");
    expect(roots[1]?.getAttribute("data-guessed")).toBe("true");
  });

  it("shows the null mark for an empty form and leaves a missing gloss empty", () => {
    const a = structuredClone(membaca);
    const m = a.analyses[0]?.morphs[0];
    if (!m) throw new Error("sample has morphs");
    m.form = "";
    m.gloss = "";
    show(withWord(a));
    expect(screen.getAllByText("∅")).toHaveLength(1);
    const table = screen.getByRole("table", { name: "Analysis 1" });
    expect(rowsOf(table)[1]).toEqual(["Morphemes", "∅", "baca"]);
    expect(rowsOf(table)[3]).toEqual(["Lex. Gloss", "", "read"]);
  });

  it("hides the category row when no morph has a category", () => {
    const a = structuredClone(membaca);
    for (const m of a.analyses[0]?.morphs ?? []) delete m.category;
    const { container } = show(withWord(a));
    expect(container.querySelector(".vern-il-gram")).toBeNull();
  });

  it("keeps the empty and loading states", () => {
    show({ ws: [], busy: true });
    expect(screen.getByText("Analyzing...")).toBeTruthy();
    cleanup();
    show(withWord(waefrathi));
    expect(screen.getByText("No analysis.")).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});

describe("AnalysisPanel right to left", () => {
  it("sets direction, language and font and isolates the markers", () => {
    const { container } = show(arabicState);
    const table = screen.getByRole("table", { name: "Analysis 1" });
    expect(table.getAttribute("dir")).toBe("rtl");
    const forms = container.querySelectorAll(".vern-il-morphemes [lang='ar']");
    expect(forms).toHaveLength(2);
    const suffix = forms[1] as HTMLElement;
    expect(suffix.getAttribute("dir")).toBe("rtl");
    expect(suffix.style.fontFamily).toContain("Scheherazade New");
    expect(suffix.querySelector("bdi")?.textContent).toBe("-هم");
    const head = screen.getByRole("heading", { level: 2 }).querySelector("span") as HTMLElement;
    expect(head.getAttribute("dir")).toBe("rtl");
    // The row labels stay left to right.
    expect(container.querySelector(".vern-il-label")?.getAttribute("dir")).toBe("ltr");
  });

  it("does not wrap left-to-right text in bdi", () => {
    const { container } = show(withWord(membaca));
    expect(container.querySelector("bdi")).toBeNull();
    expect(screen.getByRole("table", { name: "Analysis 1" }).getAttribute("dir")).toBe("ltr");
  });
});

describe("AnalysisPanel entry card on click", () => {
  const byId = async (id: string) => [...sampleEntries, ...arabicEntries].find((e) => e.id === id);

  it("loads the entry of the clicked morph and highlights the parse-chosen sense", async () => {
    const load = vi.fn(byId);
    show(withWord(membaca), load);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /meⁿ/ }));
    });
    expect(load).toHaveBeenCalledWith("c0ea3a41-9c3c-4927-a464-82f99e378e8e");
    const card = screen.getByRole("region", { name: "Entry meN-" });
    expect(within(card).getByText("Actor Voice (transitive verbs)")).toBeTruthy();
    const chosen = card.querySelector("[data-chosen='true']");
    expect(chosen?.textContent).toContain("AV");
  });

  it("looks a morpheme picked on the second analysis up in that analysis (#633)", async () => {
    const word = structuredClone(membacanya);
    const second = word.analyses[1]?.morphs[0];
    if (!second) throw new Error("sample has two analyses");
    // The samples' two analyses name the same first entry, so the second gets another of its own.
    second.entryId = "second-analysis-entry";
    const load = vi.fn(none);
    show(withWord(word), load);
    fireEvent.click(screen.getAllByRole("tab")[1] as HTMLElement);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /meⁿ/ }));
    });
    expect(load).toHaveBeenCalledExactlyOnceWith("second-analysis-entry");
    expect(screen.getByText("This entry is not in the project.")).toBeTruthy();
  });

  it("copies the silfw link built from the picked morph's entryId on the wire", async () => {
    const onCopyLink = vi.fn();
    // The loaded entry carries another id: only the wire's entryId may feed the link.
    const loadOther = async (id: string) => {
      const e = await byId(id);
      return e ? { ...e, id: "not-the-wire-guid" } : undefined;
    };
    show({ ...withWord(membaca), project: "Motif-J5-Indonesian" }, loadOther, { onCopyLink });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /meⁿ/ }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Copy silfw link" }));
    expect(onCopyLink).toHaveBeenCalledWith(
      silfwLink("Motif-J5-Indonesian", "c0ea3a41-9c3c-4927-a464-82f99e378e8e"),
    );
  });

  it("shows a note when the entry cannot be loaded", async () => {
    show(withWord(membaca), async () => {
      throw new Error("rpc down");
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /baca/ }));
    });
    expect(screen.getByRole("alert").textContent).toBe("Could not load this entry.");
  });

  it("keeps the picked morph highlighted after a refresh with fresh objects", async () => {
    const { rerender } = show(withWord(membaca), none);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /baca/ }));
    });
    const pressed = () =>
      screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent);
    expect(pressed()).toHaveLength(1);
    rerender(<AnalysisPanel state={withWord(structuredClone(membaca))} loadEntry={none} />);
    expect(pressed()).toHaveLength(1);
  });

  it("says so when the project has no such entry", async () => {
    show(withWord(membaca), none);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /baca/ }));
    });
    expect(screen.getByText("This entry is not in the project.")).toBeTruthy();
  });
});

describe("AnalysisPanel selection", () => {
  it("lists the words with status dots and shows progress", () => {
    const onShow = vi.fn();
    show(selectionState, none, { onShowWord: onShow });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    const items = within(screen.getByRole("region", { name: "Selection" })).getAllByRole("button");
    expect(items.map((b) => b.getAttribute("title"))).toEqual([
      expect.stringContaining("Parsed (2)"),
      expect.stringContaining("Parsed (1)"),
      expect.stringContaining("(no-parse)"),
      expect.stringContaining("(invalid-shape)"),
    ]);
    fireEvent.click(items[2] as HTMLElement);
    expect(onShow).toHaveBeenCalledWith("waefrathi");
  });

  it("lists a whole document as plain-parse words with status and signature", () => {
    show(documentState, none);
    const region = screen.getByRole("region", { name: "Selection" });
    expect(within(region).getByText("Document words (plain parse)")).toBeTruthy();
    expect(within(region).getAllByText(/parsed: \+\|x\+\?y/).length).toBeGreaterThan(0);
    expect(within(region).getAllByRole("listitem")).toHaveLength(4);
  });

  it("lists each reading of a selected word in full detail", () => {
    show(selectionState, none);
    const region = screen.getByRole("region", { name: "Selection" });
    expect(
      within(region).getByText(membacanya.analyses.map((a) => a.surface).join(" | ")),
    ).toBeTruthy();
  });

  it("notes words skipped for having no language marked, singular and plural, and hides the note when 0 or absent", () => {
    const view = show(selectionState, none);
    const region = () => screen.getByRole("region", { name: "Selection" });
    expect(within(region()).queryByText(/no language marked/)).toBeNull();

    view.rerender(
      <AnalysisPanel
        state={{
          ...selectionState,
          selection: {
            ...(selectionState.selection as NonNullable<PanelState["selection"]>),
            skippedNoLanguage: 0,
          },
        }}
        loadEntry={none}
      />,
    );
    expect(within(region()).queryByText(/no language marked/)).toBeNull();

    view.rerender(
      <AnalysisPanel
        state={{
          ...selectionState,
          selection: {
            ...(selectionState.selection as NonNullable<PanelState["selection"]>),
            skippedNoLanguage: 1,
          },
        }}
        loadEntry={none}
      />,
    );
    expect(within(region()).getByText("1 word with no language marked was skipped.")).toBeTruthy();

    view.rerender(
      <AnalysisPanel
        state={{
          ...selectionState,
          selection: {
            ...(selectionState.selection as NonNullable<PanelState["selection"]>),
            skippedNoLanguage: 3,
          },
        }}
        loadEntry={none}
      />,
    );
    expect(
      within(region()).getByText("3 words with no language marked were skipped."),
    ).toBeTruthy();

    view.rerender(
      <AnalysisPanel
        state={{
          ...selectionState,
          selection: {
            ...(selectionState.selection as NonNullable<PanelState["selection"]>),
            skippedNoLanguage: 1200,
          },
        }}
        loadEntry={none}
      />,
    );
    expect(
      within(region()).getByText("1,200 words with no language marked were skipped."),
    ).toBeTruthy();
  });
});

describe("AnalysisPanel selection across projects", () => {
  const arabic = {
    id: "ar",
    kind: "vern",
    rtl: true,
    isDefault: true,
    ldml: "none",
    fontFamily: "Scheherazade",
  } as const;
  const mixed: PanelState = {
    ...selectionState,
    selection: {
      mode: "full",
      done: 2,
      total: 2,
      items: [
        { word: "membaca", analysis: membaca, project: "Id" },
        { word: "كتب", analysis: membaca, project: "Ar" },
      ],
      projects: {
        Id: { name: "Indonesian", ws: selectionState.ws },
        Ar: { name: "Arabic", ws: [arabic] },
      },
    },
  };

  it("labels each item with its project when the list spans several", () => {
    show(mixed);
    const region = screen.getByRole("region", { name: "Selection" });
    expect(within(region).getByText("Indonesian")).toBeTruthy();
    expect(within(region).getByText("Arabic")).toBeTruthy();
  });

  it("draws each item with its own project's font and direction", () => {
    show(mixed);
    const region = screen.getByRole("region", { name: "Selection" });
    const id = within(region).getByText("membaca", { selector: "span[lang]" });
    const ar = within(region).getByText("كتب").closest("span") as HTMLElement;
    expect(id.getAttribute("lang")).toBe("id");
    expect(id.getAttribute("dir")).toBe("ltr");
    expect(id.style.fontFamily).toContain("Charis");
    expect(ar.getAttribute("lang")).toBe("ar");
    expect(ar.getAttribute("dir")).toBe("rtl");
    expect(ar.style.fontFamily).toContain("Scheherazade");
  });

  it("marks a closed project even when it is the only one", () => {
    const closed: PanelState = {
      ...mixed,
      selection: {
        ...(mixed.selection as NonNullable<PanelState["selection"]>),
        items: [{ word: "membaca", analysis: membaca, project: "Gone" }],
        projects: { Gone: { name: "Gone", ws: [], closed: true } },
      },
    };
    show(closed);
    expect(screen.getByText("Gone (closed)")).toBeTruthy();
  });

  it("shows no project label when the list has one project", () => {
    const one: PanelState = {
      ...mixed,
      selection: {
        ...(mixed.selection as NonNullable<PanelState["selection"]>),
        items: (mixed.selection?.items ?? []).map((it) => ({ ...it, project: "Id" })),
      },
    };
    show(one);
    const region = screen.getByRole("region", { name: "Selection" });
    expect(within(region).queryByText("Indonesian")).toBeNull();
    expect(region.querySelector(".vern-sel-project")).toBeNull();
  });
});

describe("grammar id", () => {
  it("shows the short form, muted, with the full id as the title", () => {
    const id = "pg1:8f3a0c5e1b7d4a96c2e0f1d3b5a79e48:2c1d9e0a47b3f5d6:0.39.21+55253ad82f7b";
    const { container } = show(withWord({ ...membaca, grammarId: id }));
    const el = container.querySelector(".vern-panel-grammar") as HTMLElement;
    expect(el.textContent).toBe("8f3a0c5e 0.39.21+55253ad82f7b");
    expect(el.getAttribute("title")).toBe(id);
  });

  it("shows nothing without one, and falls back to the raw text for an odd id", () => {
    const { container } = show(withWord(membaca));
    expect(container.querySelector(".vern-panel-grammar")).toBeNull();
    expect(shortGrammarId("odd")).toBe("odd");
  });
});
