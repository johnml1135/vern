import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AcceptItem,
  type CheckVerdict,
  type ClassChoice,
  FakeEngine,
  type LexiconReport,
  type PanGlossEngine,
  posSignature,
  type Result,
  readRoots,
  SpellEngine,
  type StemChoice,
  type StemClassEntry,
} from "@vern/engine";
import { stringSource } from "@vern/extract";
import { afterEach, describe, expect, it } from "vitest";
import { saveNotice, saveStems } from "./added-stems.ts";
import { DEFAULT_SEVERITY } from "./spell-checker.ts";
import {
  type AddedStemsPort,
  glossOf,
  SpellController,
  type SpellDoc,
  type StemFormUi,
} from "./spell-controller.ts";

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const PROPER = posSignature({ id: "pn", label: "proper noun" }, 1);
const VERB = posSignature({ id: "v", label: "verb" }, 2);
const choice = (
  stem: string,
  cls = NOUN,
  properNoun = false,
  ...more: (typeof NOUN)[]
): StemChoice => ({
  ...(properNoun ? { properNoun: [cls.id] } : {}),
  stem,
  classes: [cls, ...more],
  info: Object.fromEntries(
    [cls, ...more].map((k) => [k.id, { name: k.pos?.label ?? "", parts: [], sampleRoots: [] }]),
  ),
  parse: { morphemes: [stem], rootIndex: 0 },
});

/** A view of an engine with some members replaced; the rest are bound to the original (it has private fields). */
const over = (e: PanGlossEngine, repl: Record<string, unknown>): PanGlossEngine =>
  new Proxy(e, {
    get: (t, k) => {
      if (typeof k === "string" && k in repl) return repl[k];
      const v = Reflect.get(t, k, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });

const entry = (
  id: string,
  label: string,
  entryCount: number,
  properNoun = false,
): StemClassEntry => ({
  id: `sig_${id.repeat(64)}`,
  pos: { id: label, label },
  features: [],
  mpr: [],
  canonicalEncoding: label,
  info: { name: label, parts: [], sampleRoots: [] },
  entryCount,
  ...(properNoun ? { properNoun: true as const } : {}),
});

const doc: SpellDoc = { key: "file:///a.txt", version: 1 };

interface Setup {
  stems?: Record<string, StemChoice[]>;
  stemsPerCall?: number;
  suggestions?: string[];
  previewParses?: (w: string, s: string, c: string) => boolean;
  /** Make `check` say the word is a dictionary's "misspelled". */
  dictionary?: boolean;
  noPort?: boolean;
  /** The fake's `inventory`: absent = `--describe` lacks stemClasses; "none" = answer omits them. */
  stemClasses?: StemClassEntry[] | "none";
  wrap?: (e: PanGlossEngine) => PanGlossEngine;
}

async function setup(o: Setup = {}) {
  const fake = new FakeEngine({
    analyses: {},
    known: [],
    suggestions: { bad: o.suggestions ?? [] },
    ...(o.stems || o.previewParses ? { stems: o.stems ?? {} } : {}),
    ...(o.stemClasses !== undefined ? { stemClasses: o.stemClasses } : {}),
    ...(o.stemsPerCall !== undefined ? { stemsPerCall: o.stemsPerCall } : {}),
    ...(o.previewParses ? { previewParses: o.previewParses } : {}),
  });
  await fake.loadProject("/p");
  let engine: PanGlossEngine = fake;
  if (o.dictionary)
    engine = over(fake, {
      check: async (): Promise<Result<CheckVerdict[]>> => ({
        ok: true,
        value: [{ status: "misspelled", source: "dictionary" }],
      }),
      checkStamped: async () => ({
        ok: true,
        value: { verdicts: [{ status: "misspelled", source: "dictionary" }] },
      }),
    });
  if (o.wrap) engine = o.wrap(engine);
  const adds: [string, AcceptItem][] = [];
  const opened: string[] = [];
  const logs: string[] = [];
  const port: AddedStemsPort = {
    add: async (p, item) => {
      adds.push([p, item]);
      return { ok: true, value: { added: true } };
    },
    edit: async (p) => {
      opened.push(p);
      return true;
    },
  };
  const spell = new SpellEngine(engine);
  const source = stringSource("bad");
  const c = new SpellController<SpellDoc>({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 0 }),
    eligible: () => true,
    prepare: async () => ({
      source,
      outline: {
        format: { kind: "plain" },
        length: 3,
        blocks: [{ start: 0, end: 3, key: "b0", definitions: [], openDivs: [] }],
        frontMatterEnd: 0,
        indexAt: () => 0,
      },
      headText: "",
      routingKey: "test",
      caretBlocks: [0],
      visibleBlocks: [0],
      hasEditors: true,
      isActive: true,
      readBlockWords: async () => ({
        ok: true,
        value: {
          words: [{ text: "bad", start: 0, end: 3, project: "/p" }],
          unrouted: { unrouted: 0, unroutedLanguages: [], noLanguageWords: 0, dictionaryTags: [] },
        },
      }),
    }),
    spellOf: async () => spell,
    publish: () => {},
    clear: () => {},
    log: (l) => logs.push(l),
    previewDebounceMs: 0,
    ...(o.noPort ? {} : { addedStems: port }),
  });
  c.schedule(doc, 0);
  // The run is debounced through LatestOnly; wait for the finding.
  for (let i = 0; i < 50 && c.findings(doc.key).length === 0; i++)
    await new Promise((r) => setTimeout(r, 5));
  return { c, fake, adds, opened, logs };
}

