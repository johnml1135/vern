import type { PickerRequest } from "@fwmd/editor/vscode-api";
import {
  FakeEngine,
  type FakeEngineData,
  type LexiconSearchRow,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import {
  grammarFor,
  lexiconLinkHref,
  type PickerGrammar,
  type PickerHost,
  type PickerItem,
  pickerGrammars,
  pickFromLexicon,
  registerPickers,
} from "./fwmd-pickers.ts";

const row = (form: string, more: Partial<LexiconSearchRow> = {}): LexiconSearchRow => ({
  kind: "root",
  form,
  gloss: `${form}-gloss`,
  category: "v",
  senseGuid: `sense-${form}`,
  matchedField: "form",
  matchedSpans: [],
  score: 0,
  ...more,
});

const outcome = (rows: LexiconSearchRow[], didYouMean: string | null = null, total?: number) => ({
  rows,
  totalMatched: total ?? rows.length,
  didYouMean,
  counts: { kind: {}, category: {}, slot: {} },
});

const tam: PickerGrammar = {
  project: "/tam",
  name: "tam",
  ws: [
    { id: "ta", kind: "vern" },
    { id: "en", kind: "analysis" },
  ],
};
const swh: PickerGrammar = {
  project: "/swh",
  name: "swh",
  ws: [
    { id: "swh", kind: "vern" },
    { id: "en", kind: "analysis" },
  ],
};

function quickPick() {
  const on: Record<string, ((v?: string) => void)[]> = {
    value: [],
    accept: [],
    hide: [],
    button: [],
  };
  const listen = (name: string) => (f: (v?: string) => void) => {
    on[name]?.push(f);
    return { dispose() {} };
  };
  const qp = {
    title: "",
    placeholder: "",
    value: "",
    busy: false,
    items: [] as PickerItem[],
    activeItems: [] as PickerItem[],
    selectedItems: [] as PickerItem[],
    shown: false,
    show() {
      qp.shown = true;
    },
    hide() {
      for (const f of on.hide ?? []) f();
    },
    dispose() {},
    onDidChangeValue: listen("value"),
    onDidAccept: listen("accept"),
    onDidHide: listen("hide"),
    onDidTriggerItemButton: listen("button"),
    type(value: string) {
      qp.value = value;
      for (const f of on.value ?? []) f(value);
    },
    press(item: PickerItem | undefined) {
      for (const f of on.button ?? []) f({ item, button: item?.buttons?.[0] } as never);
    },
    accept(item: PickerItem | undefined) {
      qp.selectedItems = item ? [item] : [];
      for (const f of on.accept ?? []) f();
    },
    labels: () => qp.items.map((i) => i.label),
  };
  return qp;
}

async function fake(data: Partial<FakeEngineData>): Promise<FakeEngine> {
  const engine = new FakeEngine({ analyses: {}, known: [], ...data });
  await engine.loadProject("/tam");
  return engine;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(
  engine: Result<PanGlossEngine> | Promise<Result<PanGlossEngine>>,
  more: Partial<PickerHost> = {},
  request: Partial<PickerRequest> = {},
) {
  const qp = quickPick();
  const host: PickerHost = {
    createQuickPick: () => qp as never,
    projectChosen: () => true,
    grammars: async () => [tam],
    engine: async () => engine,
    costTable: async () => undefined,
    pickProject: () => {},
    addProject: () => {},
    addIcon: { id: "add" } as never,
    ...more,
  };
  const result = pickFromLexicon(
    { kind: "gloss", lang: "en", word: "w", morpheme: "go", ...request },
    host,
  );
  return { qp, result };
}

const ok = (engine: PanGlossEngine): Result<PanGlossEngine> => ({ ok: true, value: engine });

describe("FieldWorks Markdown pickers", () => {
  it("searches for the morpheme and keeps PanGloss's order", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("z"), row("a"), row("m")], null, 90),
    });
    const { qp, result } = setup(ok(engine));
    await settle();
    expect(engine.lexiconSearchCalls[0]?.query).toBe("go");
    expect(qp.labels()).toEqual(["z", "a", "m", "The first 3 of 90: type more to narrow."]);
    expect(qp.items[0]?.description).toBe("z-gloss · v");
    expect(qp.title).toBe("Pick a gloss from tam");
    // VS Code would otherwise hide or reorder rows PanGloss matched by gloss, allomorph or a typo.
    expect(qp.items.every((i) => i.alwaysShow)).toBe(true);
    expect((qp as { sortByLabel?: boolean }).sortByLabel).toBe(false);
    qp.accept(qp.items[1]);
    await expect(result).resolves.toEqual({ gloss: "a-gloss", pos: "v", guid: "sense-a" });
  });

  it("gives a morpheme pick the row's form too", async () => {
    const engine = await fake({ lexiconSearch: () => outcome([row("a")]) });
    const { qp, result } = setup(ok(engine), {}, { kind: "morpheme", lang: "ta" });
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      text: "a",
      gloss: "a-gloss",
      pos: "v",
      guid: "sense-a",
    });
  });

  it("shows the headword as the label and the matched form beside it when they differ (#642)", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([row("sen", { citationForm: "sel" }), row("po", { citationForm: "po" })]),
    });
    const { qp } = setup(ok(engine));
    await settle();
    expect(qp.items.map((i) => i.label)).toEqual(["sel", "po"]);
    expect(qp.items.map((i) => i.description)).toEqual(["(sen) · sen-gloss · v", "po-gloss · v"]);
  });

  it("searches without the line's morpheme separators and keeps them on the pick", async () => {
    const engine = await fake({ lexiconSearch: () => outcome([row("um")]) });
    const { qp, result } = setup(ok(engine), {}, { kind: "morpheme", morpheme: "=um-" });
    await settle();
    expect(engine.lexiconSearchCalls[0]?.query).toBe("um");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      text: "=um-",
      gloss: "=um-gloss-",
      pos: "=v-",
      guid: "sense-um",
    });
  });

  it("starts from the word when the request has no morpheme", async () => {
    const engine = await fake({ lexiconSearch: () => outcome([]) });
    const { qp } = setup(ok(engine), {}, { morpheme: undefined, word: "went" });
    await settle();
    expect(qp.value).toBe("went");
    expect(qp.labels()).toEqual(['Nothing in tam matches "went".']);
  });

  it("gives a morpheme pick no guid for a sense with no gloss", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("a", { gloss: undefined })]),
    });
    const { qp, result } = setup(ok(engine), {}, { kind: "morpheme", lang: "ta" });
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ text: "a", pos: "v" });
  });

  it("gives no guid for a row without a sense", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("Ravi", { senseGuid: undefined, gloss: undefined })]),
    });
    const { qp, result } = setup(ok(engine));
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ pos: "v" });
  });

  it("preselects the current sense", async () => {
    const engine = await fake({ lexiconSearch: () => outcome([row("a"), row("b")]) });
    const { qp } = setup(ok(engine), {}, { currentGuid: "SENSE-B" });
    await settle();
    expect(qp.activeItems.map((i) => i.label)).toEqual(["b"]);
  });

  it("searches for PanGloss's did-you-mean when it is picked", async () => {
    const engine = await fake({
      lexiconSearch: (q) => outcome([row(q)], q === "go" ? "goo" : null),
    });
    const { qp } = setup(ok(engine));
    await settle();
    expect(qp.labels()[0]).toBe("Did you mean goo?");
    qp.accept(qp.items[0]);
    await settle();
    expect(qp.value).toBe("goo");
    expect(qp.labels()).toEqual(["goo"]);
  });

  it("drops the answer for text the person has since changed, and cancels its request", async () => {
    const answers: (() => void)[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const engine = await fake({});
    engine.lexiconSearch = (q, opts) => {
      signals.push(opts?.signal);
      return new Promise((r) => answers.push(() => r({ ok: true, value: outcome([row(q)]) })));
    };
    const { qp } = setup(ok(engine));
    await settle();
    qp.type("gon");
    expect(signals[0]?.aborted).toBe(true);
    answers[1]?.();
    await settle();
    answers[0]?.();
    await settle();
    expect(qp.labels()).toEqual(["gon"]);
  });

  it("is shown at once, busy, and says the grammar is loading", async () => {
    let load: (r: Result<PanGlossEngine>) => void = () => {};
    const engine = await fake({ lexiconSearch: (q) => outcome([row(q)]) });
    const { qp } = setup(
      new Promise((r) => {
        load = r;
      }),
    );
    expect(qp.shown).toBe(true);
    await settle();
    expect(qp.busy).toBe(true);
    expect(qp.labels()).toEqual(["Loading the grammar of tam..."]);
    qp.type("gone");
    load(ok(engine));
    await settle();
    expect(engine.lexiconSearchCalls.map((c) => c.query)).toEqual(["gone"]);
    expect(qp.busy).toBe(false);
  });

  it("says why there is nothing to pick", async () => {
    const engine = await fake({
      lexiconSearch: () => ({ ok: false, error: { code: "internal", message: "it broke" } }),
    });
    const load = vi.fn(async () => ok(engine));
    const none = setup(ok(engine), { projectChosen: () => false, engine: load });
    const other = setup(ok(engine), { engine: load }, { lang: "fr" });
    const unloaded = setup({ ok: false, error: { code: "no_binary", message: "no pangloss" } });
    const failed = setup(ok(engine));
    await settle();
    expect(none.qp.labels()[0]).toContain("No FieldWorks project is chosen");
    expect(other.qp.labels()[0]).toContain('No open project has the language "fr"');
    expect(load).not.toHaveBeenCalled();
    expect(unloaded.qp.labels()).toEqual(["The grammar could not be loaded: no pangloss"]);
    expect(failed.qp.labels()).toEqual(["The dictionary could not be searched: it broke"]);
    failed.qp.accept(failed.qp.items[0]);
    failed.qp.hide();
    await expect(failed.result).resolves.toBeNull();
  });

  it("offers to add a project when none has the line's language (#604, #607)", async () => {
    const addProject = vi.fn();
    const engine = await fake({});
    const { qp, result } = setup(ok(engine), { addProject }, { lang: "fr" });
    await settle();
    expect(qp.items[0]?.label).toBe('No open project has the language "fr"');
    expect(qp.items[0]?.detail).toContain("add another FieldWorks project");
    expect(JSON.stringify(qp.items)).not.toContain("vern.");
    qp.accept(qp.items[0]);
    expect(addProject).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toBeNull();
  });

  it("gives the missing-language message a button that adds a project (#604)", async () => {
    const addProject = vi.fn();
    const { qp, result } = setup(ok(await fake({})), { addProject }, { lang: "fr" });
    await settle();
    expect(qp.items[0]?.buttons?.map((b) => b.tooltip)).toEqual(["Add Another FieldWorks Project"]);
    qp.press(qp.items[0]);
    expect(addProject).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toBeNull();
  });

  it("offers a Pick a FieldWorks Project button and Enter action when no project is open (#604)", async () => {
    const pickViaButton = vi.fn();
    const a = setup(ok(await fake({})), {
      projectChosen: () => false,
      pickProject: pickViaButton,
    });
    await settle();
    expect(a.qp.items[0]?.label).toBe("No FieldWorks project is chosen.");
    expect(a.qp.items[0]?.detail).toContain("pick a FieldWorks project");
    expect(a.qp.items[0]?.buttons?.map((b) => b.tooltip)).toEqual(["Pick a FieldWorks Project"]);
    a.qp.press(a.qp.items[0]);
    expect(pickViaButton).toHaveBeenCalledTimes(1);
    await expect(a.result).resolves.toBeNull();

    const pickViaEnter = vi.fn();
    const b = setup(ok(await fake({})), {
      grammars: async () => [],
      pickProject: pickViaEnter,
    });
    await settle();
    b.qp.accept(b.qp.items[0]);
    expect(pickViaEnter).toHaveBeenCalledTimes(1);
    await expect(b.result).resolves.toBeNull();
  });

  it("ignores Enter until the rows for the newer text are there", async () => {
    const answers: (() => void)[] = [];
    const engine = await fake({});
    engine.lexiconSearch = (q) =>
      new Promise((r) => answers.push(() => r({ ok: true, value: outcome([row(q)]) })));
    const { qp, result } = setup(ok(engine));
    await settle();
    answers[0]?.();
    await settle();
    qp.type("gon");
    qp.accept(qp.items[0]);
    answers[1]?.();
    await settle();
    expect(qp.labels()).toEqual(["gon"]);
    qp.accept(qp.items[0]);
    await expect(result).resolves.toMatchObject({ gloss: "gon-gloss" });
  });

  it("closes an open list when the pickers are taken back", async () => {
    let provider: ((r: PickerRequest) => Promise<unknown>) | undefined;
    const qp = quickPick();
    const reg = registerPickers(
      {
        registerPicker: (_: string, p: typeof provider) => {
          provider = p;
          return { dispose() {} };
        },
      },
      {
        createQuickPick: () => qp as never,
        projectChosen: () => false,
      } as unknown as PickerHost,
    );
    const result = provider?.({ kind: "gloss" });
    reg?.dispose();
    await expect(result).resolves.toBeNull();
  });

  it("returns null when closed, even while loading", async () => {
    const { qp, result } = setup(new Promise(() => {}));
    await settle();
    qp.hide();
    await expect(result).resolves.toBeNull();
  });

  it("takes the project that holds the language, the chosen one among several", () => {
    const both = [tam, swh];
    expect(grammarFor({ kind: "morpheme", lang: "swh" }, both)).toBe(swh);
    expect(grammarFor({ kind: "gloss", lang: "en" }, both)).toBe(tam);
    expect(grammarFor({ kind: "gloss" }, both)).toBe(tam);
    const english: PickerGrammar = { project: "/en", name: "en", ws: [{ id: "en", kind: "vern" }] };
    expect(grammarFor({ kind: "gloss", lang: "en" }, [english, tam])).toBe(tam);
    expect(grammarFor({ kind: "morpheme", lang: "en" }, [tam, english])).toBe(english);
  });

  it("reads the project of the example's language, not of the gloss's", () => {
    const both = [tam, swh];
    expect(grammarFor({ kind: "gloss", lang: "en", exampleLang: "swh" }, both)).toBe(swh);
    expect(grammarFor({ kind: "morpheme", lang: "ta", exampleLang: "swh" }, both)).toBe(swh);
    // No open project has the example's language, though one glosses in the line's.
    expect(grammarFor({ kind: "gloss", lang: "en", exampleLang: "fr" }, both)).toBeUndefined();
  });

  it("names the example's language when no open project has it", async () => {
    const engine = await fake({});
    const { qp } = setup(ok(engine), {}, { lang: "en", exampleLang: "fr" });
    await settle();
    expect(qp.labels()).toEqual(['No open project has the language "fr"']);
  });

  it("registers the gloss, morpheme and link pickers, and takes them back", () => {
    const registered: string[] = [];
    const reg = registerPickers(
      {
        registerPicker: (kind: string) => {
          registered.push(kind);
          return { dispose: () => void registered.splice(registered.indexOf(kind), 1) };
        },
      },
      {} as PickerHost,
    );
    expect(registered).toEqual(["gloss", "morpheme", "link"]);
    reg?.dispose();
    expect(registered).toEqual([]);
    expect(registerPickers({ apiVersion: 1 }, {} as PickerHost)).toBeUndefined();
  });
});

