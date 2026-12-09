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
    expect(container.querySelector(".vern-chip")?.getAttribute("data-tone")).toBe("ok");
  });

  it.each([
    [waefrathi, "unparsed"],
    [xqzvk, "not in alphabet"],
    [capword, "stopped (cap)"],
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

describe("AnalysisPanel interlinear tabs", () => {
  it("gives one tab per analysis and switches the block", () => {
    show(withWord(membacanya));
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    const first = screen.getByRole("list", { name: "Analysis 1" });
    expect(
      within(first)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["meⁿAVv", "bacareadv"]);
    fireEvent.click(tabs[1] as HTMLElement);
    expect(screen.getByRole("list", { name: "Analysis 2" })).toBeTruthy();
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
  });

  it("shows no tab strip for a single analysis", () => {
    show(withWord(membaca));
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("list", { name: "Analysis 1" })).toBeTruthy();
  });

  it("marks guessed morphs and puts the slot in a tooltip", () => {
    show(arabicState);
    const [stem, suffix] = within(screen.getByRole("list", { name: "Analysis 1" })).getAllByRole(
      "button",
    );
    expect(stem?.getAttribute("data-guessed")).toBe("false");
    expect(suffix?.getAttribute("title")).toBe("inflectional, slot Possessor (optional)");
    cleanup();
    show(withWord(membacaz));
    const roots = within(screen.getByRole("list", { name: "Analysis 1" })).getAllByRole("button");
    expect(roots[1]?.getAttribute("data-guessed")).toBe("true");
  });

  it("shows the null mark for an empty form or gloss", () => {
    const a = structuredClone(membaca);
    const m = a.analyses[0]?.morphs[0];
    if (!m) throw new Error("sample has morphs");
    m.form = "";
    m.gloss = "";
    show(withWord(a));
    expect(screen.getAllByText("∅")).toHaveLength(2);
  });

  it("hides the category row when no morph has a category", () => {
    const a = structuredClone(membaca);
    for (const m of a.analyses[0]?.morphs ?? []) delete m.category;
    const { container } = show(withWord(a));
    expect(container.querySelector(".vern-il-cat")).toBeNull();
  });
});

describe("AnalysisPanel right to left", () => {
  it("sets direction, language and font and isolates the markers", () => {
    const { container } = show(arabicState);
    const list = screen.getByRole("list", { name: "Analysis 1" });
    expect(list.getAttribute("dir")).toBe("rtl");
    const forms = container.querySelectorAll(".vern-il-form [lang='ar']");
    expect(forms).toHaveLength(2);
    const suffix = forms[1] as HTMLElement;
    expect(suffix.getAttribute("dir")).toBe("rtl");
    expect(suffix.style.fontFamily).toContain("Scheherazade New");
    expect(suffix.querySelector("bdi")?.textContent).toBe("-هم");
    const head = screen.getByRole("heading", { level: 2 }).querySelector("span") as HTMLElement;
    expect(head.getAttribute("dir")).toBe("rtl");
  });

  it("does not wrap left-to-right text in bdi", () => {
    const { container } = show(withWord(membaca));
    expect(container.querySelector("bdi")).toBeNull();
    expect(screen.getByRole("list", { name: "Analysis 1" }).getAttribute("dir")).toBe("ltr");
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
      "parsed (2)",
      "parsed (1)",
      "unparsed",
      "not in alphabet",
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