const ui = (over: Partial<StemFormUi> & { stem?: string; gloss?: string; cls?: typeof NOUN }) => {
  const notes: unknown[] = [];
  const form: StemFormUi = {
    pickClass: async (choices) => choices.find((x) => x.signature.id === (over.cls ?? NOUN).id),
    askStem: async ({ value, validate }) => {
      const s = over.stem ?? value;
      notes.push(await validate(s));
      return s;
    },
    askGloss: async () => over.gloss ?? "",
    retry: async () => false,
    ...over,
  };
  return { form, notes };
};

describe("Add stem menu", () => {
  it("offers at most 5 fixes, at most 3 stems, Other and Edit, asking suggest and stems once together", async () => {
    const t = await setup({
      suggestions: ["a", "b", "c", "d", "e", "f", "g"],
      stems: { bad: [choice("ba"), choice("bad"), choice("b", VERB), choice("extra")] },
    });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.fixes).toHaveLength(5);
    expect(r?.stems.map((s) => s.stem)).toEqual(["ba", "bad", "b"]);
    expect(r?.other).toBe(true);
    expect(r?.edit).toBe(true);
    expect(t.fake.stemsCalls).toEqual([{ words: ["bad"], limit: 3 }]);
  });

  it("gives no Add stem entries, and no log line, when PanGloss has no stems op", async () => {
    const t = await setup({ suggestions: ["x"] });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.stems).toEqual([]);
    expect(r?.fixes).toHaveLength(1);
    // Other... stays: it saves unchecked.
    expect(r?.other).toBe(true);
    expect(t.logs.filter((l) => /stem/i.test(l))).toEqual([]);
  });

  it("offers none of it for a dictionary language's misspelling", async () => {
    const t = await setup({ dictionary: true, stems: { bad: [choice("ba")] } });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.stems).toEqual([]);
    expect(r?.other).toBe(false);
    expect(r?.edit).toBe(false);
    expect(t.fake.stemsCalls).toEqual([]);
  });

  it("offers nothing from a stopped answer and asks again next time (nothing is kept)", async () => {
    const t = await setup({ stems: { bad: [choice("ba")] }, stemsPerCall: 0 });
    expect((await t.c.fixesFor(doc, 0, "bad"))?.stems).toEqual([]);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.stems).toEqual([]);
    expect(t.fake.stemsCalls).toHaveLength(2);
  });

  it("titles a proposal with its class and carries the gloss it would save", async () => {
    const t = await setup({ stems: { bad: [choice("bad", PROPER, true), choice("ba", NOUN)] } });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.stems[0]?.title).toBe('Add "bad" as a new word: proper noun (for linguists)');
    expect(r?.stems[1]?.title).toBe(
      'Add "ba" as a new word: noun (so "bad" is recognized) (for linguists)',
    );
    // A name's gloss is the name; a common noun's is blank.
    expect(r?.stems.map((s) => s.gloss)).toEqual(["bad", ""]);
  });
});