describe("pickers with private-use languages (#646)", () => {
  const project = (name: string, tag: string): PickerGrammar => ({
    project: `/${name}`,
    name,
    ws: [{ id: tag, kind: "vern" }],
  });
  const abc = project("abc", "qaa-x-abc");
  const def = project("def", "qaa-x-def");

  it("takes the project of the language, not the chosen one with another", () => {
    const request = { kind: "morpheme", lang: "qaa-x-def" } as const;
    expect(grammarFor(request, [abc, def])?.name).toBe("def");
    expect(grammarFor(request, [abc])).toBeUndefined();
  });

  it("says no open project has the language, and loads no grammar", async () => {
    const engine = vi.fn(async () => ok(await fake({})));
    const { qp } = setup(
      ok(await fake({})),
      { grammars: async () => [abc], engine },
      { kind: "morpheme", lang: "qaa-x-def" },
    );
    await settle();
    expect(qp.labels()).toEqual(['No open project has the language "qaa-x-def"']);
    expect(engine).not.toHaveBeenCalled();
  });
});

describe("the pickers' projects (#677)", () => {
  it("are each under the name the window gives them, not the grammar's", () => {
    const ws = [{ id: "ta", kind: "vern" as const }];
    const got = pickerGrammars(
      [{ project: "/s/1/tam.fwdata" }, { project: "/s/2/tam.fwdata" }],
      () => ({ name: "tam", index: { ws: () => ws } }),
      { label: (p) => (p === "/s/1/tam.fwdata" ? "tam (tam)" : "tam (tam-old)") },
    );
    expect(got.map((g) => g.name)).toEqual(["tam (tam)", "tam (tam-old)"]);
  });
});

