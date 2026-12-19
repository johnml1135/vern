// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { FeatureAbbreviations, LexiconSearchOutcome } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MorphemePicker,
  pickMatchedElementIndex,
  resolveFeatureDisplay,
} from "./MorphemePicker.tsx";
import type { MorphemeSearchReply } from "./protocol.ts";

afterEach(cleanup);

const abbrs: FeatureAbbreviations = {
  standard: [
    { abbreviation: "PST", fullForm: "past" },
    { abbreviation: "3", fullForm: "third person" },
    { abbreviation: "SG", fullForm: "singular" },
  ],
  grammar: [
    { abbreviation: "pst", fullForm: "past", standard: true },
    { abbreviation: "rat", standard: false },
  ],
  undefined: ["rat"],
};

const baseOutcome: LexiconSearchOutcome = {
  rows: [
    {
      entryGuid: "e-root",
      senseGuid: "s-root-1",
      msaGuid: "m-root-1",
      kind: "root",
      form: "சென்",
      citationForm: "செல்",
      allomorphs: ["சென்", "செல்"],
      gloss: "go",
      category: "v",
      features: ["V-lnt", "tense:pst", "rat"],
      matchedField: "allomorph",
      matchedSpans: [{ start: 0, end: 12 }],
      score: 0,
    },
    {
      entryGuid: "e-sfx",
      senseGuid: "s-sfx-1",
      msaGuid: "m-sfx-1",
      kind: "suffix",
      form: "-வில்லை",
      gloss: "NEG.PST",
      category: "v",
      slot: "negative-past",
      features: ["pst"],
      matchedField: "form",
      matchedSpans: [{ start: 1, end: 19 }],
      score: 0.1,
    },
  ],
  totalMatched: 2,
  didYouMean: null,
  counts: {
    kind: { root: 1, suffix: 1 },
    category: { v: 2 },
    slot: { "negative-past": 1 },
  },
};

const ws: WsInfo[] = [
  { id: "ta", kind: "vern", rtl: false, isDefault: true, ldml: "none" },
  { id: "en", kind: "analysis", rtl: false, isDefault: true, ldml: "none" },
];

describe("MorphemePicker helpers", () => {
  it("resolves standard, grammar, colon-prefixed, and undefined feature abbreviations", () => {
    expect(resolveFeatureDisplay("tense:pst", abbrs)).toEqual({
      raw: "tense:pst",
      fullForm: "past",
      isUndefined: false,
    });
    expect(resolveFeatureDisplay("rat", abbrs)).toEqual({
      raw: "rat",
      isUndefined: true,
    });
    expect(resolveFeatureDisplay("SG", abbrs)).toEqual({
      raw: "SG",
      fullForm: "singular",
      isUndefined: false,
    });
  });

  it("picks the best matching allomorph/feature element using UTF-8 spans and query", () => {
    expect(pickMatchedElementIndex(["சென்", "செல்"], [{ start: 0, end: 12 }], "செல்")).toBe(1);
    expect(pickMatchedElementIndex(["V-lnt", "num:pl"], [{ start: 4, end: 6 }], "pl")).toBe(1);
  });
});