describe("the add-word menu names a class by PanGloss's name and its sample roots", () => {
  it("shows the name and up to three roots in the title, never an id", async () => {
    const info = { name: "class 9/10", parts: [], sampleRoots: ["nyumba", "ndege", "mbwa"] };
    const t = await setup({
      stems: { bad: [{ ...choice("bad", NOUN), info: { [NOUN.id]: info } }] },
    });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.stems[0]?.title).toBe(
      'Add "bad" as a new word: class 9/10 (e.g. nyumba, ndege, mbwa) (for linguists)',
    );
    expect(r?.stems[0]?.title).not.toMatch(/sig_/);
  });
});

describe("gloss", () => {
  it("is blank unless typed, and a name's (PanGloss's properNoun flag) is the name", () => {
    expect(glossOf("kitabu", false)).toBe("");
    expect(glossOf("Juma", true)).toBe("Juma");
    expect(glossOf("Juma", true, "the man")).toBe("the man");
  });

  it("is blank for a proper-noun-looking class PanGloss did not flag", async () => {
    const t = await setup({ stems: { bad: [choice("bad", PROPER)] } });
    expect((await t.c.fixesFor(doc, 0, "bad"))?.stems[0]?.gloss).toBe("");
  });
});

describe("Other... form", () => {
  const stemEntry = (cls: typeof NOUN, properNoun?: true): StemClassEntry => ({
    ...cls,
    ...(properNoun ? { properNoun } : {}),
    info: {
      name: cls.pos?.label ?? "",
      parts: cls.pos ? [{ kind: "pos", id: cls.pos.id, name: cls.pos.label }] : [],
      sampleRoots: [],
    },
  });
  const stemClasses = [stemEntry(NOUN), stemEntry(PROPER, true), stemEntry(VERB)];

  it("saves the typed stem, class and gloss when the word parses with it", async () => {
    const t = await setup({
      stemClasses,
      previewParses: (w, s, c) => w === "bad" && s === "bd" && c === VERB.id,
    });
    const { form, notes } = ui({ stem: "bd", cls: VERB, gloss: "go" });
    const r = await t.c.addOther("/p", "bad", form);
    expect(r).toEqual({ ok: true, value: { added: true } });
    expect(t.adds).toEqual([["/p", { stem: "bd", gloss: "go", class: VERB }]]);
    expect(notes).toMatchObject([{ kind: "parses" }]);
  });

  it("displays morphemeInfo forms in Other... live preview instead of raw FieldWorks GUIDs", async () => {
    const GUID = "e923d8f9-4236-40fd-8332-a5876aa9510c";
    const t = await setup({
      stems: {
        tada: [
          {
            ...choice("dada", NOUN),
            parse: { morphemes: [GUID, "dada"], rootIndex: 1 },
            morphemeInfo: {
              [GUID]: { form: "ta-", gloss: "2SG", kind: "prefix" },
              dada: { form: "WRONG" },
            },
          },
        ],
        dad: [
          {
            ...choice("da", NOUN),
            parse: { morphemes: ["da", "mrEd"], rootIndex: 0 },
            morphemeInfo: { mrEd: { form: "-d", kind: "suffix" } },
          },
        ],
        bare: [
          {
            ...choice("re", NOUN),
            parse: { morphemes: ["pfx", "re"], rootIndex: 1 },
            morphemeInfo: { pfx: { form: "ba" } },
          },
        ],
        root: [choice("root", NOUN)],
      },
    });
    const withAffix = await t.c.previewStem("/p", "tada", "dada", NOUN, false);
    expect(withAffix).toEqual({ kind: "parses", message: '"tada" parses: ta-dada.' });

    const withSuffix = await t.c.previewStem("/p", "dad", "da", NOUN, false);
    expect(withSuffix).toEqual({ kind: "parses", message: '"dad" parses: da-d.' });

    const withBare = await t.c.previewStem("/p", "bare", "re", NOUN, false);
    expect(withBare).toEqual({ kind: "parses", message: '"bare" parses: ba+re.' });

    const rootOnly = await t.c.previewStem("/p", "root", "root", NOUN, false);
    expect(rootOnly).toEqual({ kind: "parses", message: '"root" parses: root.' });

    const fallback = await setup({
      stems: {
        tada: [
          {
            ...choice("dada", NOUN),
            parse: { morphemes: [GUID, "dada"], rootIndex: 1 },
          },
        ],
      },
    });
    expect(await fallback.c.previewStem("/p", "tada", "dada", NOUN, false)).toEqual({
      kind: "parses",
      message: `"tada" parses: ${GUID}+dada.`,
    });
  });

  it("refuses to save a stem the word does not parse with", async () => {
    const t = await setup({
      stemClasses,
      stems: { bad: [choice("ba")] },
      previewParses: () => false,
    });
    const { form, notes } = ui({ stem: "zz" });
    const r = await t.c.addOther("/p", "bad", form);
    expect(r).toMatchObject({ ok: false, error: { code: "no_parse" } });
    expect(notes).toMatchObject([{ kind: "refused" }]);
    expect(t.adds).toEqual([]);
  });

  it("allows saving, with the unchecked note, where PanGloss cannot preview", async () => {
    const t = await setup({ stemClasses });
    const { form, notes } = ui({ stem: "bad" });
    const r = await t.c.addOther("/p", "bad", form);
    expect(r).toEqual({ ok: true, value: { added: true } });
    expect(notes).toMatchObject([
      {
        kind: "unchecked",
        message: expect.stringContaining("not yet checked against the grammar"),
      },
    ]);
    expect(t.adds).toHaveLength(1);
  });

  it("prefills a flagged name's gloss with the name", async () => {
    const t = await setup({
      stemClasses,
      stems: { bad: [choice("Juma", PROPER, true)] },
      previewParses: () => true,
    });
    await t.c.fixesFor(doc, 0, "bad");
    const seen: string[] = [];
    const base = ui({ stem: "Juma", cls: PROPER });
    await t.c.addOther("/p", "Juma", {
      ...base.form,
      askGloss: async ({ value }) => {
        seen.push(value);
        return value;
      },
    });
    expect(seen).toEqual(["Juma"]);
    expect(t.adds[0]?.[1].gloss).toBe("Juma");
  });

  it("offers only PanGloss's stem classes (checked against the grammar), never unchecked project parts of speech", async () => {
    const t = await setup({
      stemClasses: [stemEntry(NOUN), stemEntry(VERB)],
      stems: { bad: [choice("ba", NOUN)] },
      previewParses: () => true,
    });
    await t.c.fixesFor(doc, 0, "bad");
    let offered: ClassChoice[] = [];
    await t.c.addOther("/p", "bad", {
      ...ui({}).form,
      pickClass: async (c) => {
        offered = [...c];
        return undefined;
      },
    });
    expect(offered.map((c) => [c.signature.pos?.id, c.checkedAgainstGrammar])).toEqual([
      ["n", true],
      ["v", true],
    ]);
  });

  it("refuses a preview that stopped at its deadline, offers Retry, and saves only once it parses", async () => {
    const answers = [
      { ok: false, error: { code: "stopped", message: "stopped" } },
      { ok: true, value: { parses: true } },
    ];
    const t = await setup({
      stemClasses,
      stems: { bad: [] },
      wrap: (e) => over(e, { stemPreview: async () => answers.shift() }),
    });
    const retries: string[] = [];
    const { form } = ui({ stem: "bd" });
    // The live preview consumes the first (stopped) answer, the final check the second.
    const r = await t.c.addOther("/p", "bad", {
      ...form,
      retry: async (m) => {
        retries.push(m);
        return true;
      },
    });
    expect(r).toEqual({ ok: true, value: { added: true } });
    expect(retries).toEqual([]);
    expect(t.adds).toHaveLength(1);
  });

  it("saves nothing when the final preview stops and the person declines Retry", async () => {
    const t = await setup({
      stemClasses,
      stems: { bad: [] },
      wrap: (e) =>
        over(e, {
          stemPreview: async () => ({ ok: false, error: { code: "stopped", message: "s" } }),
        }),
    });
    const r = await t.c.addOther("/p", "bad", {
      ...ui({ stem: "bd" }).form,
      retry: async () => false,
    });
    expect(r).toBeUndefined();
    expect(t.adds).toEqual([]);
  });

  it("saves nothing when the person cancels any step", async () => {
    const t = await setup({ stemClasses, previewParses: () => true });
    expect(await t.c.addOther("/p", "bad", ui({}).form)).toBeDefined();
    t.adds.length = 0;
    expect(
      await t.c.addOther("/p", "bad", { ...ui({}).form, pickClass: async () => undefined }),
    ).toBeUndefined();
    expect(
      await t.c.addOther("/p", "bad", { ...ui({}).form, askStem: async () => undefined }),
    ).toBeUndefined();
    expect(
      await t.c.addOther("/p", "bad", { ...ui({}).form, askGloss: async () => undefined }),
    ).toBeUndefined();
    expect(t.adds).toEqual([]);
  });
});