const multiWsTam: PickerGrammar = {
  project: "/tam",
  name: "tam",
  ws: [
    { id: "ta", kind: "vern" },
    { id: "id", kind: "vern" },
    { id: "en", kind: "analysis" },
    { id: "fr", kind: "analysis" },
    { id: "de", kind: "analysis" },
  ],
};

describe("Pick gloss passes glossWs and surfaces fallback WS (#641)", () => {
  it("passes request.lang as glossWs for gloss picks, not for morpheme picks", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("go", { gloss: "aller", glossWs: "fr" })]),
    });
    const glossPick = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "fr" },
    );
    await settle();
    expect(engine.lexiconSearchCalls[0]?.opts.glossWs).toBe("fr");
    glossPick.qp.hide();

    const morphPick = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "morpheme", lang: "ta" },
    );
    await settle();
    expect(engine.lexiconSearchCalls[1]?.opts.glossWs).toBeUndefined();
    morphPick.qp.hide();
  });

  it("prefers glosses[requestedGlossWs] over a different row.gloss and writes it", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("செல்", {
            gloss: "go",
            glossWs: "en",
            glosses: { en: "go", fr: "aller" },
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "fr", morpheme: "செல்" },
    );
    await settle();
    expect(qp.items[0]?.description).toBe("aller · v");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ gloss: "aller", pos: "v", guid: "sense-செல்" });
  });

  it("surfaces row.glossWs when PanGloss fell back to a different writing system", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("செல்", {
            gloss: "go",
            glossWs: "en",
            glosses: { en: "go" },
          }),
          row("வா", {
            gloss: "venir",
            glossWs: "fr",
            glosses: { fr: "venir" },
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "fr", morpheme: "செல்" },
    );
    await settle();
    expect(qp.items.map((i) => i.description)).toEqual(["go [en] · v", "venir · v"]);
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ gloss: "go", pos: "v", guid: "sense-செல்" });
  });

  it("omits glossWs when request.lang is empty or whitespace-only", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("go", { gloss: "go", glossWs: "en" })]),
    });
    const empty = setup(ok(engine), {}, { kind: "gloss", lang: "", currentGuid: "   " });
    await settle();
    expect(engine.lexiconSearchCalls).toHaveLength(1);
    expect(engine.lexiconSearchCalls[0]?.opts.glossWs).toBeUndefined();
    empty.qp.hide();

    const ws = setup(ok(engine), {}, { kind: "gloss", lang: "   " });
    await settle();
    expect(engine.lexiconSearchCalls[1]?.opts.glossWs).toBeUndefined();
    ws.qp.hide();
  });

  it("matches glosses keys case-insensitively and skips empty values", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("செல்", {
            gloss: "aller",
            glossWs: "fr",
            glosses: { en: "go", fr: "aller" },
          }),
          row("வா", {
            gloss: "venir",
            glossWs: "fr",
            glosses: { "pt-br": "ir", en: "" },
          }),
        ]),
    });
    const enUpper = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "EN", morpheme: "செல்" },
    );
    await settle();
    expect(enUpper.qp.items.map((i) => i.description)).toEqual(["go · v", "venir [fr] · v"]);
    enUpper.qp.accept(enUpper.qp.items[0]);
    await expect(enUpper.result).resolves.toEqual({ gloss: "go", pos: "v", guid: "sense-செல்" });

    const ptGrammar: PickerGrammar = {
      project: "/tam",
      name: "tam",
      ws: [
        { id: "ta", kind: "vern" },
        { id: "pt-BR", kind: "analysis" },
      ],
    };
    const pt = setup(
      ok(engine),
      { grammars: async () => [ptGrammar] },
      { kind: "gloss", lang: "pt-BR", morpheme: "வா" },
    );
    await settle();
    expect(pt.qp.items[1]?.description).toBe("ir · v");
    pt.qp.accept(pt.qp.items[1]);
    await expect(pt.result).resolves.toEqual({ gloss: "ir", pos: "v", guid: "sense-வா" });
  });

  it("omits guid when gloss is absent even if senseGuid is present", async () => {
    const engine = await fake({
      lexiconRows: [
        row("செல்", {
          entryGuid: "e1",
          senseGuid: "s1",
          gloss: "go",
          glosses: { en: "go" },
        }),
      ],
    });
    const { qp, result } = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "de", morpheme: "செல்" },
    );
    await settle();
    expect(qp.items[0]?.description).toBe("v");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ pos: "v" });
  });
});