describe("MorphemePicker", () => {
  it("searches on input, highlights Tamil UTF-8 spans cleanly, and supports keyboard nav + Esc", async () => {
    const onPick = vi.fn();
    const onChange = vi.fn();
    const onSearch = vi.fn(
      async (): Promise<MorphemeSearchReply> => ({
        kind: "ok",
        outcome: baseOutcome,
        featureAbbreviations: abbrs,
      }),
    );
    const { rerender } = render(
      <MorphemePicker value="" onChange={onChange} onSearch={onSearch} onPick={onPick} />,
    );
    const input = screen.getByRole("combobox", { name: "Morpheme" });
    fireEvent.change(input, { target: { value: "செல்" } });
    rerender(
      <MorphemePicker value="செல்" onChange={onChange} onSearch={onSearch} onPick={onPick} />,
    );

    const list = await screen.findByRole("listbox");
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(2);
    // Matched allomorph 'செல்' (index 1) and matched Tamil form 'வில்லை' (after '-') are highlighted
    const marks = Array.from(list.querySelectorAll("mark.vern-morpheme-match")).map(
      (m) => m.textContent,
    );
    expect(marks).toEqual(["செல்", "வில்லை"]);
    // Distinct citationForm is displayed
    expect(list.textContent).toContain("(செல்)");

    // Keyboard navigation: ArrowDown twice -> second row active -> Enter picks it
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(baseOutcome.rows[1]);
    expect(screen.queryByRole("listbox")).toBeNull();

    // Re-open with ArrowDown and close with Escape
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(await screen.findByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("renders features in small caps, dotted underline for undefined, tooltip, and inline full form when showFullFeatureNames is true", async () => {
    const onSearch = vi.fn(
      async (): Promise<MorphemeSearchReply> => ({
        kind: "ok",
        outcome: baseOutcome,
        featureAbbreviations: abbrs,
      }),
    );
    const { rerender } = render(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        showFullFeatureNames={false}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "செல்" },
    });
    rerender(
      <MorphemePicker
        value="செல்"
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        showFullFeatureNames={false}
      />,
    );
    await screen.findByRole("listbox");

    const pst = screen.getByText("tense:pst");
    expect(pst.className).toContain("vern-morpheme-feature");
    expect(pst.className).not.toContain("vern-morpheme-feature-undef");
    expect(pst.getAttribute("title")).toBe("tense:pst — past");

    const undef = screen.getByText("rat");
    expect(undef.className).toContain("vern-morpheme-feature-undef");
    expect(document.body.textContent).not.toContain("(past)");

    rerender(
      <MorphemePicker
        value="செல்"
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        showFullFeatureNames={true}
      />,
    );
    expect(document.body.textContent).toContain("(past)");
  });

  it("shows clickable Did you mean header row when didYouMean is non-null", async () => {
    const onChange = vi.fn();
    const onSearch = vi.fn(
      async ({ query }): Promise<MorphemeSearchReply> => ({
        kind: "ok",
        outcome: {
          ...baseOutcome,
          didYouMean: query === "நடந்த்" ? "நடத்து" : null,
        },
      }),
    );
    render(<MorphemePicker value="" onChange={onChange} onSearch={onSearch} onPick={() => {}} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "நடந்த்" },
    });
    const dym = await screen.findByRole("button", { name: /Did you mean/ });
    expect(dym.textContent).toContain("நடத்து");
    fireEvent.click(dym);
    expect(onChange).toHaveBeenCalledWith("நடத்து");
    expect(onSearch).toHaveBeenLastCalledWith(expect.objectContaining({ query: "நடத்து" }));
  });

  it("sends Match Case, Whole Word, and Kind/Category/Slot filter counts and supports lockedKind", async () => {
    const onSearch = vi.fn(
      async (): Promise<MorphemeSearchReply> => ({
        kind: "ok",
        outcome: baseOutcome,
      }),
    );
    const { rerender } = render(
      <MorphemePicker value="" onChange={() => {}} onSearch={onSearch} onPick={() => {}} />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "go" },
    });
    rerender(
      <MorphemePicker value="go" onChange={() => {}} onSearch={onSearch} onPick={() => {}} />,
    );
    await screen.findByRole("listbox");

    // Facet counts populate Kind, Category, Slot dropdowns
    const kindSelect = screen.getByLabelText("Kind") as HTMLSelectElement;
    expect(Array.from(kindSelect.options).map((o) => o.text)).toEqual([
      "All kinds",
      "root (1)",
      "suffix (1)",
    ]);
    const slotSelect = screen.getByLabelText("Slot") as HTMLSelectElement;
    expect(Array.from(slotSelect.options).map((o) => o.text)).toEqual([
      "All slots",
      "negative-past (1)",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Match Case" }));
    expect(onSearch).toHaveBeenLastCalledWith(expect.objectContaining({ matchCase: true }));

    fireEvent.click(screen.getByRole("button", { name: "Whole Word" }));
    expect(onSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({ matchCase: true, wholeWord: true }),
    );

    fireEvent.change(slotSelect, { target: { value: "negative-past" } });
    expect(onSearch).toHaveBeenLastCalledWith(expect.objectContaining({ slot: "negative-past" }));
  });

  it("hides Kind filter when lockedKind is set", () => {
    render(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={async () => ({ kind: "ok", outcome: baseOutcome })}
        onPick={() => {}}
        lockedKind="root"
      />,
    );
    expect(screen.queryByLabelText("Kind")).toBeNull();
    expect(screen.getByLabelText("Category")).toBeTruthy();
    expect(screen.getByLabelText("Slot")).toBeTruthy();
  });

  it("shows EntryCard on row hover/focus via onEntryGet highlighting senseId and msaId", async () => {
    const entry: Entry = {
      id: "e-root",
      headword: { ta: "செல்" },
      lexemeForm: { ta: "செல்" },
      morphType: { en: "root" },
      allomorphs: [{ id: "a1", form: { ta: "சென்" }, morphType: { en: "stem" } }],
      senses: [
        {
          id: "s-root-1",
          msaId: "m-root-1",
          gloss: { en: "go" },
          posAbbr: { en: "v" },
        },
        {
          id: "s-root-2",
          msaId: "m-root-2",
          gloss: { en: "pass" },
          posAbbr: { en: "v" },
        },
      ],
      entryRefs: [],
    };
    const onEntryGet = vi.fn(async () => entry);
    render(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={async () => ({ kind: "ok", outcome: baseOutcome })}
        onPick={() => {}}
        onEntryGet={onEntryGet}
        entryWs={ws}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "செல்" },
    });
    const list = await screen.findByRole("listbox");
    const opts = within(list).getAllByRole("option");
    expect(opts[0]).toBeDefined();
    if (opts[0]) fireEvent.mouseEnter(opts[0]);
    await screen.findByLabelText("Entry செல்");
    expect(onEntryGet).toHaveBeenCalledWith("e-root");
    const chosen = document.querySelectorAll('.vern-entry-sense[data-chosen="true"]');
    expect(chosen).toHaveLength(1);
    expect(chosen[0]?.textContent).toContain("go");
  });

  it("clears entryCache and loadedAbbrs when resetKey changes", async () => {
    const firstEntry: Entry = {
      id: "e-root",
      lexemeForm: { ta: "செல்" },
      headword: { ta: "செல்" },
      morphType: { en: "root" },
      allomorphs: [],
      senses: [{ id: "s1", msaId: "m1", gloss: { en: "before reload" }, posAbbr: { en: "v" } }],
      entryRefs: [],
    };
    const reloadedEntry: Entry = {
      id: "e-root",
      lexemeForm: { ta: "செல்" },
      headword: { ta: "செல்" },
      morphType: { en: "root" },
      allomorphs: [],
      senses: [{ id: "s1", msaId: "m1", gloss: { en: "after reload" }, posAbbr: { en: "v" } }],
      entryRefs: [],
    };
    const onEntryGet = vi
      .fn<(id: string) => Promise<Entry | undefined>>()
      .mockResolvedValueOnce(firstEntry)
      .mockResolvedValueOnce(reloadedEntry);
    const onSearch = vi
      .fn<() => Promise<MorphemeSearchReply>>()
      .mockResolvedValueOnce({
        kind: "ok",
        outcome: baseOutcome,
        featureAbbreviations: {
          grammar: [{ abbreviation: "pst", fullForm: "old past", standard: true }],
          standard: [],
          undefined: [],
        },
      })
      .mockResolvedValueOnce({ kind: "ok", outcome: baseOutcome });

    const { rerender } = render(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        onEntryGet={onEntryGet}
        entryWs={ws}
        resetKey={1}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "செல்" },
    });
    const list1 = await screen.findByRole("listbox");
    const opt1 = within(list1).getAllByRole("option")[0];
    if (opt1) fireEvent.mouseEnter(opt1);
    await screen.findByText("before reload");
    expect(screen.getByText("tense:pst").getAttribute("title")).toContain("old past");

    rerender(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        onEntryGet={onEntryGet}
        entryWs={ws}
        resetKey={2}
      />,
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "ச" },
    });
    const list2 = await screen.findByRole("listbox");
    expect(screen.getByText("tense:pst").getAttribute("title")).toBe("tense:pst");
    const opt2 = within(list2).getAllByRole("option")[0];
    if (opt2) fireEvent.mouseEnter(opt2);
    await screen.findByText("after reload");
    expect(onEntryGet).toHaveBeenCalledTimes(2);
  });

  it("renders an error alert cleanly when onSearch rejects", async () => {
    const onSearch = vi.fn(async () => {
      throw new Error("transport closed");
    });
    render(<MorphemePicker value="" onChange={() => {}} onSearch={onSearch} onPick={() => {}} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Morpheme" }), {
      target: { value: "go" },
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("transport closed");
  });

  it("forwards seed.limit to onSearch instead of hardcoding 50", async () => {
    const onSearch = vi.fn(
      async (): Promise<MorphemeSearchReply> => ({ kind: "ok", outcome: baseOutcome }),
    );
    render(
      <MorphemePicker
        value=""
        onChange={() => {}}
        onSearch={onSearch}
        onPick={() => {}}
        seed={{ query: "inff", limit: 8 }}
      />,
    );
    await screen.findByRole("listbox");
    expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ query: "inff", limit: 8 }));
  });
});