describe("Edit added words...", () => {
  it("opens the grammar's roots file", async () => {
    const t = await setup({});
    expect(await t.c.editAdded("/p")).toBe(true);
    expect(t.opened).toEqual(["/p"]);
  });
});

describe("saveNotice", () => {
  const ok = (over: object): Result<LexiconReport> => ({
    ok: true,
    value: {
      revision: "r",
      changed: true,
      exactMatch: true,
      compatibleMigration: false,
      inactiveEntries: [],
      supersededEntries: [],
      grammarFingerprint: "sha256_g",
      entryCount: 1,
      inactive: [],
      truncated: false,
      ...over,
    },
  });
  it("is nothing when PanGloss took every stem, and a fingerprint that is not exact is not a problem", () => {
    expect(saveNotice(ok({}))).toBeUndefined();
    expect(saveNotice(ok({ exactMatch: false, compatibleMigration: true }))).toBeUndefined();
  });
  it("names the inactive stems, and a refusal with its reason", () => {
    expect(
      saveNotice(
        ok({
          inactiveEntries: ["a"],
          inactive: [{ id: "a", stem: "ba", diagnostics: ["invalidShape"] }],
        }),
      ),
    ).toContain("ba (the stem does not fit the class's shape)");
    expect(
      saveNotice({
        ok: false,
        error: { code: "lexicon_invalid", message: "bad", reason: "malformed_document" },
      }),
    ).toContain("(malformed_document)");
  });
});