describe("Pick morpheme shows headword/lexemeForm and homograph (#642)", () => {
  it("shows headword without citationForm, lists matched allomorph, and writes lexemeForm", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("சென்", {
            headword: "செல்",
            lexemeForm: "செல்",
            gloss: "go",
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      {},
      { kind: "morpheme", lang: "ta", morpheme: "சென்-" },
    );
    await settle();
    expect(qp.items[0]?.label).toBe("செல்");
    expect(qp.items[0]?.description).toBe("(சென்) · go · v");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      text: "செல்-",
      gloss: "go-",
      pos: "v-",
      guid: "sense-சென்",
    });
  });

  it("disambiguates homographs above zero without doubling existing digits", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("ba", { headword: "ba", homograph: 0 }),
          row("ba", { headword: "ba", homograph: 2 }),
          row("ta2", { headword: "ta2", homograph: 2 }),
        ]),
    });
    const { qp } = setup(ok(engine));
    await settle();
    expect(qp.items.map((i) => i.label)).toEqual(["ba", "ba2", "ta2"]);
  });

  it("writes lexemeForm instead of circumfix display form or affixed form", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("ke ... an", { headword: "ke ... an", lexemeForm: "ke-an", gloss: "NMLZ" }),
          row("ta-", { headword: "ta", lexemeForm: "ta", gloss: "TA" }),
        ]),
    });
    const a = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "morpheme", lang: "id", morpheme: "ke-an" },
    );
    await settle();
    expect(a.qp.items[0]?.label).toBe("ke ... an");
    a.qp.accept(a.qp.items[0]);
    await expect(a.result).resolves.toMatchObject({ text: "ke-an" });

    const b = setup(ok(engine), {}, { kind: "morpheme", lang: "en", morpheme: "ta-" });
    await settle();
    expect(b.qp.items[1]?.label).toBe("ta");
    expect(b.qp.items[1]?.description).toBe("(ta-) · TA · v");
    b.qp.accept(b.qp.items[1]);
    await expect(b.result).resolves.toMatchObject({ text: "ta-" });
  });

  it("preserves affix markers when picking an affix into an empty or unhyphenated cell", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("-கள்", { headword: "கள்", lexemeForm: "கள்", gloss: "PL" }),
          row("ta-", { headword: "ta", lexemeForm: "ta", gloss: "TA" }),
        ]),
    });
    const suffix = setup(ok(engine), {}, { kind: "morpheme", lang: "ta", morpheme: "" });
    await settle();
    suffix.qp.accept(suffix.qp.items[0]);
    await expect(suffix.result).resolves.toMatchObject({ text: "-கள்" });

    const prefix = setup(ok(engine), {}, { kind: "morpheme", lang: "ta", morpheme: "ta" });
    await settle();
    prefix.qp.accept(prefix.qp.items[1]);
    await expect(prefix.result).resolves.toMatchObject({ text: "ta-" });
  });
});

