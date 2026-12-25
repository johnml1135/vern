import {
  FakeEngine,
  type FakeEngineData,
  type LexiconSearchRow,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
import type { PickerRequest } from "@vern/extract/fwmd-api";
import { describe, expect, it, vi } from "vitest";
import {
  grammarFor,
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

  it("shows the headword beside another of the entry's forms", async () => {
    const engine = await fake({
      lexiconSearch: () =>
        outcome([row("sen", { citationForm: "sel" }), row("po", { citationForm: "po" })]),
    });
    const { qp } = setup(ok(engine));
    await settle();
    expect(qp.items.map((i) => i.description)).toEqual(["(sel) · sen-gloss · v", "po-gloss · v"]);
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

  it("registers the gloss and morpheme pickers, and takes them back", () => {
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
    expect(registered).toEqual(["gloss", "morpheme"]);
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