describe("saving an Added stem", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("writes the roots file, hands PanGloss the lexicon, and the word is then accepted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-addstem-"));
    dirs.push(dir);
    const fake = new FakeEngine({
      analyses: {},
      known: [],
      stems: { bad: [choice("ba")] },
    });
    await fake.loadProject("/p");
    const saved = await saveStems(
      {
        engineFor: async () => ({ ok: true, value: fake }),
        store: () => ({
          ok: true,
          value: { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" },
        }),
      },
      "/p",
      [{ stem: "ba", gloss: "", class: NOUN }],
    );
    expect(saved.ok).toBe(true);
    const doc = readRoots(dir, "sw");
    expect(doc.ok && doc.value?.entries.map((e) => [e.stem, e.gloss])).toEqual([["ba", ""]]);
    expect(fake.lexiconCalls).toBe(1);
    // The file carries the grammar's own fingerprint, exactly as the `lexicon` answer gave it.
    expect(doc.ok && doc.value?.sourceGrammarFingerprint).toBe("sha256_fake");
    expect(saved.ok && saved.value.fingerprint).toEqual({ kind: "stored" });
    const check = await fake.check(["bad"]);
    expect(check.ok && check.value[0]?.status).toBe("accepted");
    expect(readFileSync(join(dir, ".pangloss", "roots.sw.json"), "utf8")).toContain('"ba"');
  });
});