describe("Pick gloss fetches a recorded sense outside the first 50 rows (#643)", () => {
  it("fetches and pins currentGuid at the top when missing from the returned rows", async () => {
    const recorded = row("go-rare", { senseGuid: "sense-99", gloss: "go.rare" });
    const engine = await fake({
      lexiconSearch: (_q, opts) => {
        if (opts?.senseGuids?.length) {
          return opts.senseGuids[0]?.toLowerCase() === "sense-99"
            ? outcome([recorded])
            : outcome([]);
        }
        return outcome([row("z"), row("a"), row("m")], null, 90);
      },
    });
    const { qp } = setup(
      ok(engine),
      { grammars: async () => [multiWsTam] },
      { kind: "gloss", lang: "fr", currentGuid: "SENSE-99" },
    );
    await settle();
    expect(engine.lexiconSearchCalls).toHaveLength(2);
    expect(engine.lexiconSearchCalls[1]?.query).toBe("");
    expect(engine.lexiconSearchCalls[1]?.opts.senseGuids).toEqual(["SENSE-99"]);
    expect(engine.lexiconSearchCalls[1]?.opts.glossWs).toBe("fr");
    expect(qp.labels()).toEqual([
      "go-rare",
      "z",
      "a",
      "m",
      "The first 3 of 90: type more to narrow.",
    ]);
    expect(qp.activeItems.map((i) => i.label)).toEqual(["go-rare"]);
  });

  it("does not make a follow-up call when currentGuid is already present or after typing a new query", async () => {
    const engine = await fake({
      lexiconSearch: (q) =>
        q === "go" ? outcome([row("a"), row("b", { senseGuid: "sense-b" })]) : outcome([row("x")]),
    });
    const { qp } = setup(ok(engine), {}, { kind: "gloss", lang: "en", currentGuid: "sense-b" });
    await settle();
    expect(engine.lexiconSearchCalls).toHaveLength(1);
    expect(qp.activeItems.map((i) => i.label)).toEqual(["b"]);

    qp.type("eat");
    await settle();
    expect(engine.lexiconSearchCalls).toHaveLength(2);
    expect(engine.lexiconSearchCalls[1]?.opts.senseGuids).toBeUndefined();
    expect(qp.labels()).toEqual(["x"]);
  });

  it("shows normal rows when the follow-up sense lookup fails or returns empty", async () => {
    const engine = await fake({
      lexiconSearch: (_q, opts) =>
        opts?.senseGuids?.length
          ? { ok: false, error: { code: "internal", message: "boom" } }
          : outcome([row("a")]),
    });
    const { qp } = setup(ok(engine), {}, { kind: "gloss", currentGuid: "missing-guid" });
    await settle();
    expect(qp.labels()).toEqual(["a"]);
    expect(qp.activeItems).toEqual([]);
  });

  it("drops a stale follow-up sense lookup after the user changes the query", async () => {
    let finishPinned: () => void = () => {};
    const engine = await fake({});
    engine.lexiconSearch = (q, opts) => {
      if (opts?.senseGuids?.length) {
        return new Promise((r) => {
          finishPinned = () => r({ ok: true, value: outcome([row("stale-pinned")]) });
        });
      }
      return Promise.resolve({ ok: true, value: outcome([row(q)]) });
    };
    const { qp } = setup(ok(engine), {}, { kind: "gloss", currentGuid: "sense-99" });
    await settle();
    qp.type("new");
    await settle();
    finishPinned();
    await settle();
    expect(qp.labels()).toEqual(["new"]);
  });
});

