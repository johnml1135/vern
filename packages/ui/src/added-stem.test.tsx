// @vitest-environment happy-dom
// A word built on an Added stem in the Analysis panel (vern#710, #711).
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Morph, WordAnalysis } from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalysisPanel } from "./AnalysisPanel.tsx";
import { interlinearOf } from "./interlinear.ts";
import type { AddedStem, PanelState } from "./protocol.ts";
import { sampleState } from "./sample.ts";

afterEach(cleanup);

const morph = (over: Partial<Morph>): Morph => ({
  form: "zog",
  formWs: "",
  headword: "zog",
  gloss: "tree",
  glossWs: "en",
  kind: "stem",
  guessed: false,
  entryId: "",
  formId: "",
  msaId: "",
  suppliedEntry: "pgl_one",
  ...over,
});
const wordOf = (m: Morph): WordAnalysis => ({
  word: "zog",
  detail: "full",
  status: "ok",
  analyses: [{ id: "a", index: 0, surface: "zog", morphs: [m], guessed: false }],
  capped: false,
  guessed: false,
  workSteps: 1,
  elapsedMs: 1,
});
const stem: AddedStem = {
  stem: "zog",
  gloss: "tree",
  classes: ["Noun"],
  file: ".pangloss/roots.id.json",
};
const state = (
  m: Morph,
  addedStems: Record<string, AddedStem> = { pgl_one: stem },
): PanelState => ({ ...sampleState, analysis: wordOf(m), addedStems });

const none = async () => undefined;
const click = () =>
  fireEvent.click(within(screen.getByRole("table", { name: "Analysis 1" })).getByRole("button"));
const card = () => screen.queryByRole("region", { name: "Added stem" });

describe("clicking an Added stem (#710)", () => {
  it("shows the stem's card: form, gloss, word class, file and the way to edit it", () => {
    const loadEntry = vi.fn(none);
    const edit = vi.fn();
    const update = vi.fn();
    const remove = vi.fn();
    render(
      <AnalysisPanel
        state={state(morph({}))}
        loadEntry={loadEntry}
        onEditStems={edit}
        onUpdateStem={update}
        onRemoveStem={remove}
      />,
    );
    expect(card()).toBeNull();
    click();
    const text = card()?.textContent ?? "";
    for (const part of ["zog", "tree", "Noun", ".pangloss/roots.id.json", "Added stem"])
      expect(text).toContain(part);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(update).toHaveBeenCalledWith("pgl_one");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(remove).toHaveBeenCalledWith("pgl_one");
    fireEvent.click(screen.getByRole("button", { name: "Edit the words added (for linguists)" }));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(loadEntry).not.toHaveBeenCalled();
  });

  it("shows the stem, not the FieldWorks entry it replaces, and names that entry", () => {
    const loadEntry = vi.fn(none);
    render(
      <AnalysisPanel
        state={{ ...state(morph({ entryId: "official" })), headwords: { official: "baca" } }}
        loadEntry={loadEntry}
      />,
    );
    click();
    expect(card()?.textContent).toContain("Used instead of the FieldWorks entry baca.");
    expect(loadEntry).not.toHaveBeenCalled();
  });

  it("follows an edit made while the card is open", () => {
    const view = render(<AnalysisPanel state={state(morph({}))} loadEntry={none} />);
    click();
    view.rerender(
      <AnalysisPanel
        state={state(morph({ gloss: "bush" }), { pgl_one: { ...stem, gloss: "bush" } })}
        loadEntry={none}
      />,
    );
    expect(card()?.textContent).toContain("bush");
    expect(card()?.textContent).not.toContain("tree");
  });

  it("says so when the stem was removed while the panel is open", () => {
    const view = render(<AnalysisPanel state={state(morph({}))} loadEntry={none} />);
    click();
    view.rerender(<AnalysisPanel state={state(morph({}), {})} loadEntry={none} />);
    expect(card()?.textContent).toContain("no longer among the words added");
    expect(card()?.textContent).not.toContain("Noun");
  });

  it("says the file of added words cannot be read, not that the stem is gone, and offers it", () => {
    const edit = vi.fn();
    render(
      <AnalysisPanel
        state={{
          ...state(morph({}), {}),
          addedStems: undefined,
          addedStemsUnreadable: ".pangloss/roots.id.json",
        }}
        loadEntry={none}
        onEditStems={edit}
      />,
    );
    click();
    const text = card()?.textContent ?? "";
    expect(text).toContain(".pangloss/roots.id.json, cannot be read");
    expect(text).not.toContain("no longer");
    fireEvent.click(screen.getByRole("button", { name: "Edit the words added (for linguists)" }));
    expect(edit).toHaveBeenCalledOnce();
  });

  it("marks a selection list made before the added stems changed", () => {
    const selection = { items: [], mode: "full" as const, done: 0, total: 0 };
    const view = render(<AnalysisPanel state={{ ...sampleState, selection }} loadEntry={none} />);
    const line = () => screen.queryByText("This list was analyzed before the added stems changed.");
    expect(line()).toBeNull();
    view.rerender(
      <AnalysisPanel
        state={{ ...sampleState, selection: { ...selection, stemsChanged: true } }}
        loadEntry={none}
      />,
    );
    expect(line()).not.toBeNull();
  });

  it("shows the stem with the analysed one's id, not another with the same form", () => {
    render(
      <AnalysisPanel
        state={state(morph({ suppliedEntry: "pgl_two" }), {
          pgl_one: stem,
          pgl_two: { ...stem, gloss: "bush" },
        })}
        loadEntry={none}
      />,
    );
    click();
    expect(card()?.textContent).toContain("bush");
    expect(card()?.textContent).not.toContain("tree");
  });
});

describe("the interlinear rows of an Added stem (#711)", () => {
  const rows = (m: Morph) => {
    const model = interlinearOf("zog", m.formWs, wordOf(m).analyses[0] as never, sampleState.ws, {
      official: "baca",
    });
    return Object.fromEntries(model.rows.map((r) => [r.key, r.cells[0]]));
  };

  it("uses the stem's own headword, not that of the FieldWorks entry it overrides", () => {
    expect(rows(morph({ entryId: "official" })).entries?.text).toBe("zog");
  });

  it("writes the stem in the project's vernacular, which the trace does not name", () => {
    const vern = sampleState.ws.find((w) => w.kind === "vern")?.id;
    const r = rows(morph({}));
    expect([r.word?.ws, r.morphemes?.ws, r.entries?.ws]).toEqual([vern, vern, vern]);
  });
});