describe("the grammar's fingerprint in the roots file", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const save = async (dir: string, grammarFingerprint: string) => {
    const fake = new FakeEngine({
      analyses: {},
      known: [],
      stems: {},
      grammarFingerprint,
    });
    await fake.loadProject("/p");
    return saveStems(
      {
        engineFor: async () => ({ ok: true, value: fake }),
        store: () => ({
          ok: true,
          value: { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" },
        }),
      },
      "/p",
      [{ stem: "ba", gloss: "", class: NOUN }],
    );
  };

  it("stores the answer's grammarFingerprint exactly, says nothing the first time and again nothing when it still matches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fp-"));
    dirs.push(dir);
    const first = await save(dir, "sha256_aaa");
    expect(first.ok && first.value.fingerprint).toEqual({ kind: "stored" });
    const read = readRoots(dir, "sw");
    expect(read.ok && read.value?.sourceGrammarFingerprint).toBe("sha256_aaa");
    expect(first.ok && saveNotice(first.value.applied, first.value.fingerprint)).toBeUndefined();
    const again = await save(dir, "sha256_aaa");
    expect(again.ok && again.value.fingerprint).toEqual({ kind: "current" });
  });

  it("surfaces a fingerprint that is not the grammar's: the roots were checked against another grammar", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fp-"));
    dirs.push(dir);
    await save(dir, "sha256_old");
    const changed = await save(dir, "sha256_new");
    expect(changed.ok && changed.value.fingerprint).toEqual({ kind: "grammar-changed" });
    const read = readRoots(dir, "sw");
    expect(read.ok && read.value?.sourceGrammarFingerprint).toBe("sha256_new");
    expect(changed.ok && saveNotice(changed.value.applied, changed.value.fingerprint)).toContain(
      "The grammar changed since these roots were last saved",
    );
  });

  it("leaves the file as it is when PanGloss sends no fingerprint, and still takes the report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fp-"));
    dirs.push(dir);
    const fake = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await fake.loadProject("/p");
    const real = fake.lexicon.bind(fake);
    fake.lexicon = async (doc, opts) => {
      const r = await real(doc, opts);
      if (r.ok) delete r.value.grammarFingerprint;
      return r;
    };
    const saved = await saveStems(
      {
        engineFor: async () => ({ ok: true, value: fake }),
        store: () => ({
          ok: true,
          value: { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" },
        }),
      },
      "/p",
      [{ stem: "ba", gloss: "", class: NOUN }],
    );
    expect(saved.ok && saved.value.applied.ok).toBe(true);
    expect(saved.ok && saved.value.fingerprint).toEqual({ kind: "current" });
    const read = readRoots(dir, "sw");
    expect(read.ok && read.value?.sourceGrammarFingerprint).toBe("");
  });

  it("says so when the fingerprint cannot be written, and keeps the roots", () => {
    const failed = { kind: "failed", message: "roots.sw.json changed since it was read" } as const;
    expect(
      saveNotice(
        {
          ok: true,
          value: {
            revision: "r",
            changed: true,
            exactMatch: false,
            compatibleMigration: true,
            inactiveEntries: [],
            supersededEntries: [],
            grammarFingerprint: "sha256_g",
            entryCount: 1,
            inactive: [],
            truncated: false,
          },
        },
        failed,
      ),
    ).toContain("Could not record the grammar's fingerprint");
  });
});