describe("Pick gloss hints when the picked sense belongs to another entry (#604)", () => {
  it("emits a non-blocking hint and still returns the pick when exact entry differs", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: (q) => {
        if (q === "பார") {
          return outcome([
            row("பார", {
              entryGuid: "entry-see",
              matchKind: "exact",
              matchedField: "form",
            }),
          ]);
        }
        return outcome([
          row("சென்", {
            headword: "செல்",
            lexemeForm: "செல்",
            entryGuid: "entry-go",
            gloss: "go",
            matchKind: "exact",
            matchedField: "gloss",
          }),
        ]);
      },
    });
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "gloss", lang: "en", morpheme: "பார-" },
    );
    await settle();
    qp.type("go");
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({ gloss: "go-", pos: "v-", guid: "sense-சென்" });
    await settle();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(
      'Picked sense is from "செல்", which does not match the written morpheme "பார".',
    );
  });

  it("stays quiet when picked entry matches an exact match from PanGloss (even via allomorph)", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("சென்", {
            headword: "செல்",
            entryGuid: "ENTRY-GO",
            matchKind: "exact",
            matchedField: "allomorph",
          }),
          row("செல்", {
            headword: "செல்",
            entryGuid: "entry-go",
            senseGuid: "sense-2",
            gloss: "walk",
            matchKind: "exact",
            matchedField: "form",
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "gloss", lang: "en", morpheme: "செல்" },
    );
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toMatchObject({ guid: "sense-சென்" });
    await settle();
    expect(info).not.toHaveBeenCalled();
    expect(engine.lexiconSearchCalls).toHaveLength(1);
  });

  it("stays quiet when PanGloss has no exact form match (fuzzy or gloss-only exact)", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("செல்", {
            entryGuid: "entry-go",
            matchKind: "fuzzy",
            matchedField: "form",
          }),
          row("other", {
            entryGuid: "entry-other",
            matchKind: "exact",
            matchedField: "gloss",
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "gloss", lang: "en", morpheme: "சல்" },
    );
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toMatchObject({ guid: "sense-செல்" });
    await settle();
    expect(info).not.toHaveBeenCalled();
  });

  it("stays quiet for morpheme picks and when written morpheme is absent", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("other", { entryGuid: "entry-other", matchKind: "exact", matchedField: "form" }),
        ]),
    });
    const morph = setup(ok(engine), { info }, { kind: "morpheme", lang: "ta", morpheme: "செல்" });
    await settle();
    morph.qp.accept(morph.qp.items[0]);
    await morph.result;
    await settle();
    expect(info).not.toHaveBeenCalled();

    const noMorph = setup(ok(engine), { info }, { kind: "gloss", lang: "en", morpheme: undefined });
    await settle();
    noMorph.qp.accept(noMorph.qp.items[0]);
    await noMorph.result;
    await settle();
    expect(info).not.toHaveBeenCalled();
  });

  it("checks beyond the first 50 rows when initial search was truncated", async () => {
    const info = vi.fn();
    const engine = await fake({});
    engine.lexiconSearch = (_q, opts) => {
      if (opts?.senseGuids?.length) {
        return Promise.resolve({
          ok: true,
          value: outcome([
            row("செல்", {
              entryGuid: "entry-late",
              senseGuid: "sense-late",
              gloss: "late",
            }),
          ]),
        });
      }
      if (opts?.entryGuids?.[0] === "entry-late") {
        return Promise.resolve({
          ok: true,
          value: outcome([
            row("செல்", {
              entryGuid: "entry-late",
              matchKind: "exact",
              matchedField: "form",
            }),
          ]),
        });
      }
      return Promise.resolve({
        ok: true,
        value: outcome(
          [
            row("செல்", {
              entryGuid: "entry-first",
              matchKind: "exact",
              matchedField: "form",
            }),
          ],
          null,
          80,
        ),
      });
    };
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "gloss", lang: "en", morpheme: "செல்", currentGuid: "sense-late" },
    );
    await settle();
    expect(qp.activeItems[0]?.row?.senseGuid).toBe("sense-late");
    qp.accept(qp.activeItems[0]);
    await expect(result).resolves.toMatchObject({ gloss: "late", guid: "sense-late" });
    await settle();
    expect(info).not.toHaveBeenCalled();
  });

  it("stays quiet when the truncated entryGuids verification fails", async () => {
    const info = vi.fn();
    const engine = await fake({});
    engine.lexiconSearch = (_q, opts) => {
      if (opts?.senseGuids?.length) {
        return Promise.resolve({
          ok: true,
          value: outcome([
            row("செல்", {
              entryGuid: "entry-late",
              senseGuid: "sense-late",
              gloss: "late",
            }),
          ]),
        });
      }
      if (opts?.entryGuids?.length) {
        return Promise.resolve({ ok: false, error: { code: "internal", message: "boom" } });
      }
      return Promise.resolve({
        ok: true,
        value: outcome(
          [
            row("செல்", {
              entryGuid: "entry-first",
              matchKind: "exact",
              matchedField: "form",
            }),
          ],
          null,
          80,
        ),
      });
    };
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "gloss", lang: "en", morpheme: "செல்", currentGuid: "sense-late" },
    );
    await settle();
    qp.accept(qp.activeItems[0]);
    await expect(result).resolves.toMatchObject({ gloss: "late", guid: "sense-late" });
    await settle();
    expect(info).not.toHaveBeenCalled();
  });
});

describe("lexiconLinkHref (FWMD R-L3-1)", () => {
  it("builds literal ASCII and homograph-suffixed hrefs", () => {
    expect(lexiconLinkHref("palit")).toBe("/lexicon/palit");
    expect(lexiconLinkHref("palit", 0)).toBe("/lexicon/palit");
    expect(lexiconLinkHref("palit", -1)).toBe("/lexicon/palit");
    expect(lexiconLinkHref("palit", 2)).toBe("/lexicon/palit(2)");
    expect(lexiconLinkHref("palit2", 2)).toBe("/lexicon/palit2(2)");
  });

  it("keeps Unicode letters and morpheme separators literal", () => {
    expect(lexiconLinkHref("தமிழ்")).toBe("/lexicon/தமிழ்");
    expect(lexiconLinkHref("é")).toBe("/lexicon/é");
    expect(lexiconLinkHref("தமிழ்", 3)).toBe("/lexicon/தமிழ்(3)");
    expect(lexiconLinkHref("-um=")).toBe("/lexicon/-um=");
  });

  it("percent-encodes URL/path-breaking ASCII chars, control chars, and embedded parens", () => {
    expect(lexiconLinkHref("kick the bucket")).toBe("/lexicon/kick%20the%20bucket");
    expect(lexiconLinkHref("a/b#c?d%e")).toBe("/lexicon/a%2Fb%23c%3Fd%25e");
    expect(lexiconLinkHref('<a\\b"c>', 1)).toBe("/lexicon/%3Ca%5Cb%22c%3E(1)");
    expect(lexiconLinkHref("foo(bar)", 2)).toBe("/lexicon/foo%28bar%29(2)");
    expect(lexiconLinkHref("a\tb\rc\nd\x00e\x1ff\x7fg")).toBe("/lexicon/a%09b%0Dc%0Ad%00e%1Ff%7Fg");
  });
});