describe("Other... form with the grammar's stem classes (#149)", () => {
  const offeredBy = async (t: Awaited<ReturnType<typeof setup>>) => {
    let offered: ClassChoice[] | undefined;
    const r = await t.c.addOther("/p", "bad", {
      ...ui({}).form,
      pickClass: async (c) => {
        offered = [...c];
        return undefined;
      },
    });
    return { offered, r };
  };

  it("offers the grammar's stem classes ranked by entryCount, without the project's parts of speech", async () => {
    const t = await setup({
      stemClasses: [entry("a", "noun", 3), entry("b", "verb", 9), entry("c", "adjective", 1)],
    });
    const { offered } = await offeredBy(t);
    expect(offered?.map((c) => [c.label, c.entryCount, c.checkedAgainstGrammar])).toEqual([
      ["verb", 9, true],
      ["noun", 3, true],
      ["adjective", 1, true],
    ]);
    // The port's project parts of speech (noun, proper noun, verb) are not mixed in.
    expect(offered).toHaveLength(3);
  });

  it("names each inventory class by PanGloss's name and lists up to three sample roots", async () => {
    const info = { name: "class 9/10", parts: [], sampleRoots: ["nyumba", "ndege", "mbwa"] };
    const t = await setup({ stemClasses: [{ ...entry("a", "noun", 3), info }] });
    const { offered } = await offeredBy(t);
    expect(offered?.map((c) => [c.label, c.sampleRoots])).toEqual([
      ["class 9/10", ["nyumba", "ndege", "mbwa"]],
    ]);
  });

  it("never shows a sig_ id as a label", async () => {
    const t = await setup({ stemClasses: [{ ...entry("a", "noun", 3), pos: null }] });
    const { offered } = await offeredBy(t);
    expect(offered?.map((c) => c.label)).toEqual(["noun"]);
    expect(offered?.some((c) => /sig_/.test(c.label))).toBe(false);
  });

  it("saves into the picked class and glosses a properNoun class with the name", async () => {
    const PN = entry("c", "proper noun", 1, true);
    const t = await setup({
      stemClasses: [entry("a", "noun", 3), PN],
      previewParses: () => true,
    });
    const seen: string[] = [];
    const r = await t.c.addOther("/p", "Juma", {
      ...ui({}).form,
      pickClass: async (c) => c.find((x) => x.signature.id === PN.id),
      askStem: async () => "Juma",
      askGloss: async ({ value }) => {
        seen.push(value);
        return value;
      },
    });
    expect(r).toEqual({ ok: true, value: { added: true } });
    expect(seen).toEqual(["Juma"]);
    expect(t.adds[0]?.[1].class.id).toBe(PN.id);
    // properNoun is the grammar's flag, not part of the signature saved in the roots file.
    expect(Object.keys(t.adds[0]?.[1].class ?? {}).sort()).toEqual([
      "canonicalEncoding",
      "entryCount",
      "features",
      "id",
      "mpr",
      "pos",
    ]);
  });

  it("does not gloss a class without properNoun with the name", async () => {
    const t = await setup({ stemClasses: [entry("a", "noun", 3)], previewParses: () => true });
    const seen: string[] = [];
    await t.c.addOther("/p", "Juma", {
      ...ui({}).form,
      pickClass: async (c) => c[0],
      askStem: async () => "Juma",
      askGloss: async ({ value }) => {
        seen.push(value);
        return value;
      },
    });
    expect(seen).toEqual([""]);
  });

  it("refuses with unsupported_op where PanGloss does not advertise stemClasses (no pre-0.39.26 fallback)", async () => {
    const t = await setup({ stems: { bad: [choice("ba", NOUN)] }, previewParses: () => true });
    await t.c.fixesFor(doc, 0, "bad");
    const { offered, r } = await offeredBy(t);
    expect(offered).toBeUndefined();
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
    expect(t.adds).toEqual([]);
  });

  it("says the grammar cannot add stems where the capability is present and stemClasses is absent", async () => {
    const t = await setup({ stemClasses: "none" });
    const { offered, r } = await offeredBy(t);
    expect(offered).toBeUndefined();
    expect(r).toMatchObject({ ok: false, error: { code: "cannot_add_stems" } });
    expect(JSON.stringify(r)).toContain("cannot hold added stems");
    expect(t.adds).toEqual([]);
  });

  it("computing code actions makes no inventory call; opening Other... makes exactly one", async () => {
    const t = await setup({ stemClasses: [entry("a", "noun", 3)] });
    const r = await t.c.fixesFor(doc, 0, "bad");
    expect(r?.other).toBe(true);
    expect(t.fake.inventoryCalls).toBe(0);
    await offeredBy(t);
    expect(t.fake.inventoryCalls).toBe(1);
  });

  it("treats present and empty as its own state: no classes, not 'cannot add'", async () => {
    const t = await setup({ stemClasses: [] });
    const { offered, r } = await offeredBy(t);
    expect(offered).toBeUndefined();
    expect(r).toMatchObject({ ok: false, error: { code: "no_classes" } });
  });
});

describe("adding a stem with no folder open (#229)", () => {
  it("says in plain words what is missing and what to do", async () => {
    const { storeTarget } = await import("./added-stems.ts");
    const r = storeTarget(
      {
        workspaceFolder: () => undefined,
        indexOf: () => undefined,
        sourceOf: () => undefined,
        nameOf: () => "tam",
        engineFor: async () => ({ ok: false, error: { code: "x", message: "x" } }),
      },
      "/p/tam.fwdata",
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toContain("Open the folder that holds it (File > Open Folder)");
      expect(r.error.message).not.toMatch(/workspace|roots/i);
    }
  });
});