describe("FWMD dictionary link picker (#549)", () => {
  it("returns href, text, entry guid, and title without gloss or pos", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("palit-form", {
            headword: "palit",
            homograph: 2,
            entryGuid: "11111111-2222-3333-4444-555555555555",
            senseGuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            gloss: "exchange",
            category: "v",
          }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "link", query: "palit", lang: "en", morpheme: undefined, word: undefined },
    );
    await settle();
    expect(qp.title).toBe("Pick a dictionary entry from tam");
    expect(qp.value).toBe("palit");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      href: "/lexicon/palit(2)",
      text: "palit",
      guid: "11111111-2222-3333-4444-555555555555",
      title: "exchange",
    });
    await settle();
    expect(info).not.toHaveBeenCalled();
  });

  it("omits title when gloss is absent or empty and omits guid when entryGuid is absent", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("no-gloss", {
            headword: "தமிழ்",
            entryGuid: "e-nogloss",
            gloss: undefined,
          }),
          row("empty-gloss", {
            headword: "é",
            entryGuid: undefined,
            gloss: "",
          }),
        ]),
    });
    const a = setup(
      ok(engine),
      {},
      { kind: "link", query: "", morpheme: undefined, word: undefined },
    );
    await settle();
    a.qp.accept(a.qp.items[0]);
    await expect(a.result).resolves.toEqual({
      href: "/lexicon/தமிழ்",
      text: "தமிழ்",
      guid: "e-nogloss",
    });

    const b = setup(
      ok(engine),
      {},
      { kind: "link", query: "", morpheme: undefined, word: undefined },
    );
    await settle();
    b.qp.accept(b.qp.items[1]);
    await expect(b.result).resolves.toEqual({
      href: "/lexicon/é",
      text: "é",
    });
  });

  it("does not strip morpheme separators from query and ignores word/morpheme", async () => {
    const engine = await fake({ lexiconSearch: () => outcome([row("-um=")]) });
    const { qp, result } = setup(
      ok(engine),
      {},
      { kind: "link", query: "-um=", morpheme: "=ignored-", word: "ignored" },
    );
    await settle();
    expect(qp.value).toBe("-um=");
    expect(engine.lexiconSearchCalls[0]?.query).toBe("-um=");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      href: "/lexicon/-um=",
      text: "-um=",
      title: "-um=-gloss",
    });
  });

  it("deduplicates multi-sense rows by entryGuid while keeping rows without entryGuid distinct", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("run", { entryGuid: "ENTRY-1", senseGuid: "s1", gloss: "move fast" }),
          row("run", { entryGuid: "entry-1", senseGuid: "s2", gloss: "operate" }),
          row("run", { entryGuid: "entry-1", senseGuid: "s3", gloss: "flow" }),
          row("bare1", { entryGuid: undefined, senseGuid: "s4", gloss: "first" }),
          row("bare2", { entryGuid: undefined, senseGuid: "s5", gloss: "second" }),
          row("walk", { entryGuid: "entry-2", senseGuid: "s6", gloss: "step" }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      {},
      { kind: "link", query: "run", morpheme: undefined, word: undefined },
    );
    await settle();
    expect(qp.labels()).toEqual(["run", "bare1", "bare2", "walk"]);
    expect(qp.items[0]?.description).toBe("move fast · v");
    qp.accept(qp.items[0]);
    await expect(result).resolves.toEqual({
      href: "/lexicon/run",
      text: "run",
      guid: "ENTRY-1",
      title: "move fast",
    });
  });

  it("pins currentGuid by entryGuid (not senseGuid)", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("first", { entryGuid: "entry-1", senseGuid: "entry-2" }),
          row("second", { entryGuid: "ENTRY-2", senseGuid: "sense-2" }),
        ]),
    });
    const { qp } = setup(
      ok(engine),
      {},
      { kind: "link", query: "f", currentGuid: "entry-2", morpheme: undefined, word: undefined },
    );
    await settle();
    expect(qp.activeItems.map((i) => i.label)).toEqual(["second"]);
    expect(engine.lexiconEntryCalls).toHaveLength(0);
  });

  it("hydrates and pins currentGuid via lexiconEntry when outside the first 50 rows", async () => {
    const engine = await fake({
      lexiconSearch: () => outcome([row("a", { entryGuid: "entry-a" })], null, 80),
      lexiconEntry: (opts) => {
        if (opts?.entryIds?.[0]?.toLowerCase() === "entry-rare") {
          return {
            entries: [
              {
                id: "entry-rare",
                headword: { ta: "அரிது" },
                lexemeForm: { ta: "அரிது" },
                homograph: 2,
                morphType: { en: "root" },
                allomorphs: [],
                msas: [],
                senses: [
                  {
                    id: "sense-rare",
                    gloss: { en: "rare" },
                    posAbbr: { en: "adj" },
                  },
                ],
              },
            ],
          };
        }
        return { entries: [] };
      },
    });
    const { qp, result } = setup(
      ok(engine),
      {},
      {
        kind: "link",
        query: "a",
        currentGuid: "ENTRY-RARE",
        morpheme: undefined,
        word: undefined,
      },
    );
    await settle();
    expect(engine.lexiconEntryCalls).toHaveLength(1);
    expect(engine.lexiconEntryCalls[0]?.entryIds).toEqual(["ENTRY-RARE"]);
    expect(qp.labels()).toEqual(["அரிது2", "a", "The first 1 of 80: type more to narrow."]);
    expect(qp.items[0]?.description).toBe("rare · adj");
    expect(qp.activeItems.map((i) => i.label)).toEqual(["அரிது2"]);
    qp.accept(qp.activeItems[0]);
    await expect(result).resolves.toEqual({
      href: "/lexicon/அரிது(2)",
      text: "அரிது",
      guid: "entry-rare",
      title: "rare",
    });
  });

  it("ignores non-matching, failing, or missing lexiconEntry when pinning a link", async () => {
    const wrongEngine = await fake({
      lexiconSearch: () => outcome([row("a", { entryGuid: "entry-a" })]),
      lexiconEntry: () => ({
        entries: [
          {
            id: "entry-wrong",
            headword: { ta: "wrong" },
            lexemeForm: { ta: "wrong" },
            morphType: { en: "root" },
            allomorphs: [],
            msas: [],
            senses: [],
          },
        ],
      }),
    });
    const wrong = setup(
      ok(wrongEngine),
      {},
      {
        kind: "link",
        query: "a",
        currentGuid: "entry-missing",
        morpheme: undefined,
        word: undefined,
      },
    );
    await settle();
    expect(wrong.qp.labels()).toEqual(["a"]);
    expect(wrong.qp.activeItems).toEqual([]);
    wrong.qp.hide();

    const failEngine = await fake({
      lexiconSearch: () => outcome([row("a", { entryGuid: "entry-a" })]),
      lexiconEntry: () => ({ ok: false, error: { code: "internal", message: "boom" } }),
    });
    const failed = setup(
      ok(failEngine),
      {},
      {
        kind: "link",
        query: "a",
        currentGuid: "entry-missing",
        morpheme: undefined,
        word: undefined,
      },
    );
    await settle();
    expect(failed.qp.labels()).toEqual(["a"]);
    expect(failed.qp.activeItems).toEqual([]);
    failed.qp.hide();

    const noCapEngine = await fake({
      lexiconSearch: () => outcome([row("a", { entryGuid: "entry-a" })]),
    });
    const noCap = setup(
      ok(noCapEngine),
      {},
      {
        kind: "link",
        query: "a",
        currentGuid: "entry-missing",
        morpheme: undefined,
        word: undefined,
      },
    );
    await settle();
    expect(noCap.qp.labels()).toEqual(["a"]);
    expect(noCapEngine.lexiconEntryCalls).toHaveLength(0);
    noCap.qp.hide();
  });

  it("drops a stale lexiconEntry hydration after the user types a new query", async () => {
    let finishHydration: () => void = () => {};
    const engine = await fake({
      lexiconSearch: (q) => outcome([row(q, { entryGuid: `entry-${q}` })]),
      lexiconEntry: () => ({ entries: [] }),
    });
    engine.lexiconEntry = () =>
      new Promise((r) => {
        finishHydration = () =>
          r({
            ok: true,
            value: {
              entries: [
                {
                  id: "entry-rare",
                  headword: { ta: "stale" },
                  lexemeForm: { ta: "stale" },
                  morphType: { en: "root" },
                  allomorphs: [],
                  msas: [],
                  senses: [],
                },
              ],
            },
          });
      });
    const { qp } = setup(
      ok(engine),
      {},
      {
        kind: "link",
        query: "old",
        currentGuid: "entry-rare",
        morpheme: undefined,
        word: undefined,
      },
    );
    await settle();
    qp.type("new");
    await settle();
    finishHydration();
    await settle();
    expect(qp.labels()).toEqual(["new"]);
  });

  it("routes by request.lang, falls back to the chosen project, and never passes glossWs", async () => {
    const both = [tam, swh];
    expect(grammarFor({ kind: "link", lang: "swh" }, both)).toBe(swh);
    expect(grammarFor({ kind: "link", lang: "en" }, both)).toBe(tam);
    expect(grammarFor({ kind: "link", lang: "fr" }, both)).toBe(tam);
    expect(grammarFor({ kind: "link" }, both)).toBe(tam);
    expect(grammarFor({ kind: "link", lang: "fr" }, [])).toBeUndefined();

    const engine = await fake({
      lexiconSearch: () => outcome([row("go", { entryGuid: "e1", gloss: "aller", glossWs: "fr" })]),
    });
    const { qp } = setup(
      ok(engine),
      { grammars: async () => [multiWsTam, swh] },
      { kind: "link", lang: "fr", query: "go", morpheme: undefined, word: undefined },
    );
    await settle();
    expect(qp.title).toBe("Pick a dictionary entry from tam");
    expect(engine.lexiconSearchCalls[0]?.opts.glossWs).toBeUndefined();
    qp.hide();
  });

  it("skips writtenFormExact hint even when morpheme is present in request", async () => {
    const info = vi.fn();
    const engine = await fake({
      lexiconSearch: () =>
        outcome([
          row("other", { entryGuid: "entry-other", matchKind: "exact", matchedField: "form" }),
        ]),
    });
    const { qp, result } = setup(
      ok(engine),
      { info },
      { kind: "link", query: "other", lang: "en", morpheme: "written-" },
    );
    await settle();
    qp.accept(qp.items[0]);
    await expect(result).resolves.toMatchObject({ href: "/lexicon/other", guid: "entry-other" });
    await settle();
    expect(info).not.toHaveBeenCalled();
  });
});
