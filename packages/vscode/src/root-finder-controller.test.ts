import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AcceptTarget,
  FakeEngine,
  type FakeEngineData,
  factsOfClass,
  posSignature,
  readRoots,
  type StemChoice,
  type WordClass,
  type WordFacts,
} from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { RootFinderController, type RootFinderDeps } from "./root-finder-controller.ts";

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const VERB = posSignature({ id: "v", label: "verb" }, 2);
const choice = (stem: string, cls = NOUN, ...more: (typeof NOUN)[]): StemChoice => ({
  stem,
  classes: [cls, ...more],
  info: Object.fromEntries(
    [cls, ...more].map((k) => [k.id, { name: k.pos?.label ?? "", parts: [], sampleRoots: [] }]),
  ),
  parse: { morphemes: [stem], rootIndex: 0 },
});

const stems: Record<string, StemChoice[]> = {
  kitabu: [choice("kitab")],
  kitabuni: [choice("kitab")],
  vitabu: [choice("kitab"), choice("tab")],
  kiti: [choice("kit", VERB)],
};

const classes: Record<string, [number, WordClass]> = {
  kitabu: [5, "unknown"],
  kitabuni: [1, "unknown"],
  vitabu: [2, "unknown"],
  kiti: [10, "unknown"],
  mtoto: [7, "accepted"],
  chat: [3, "other-language"],
};
const facts = (): WordFacts[] =>
  Object.entries(classes).map(([w, [n, c]]) => factsOfClass(w, n, c));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup(data: Partial<FakeEngineData> = {}, over: Partial<RootFinderDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vern-rootfinder-"));
  dirs.push(dir);
  mkdirSync(join(dir, "ws"));
  const engine = new FakeEngine({ analyses: {}, known: ["mtoto"], stems, ...data });
  await engine.loadProject("/p");
  const target: AcceptTarget = {
    workspaceDir: join(dir, "ws"),
    lang: "swh",
    grammarName: "Swahili",
    glossLanguage: "en",
  };
  const log = { changed: 0, ignored: [] as string[], accepted: 0, prepared: 0 };
  const deps: RootFinderDeps = {
    projects: () => [{ project: "/p", label: "Swahili" }],
    sharedLabel: () => "Swahili",
    defaultProject: () => "/p",
    prepare: async () => {
      log.prepared++;
      return { ok: true, value: facts() };
    },
    engine: async () => ({ ok: true, value: engine }),
    store: () => ({ ok: true, value: target }),
    ignore: async (_p, words) => {
      log.ignored.push(...words);
      return true;
    },
    accepted: () => void log.accepted++,
    lexiconRefusal: () => undefined,
    lexiconTaken: () => {},
    changed: () => void log.changed++,
    log: () => {},
    ...over,
  };
  const c = new RootFinderController(deps);
  await c.open();
  return { c, engine, target, log };
}

const summary = (c: RootFinderController) =>
  c.state().rows.map((r) => [r.stem, r.classLabel, r.wordCount, r.tokens]);

describe("RootFinderController lexicon refusal", () => {
  it("shows PanGloss's refusal of the resent roots in its state, and clears it when PanGloss takes a send", async () => {
    let refusal: string | undefined = "grammar fingerprint mismatch";
    const taken: string[] = [];
    const { c } = await setup(
      {},
      {
        lexiconRefusal: () => refusal,
        lexiconTaken: (p) => {
          taken.push(p);
          refusal = undefined;
        },
      },
    );
    expect(c.state().lexiconRefused).toBe("grammar fingerprint mismatch");
    await c.run();
    const row = c.state().rows[0];
    await c.accept("/p", [{ key: row?.key as string }]);
    expect(taken).toEqual(["/p"]);
    expect(c.state().lexiconRefused).toBeUndefined();
  });

  it("gives the view the docs URL, so the view has none of its own", async () => {
    const { c } = await setup();
    expect(c.state().docsUrl).toMatch(/^https:\/\/.*sidebar\.md/);
  });
});

describe("RootFinderController", () => {
  it("counts the unknown words that are not another language before any run", async () => {
    const { c, engine } = await setup();
    expect(c.state()).toMatchObject({
      availability: "ready",
      matching: 4,
      tokens: 18,
      status: "idle",
    });
    expect(engine.stemsCalls).toEqual([]);
  });

  it("proposes, groups across words and ranks by words explained then tokens", async () => {
    const { c, engine } = await setup();
    await c.run();
    const s = c.state();
    expect(s.status).toBe("done");
    expect(s.progress).toEqual({ done: 4, total: 4 });
    expect(summary(c)).toEqual([
      ["kitab", "noun", 3, 8],
      ["kit", "verb", 1, 10],
      ["tab", "noun", 1, 2],
    ]);
    expect(s.rows[0]?.words.map((w) => w.word)).toEqual(["kitabu", "vitabu", "kitabuni"]);
    expect(s.rows[0]?.words[0]?.parse).toBe("kitab");
    expect(engine.stemsCalls[0]?.limit).toBe(5);
    expect(engine.stemsCalls[0]?.groupByStem).toBe(true);
    expect(engine.stemsCalls[0]?.wordCounts).toEqual({
      kiti: 10,
      kitabu: 5,
      vitabu: 2,
      kitabuni: 1,
    });
    // Most frequent words go first.
    expect(engine.stemsCalls[0]?.words[0]).toBe("kiti");
  });

  it("resumes the words a stopped request did not finish", async () => {
    const { c, engine } = await setup({ stemsPerCall: 2 });
    await c.run();
    expect(summary(c)).toHaveLength(3);
    expect(engine.stemsCalls.length).toBeGreaterThan(1);
    expect(c.state().notes).toEqual([]);
  });

  it("is quiet when PanGloss lacks stems: no error, no request, the count still shows", async () => {
    const { c, engine } = await setup({ stems: undefined });
    await c.run();
    const s = c.state();
    expect(s).toMatchObject({ availability: "no-stems", status: "idle", matching: 4 });
    expect(s.message).toBe("This PanGloss does not offer root proposals yet.");
    expect(s.error).toBeUndefined();
    expect(s.rows).toEqual([]);
    expect(engine.stemsCalls).toEqual([]);
  });

  it("is quiet when PanGloss lists stems but not the batch shape: no request, never inferred from a missing field", async () => {
    const { c, engine } = await setup({ noStemsBatch: true });
    await c.run();
    expect(c.state()).toMatchObject({ availability: "no-stems", status: "idle", matching: 4 });
    expect(c.state().rows).toEqual([]);
    expect(engine.stemsCalls).toEqual([]);
  });

  it("says plainly when the grammar answers unavailable for every word, instead of showing nothing", async () => {
    const { c } = await setup({ stemsUnavailable: true });
    await c.run();
    const s = c.state();
    expect(s.status).toBe("done");
    expect(s.rows).toEqual([]);
    expect(s.notes).toContain("This grammar can't propose roots (no lexical pattern entry).");
  });

  it("does not say it when only some words are unavailable", async () => {
    const { c } = await setup();
    await c.run();
    expect(c.state().notes.join(" ")).not.toContain("can't propose roots");
  });

  it("accepts rows into the roots file, sends the lexicon, and drops rows whose words now parse", async () => {
    const { c, engine, target, log } = await setup();
    await c.run();
    const key = c.state().rows[0]?.key as string;
    const r = await c.accept("/p", [{ key }]);
    expect(r).toEqual({ ok: true, value: 1 });
    const doc = readRoots(target.workspaceDir, "swh");
    expect(doc.ok && doc.value?.entries.map((e) => [e.stem, e.signatures])).toEqual([
      ["kitab", [NOUN.id]],
    ]);
    expect(engine.lexiconCalls).toBe(1);
    expect(log.accepted).toBe(1);
    // kitabu, vitabu and kitabuni parse now; "vitabu" also left the "tab" row, which had only it.
    expect(summary(c)).toEqual([["kit", "verb", 1, 10]]);
    expect(c.state().notes).toEqual(["Added 1 root."]);
  });

  it("accepts several rows at once, with an edited stem and gloss", async () => {
    const { c, target } = await setup();
    await c.run();
    const rows = c.state().rows;
    const kitab = rows.find((r) => r.stem === "kitab")?.key as string;
    const kit = rows.find((r) => r.stem === "kit")?.key as string;
    const r = await c.accept("/p", [
      { key: kitab, gloss: "book" },
      { key: kit, stem: "kiti", gloss: "chair" },
    ]);
    expect(r).toEqual({ ok: true, value: 2 });
    const doc = readRoots(target.workspaceDir, "swh");
    expect(doc.ok && doc.value?.entries.map((e) => [e.stem, e.gloss]).sort()).toEqual([
      ["kitab", "book"],
      ["kiti", "chair"],
    ]);
    // The edited stem does not explain "kiti" (the grammar wants "kit"), so that row stays for another look.
    expect(summary(c)).toEqual([["kit", "verb", 1, 10]]);
  });

  it("reports a root that cannot be accepted and still accepts the others", async () => {
    const { c, target } = await setup();
    await c.run();
    const rows = c.state().rows;
    const kitab = rows.find((r) => r.stem === "kitab")?.key as string;
    const r = await c.accept("/p", [
      { key: "gone" },
      { key: kitab },
      { key: kitab, classId: "nope" },
    ]);
    expect(r).toEqual({ ok: true, value: 1 });
    const doc = readRoots(target.workspaceDir, "swh");
    expect(doc.ok && doc.value?.entries.map((e) => e.stem)).toEqual(["kitab"]);
    expect(c.state().failures).toEqual([
      { key: "gone", stem: "gone", reason: "no longer a candidate" },
      { key: kitab, stem: "kitab", reason: "unknown class nope" },
    ]);
    // The next accept starts a clean report.
    await c.accept("/p", []);
    expect(c.state().failures).toBeUndefined();
  });

  it("gives each word's morphs so the view can set the stem apart", async () => {
    const { c } = await setup();
    await c.run();
    const row = c.state().rows[0];
    expect(row?.words[0]?.morphs).toEqual([{ form: row?.stem, kind: "stem" }]);
  });

  it("displays morphemeInfo form, gloss and kind instead of raw FieldWorks GUIDs and leaves rootIndex untouched", async () => {
    const GUID = "e923d8f9-4236-40fd-8332-a5876aa9510c";
    const { c } = await setup(
      {
        stems: {
          tada: [
            {
              stem: "dada",
              classes: [NOUN],
              info: { [NOUN.id]: { name: "noun", parts: [], sampleRoots: [] } },
              parse: { morphemes: [GUID, "dada", "sfx_missing"], rootIndex: 1 },
              morphemeInfo: {
                [GUID]: { form: "ta-", gloss: "2SG", kind: "prefix" },
                // Even if morphemeInfo has an entry matching the stem string, rootIndex stays untouched.
                dada: { form: "WRONG", kind: "affix" },
              },
            },
          ],
          ga: [choice("ga", NOUN)],
        },
      },
      {
        prepare: async () => ({
          ok: true,
          value: [factsOfClass("tada", 4, "unknown"), factsOfClass("ga", 2, "unknown")],
        }),
      },
    );
    await c.run();
    const tadaRow = c.state().rows.find((r) => r.stem === "dada");
    expect(tadaRow?.words[0]).toMatchObject({
      word: "tada",
      parse: "ta-dada+sfx_missing",
      morphs: [
        { form: "ta-", gloss: "2SG", kind: "prefix" },
        { form: "dada", kind: "stem" },
        { form: "sfx_missing", kind: "affix" },
      ],
    });
    const gaRow = c.state().rows.find((r) => r.stem === "ga");
    expect(gaRow?.words[0]).toMatchObject({
      word: "ga",
      parse: "ga",
      morphs: [{ form: "ga", kind: "stem" }],
    });
  });

  it("says which stems PanGloss cannot use, why, and what to do, while the roots stay saved", async () => {
    const { c, target } = await setup({ inactiveStems: ["kitab"] });
    await c.run();
    await c.accept("/p", [{ key: c.state().rows[0]?.key as string }]);
    const doc = readRoots(target.workspaceDir, "swh");
    expect(doc.ok && doc.value?.entries).toHaveLength(1);
    expect(c.state().notes).toContain(
      "PanGloss cannot use 1 of your added stems: kitab (the grammar no longer has this class). They add no root until the grammar has the class or you fix or remove them (Edit added words).",
    );
    expect(c.state().error).toBeUndefined();
  });

  it("shows a refusal's reason, not only its message", async () => {
    const { c, engine } = await setup();
    engine.lexicon = async () => ({
      ok: false,
      error: {
        code: "lexicon_invalid",
        message: "entry x repeats an id",
        reason: "duplicate_entry_id",
      },
    });
    await c.run();
    await c.accept("/p", [{ key: c.state().rows[0]?.key as string }]);
    expect(c.state().notes).toContain(
      "PanGloss refused the roots file as not valid (duplicate_entry_id): entry x repeats an id. Open it with Edit added words and fix or remove the entry.",
    );
    // Nothing flipped: the rows stay.
    expect(c.state().rows).toHaveLength(3);
  });

  it("keeps the rows and says so when the roots cannot be written", async () => {
    const { c } = await setup(
      {},
      { store: () => ({ ok: false, error: { code: "no_workspace", message: "open a folder" } }) },
    );
    await c.run();
    const r = await c.accept("/p", [{ key: c.state().rows[0]?.key as string }]);
    expect(r.ok).toBe(false);
    expect(c.state().error).toBe("open a folder");
    expect(c.state().rows).toHaveLength(3);
  });

  it("rejects rows for the session and ignores the words of a row", async () => {
    const { c, log } = await setup();
    await c.run();
    const rows = c.state().rows;
    c.reject("/p", [rows.find((r) => r.stem === "tab")?.key as string]);
    expect(summary(c).map((r) => r[0])).toEqual(["kitab", "kit"]);
    await c.ignore("/p", [rows.find((r) => r.stem === "kit")?.key as string]);
    expect(log.ignored).toEqual(["kiti"]);
    expect(summary(c)).toEqual([["kitab", "noun", 3, 8]]);
  });

  it("a new filter cancels, clears the rows and recounts; a bad pattern is an error value", async () => {
    const { c, log } = await setup();
    await c.run();
    const before = log.prepared;
    await c.setFilter({ pattern: "^k", caseInsensitive: true });
    expect(c.state()).toMatchObject({
      status: "idle",
      rows: [],
      filter: { pattern: "^k", caseInsensitive: true },
    });
    expect(log.prepared).toBe(before + 1);
    expect(c.state().matching).toBe(3);
    await c.setFilter({ pattern: "(" });
    expect(c.state().status).toBe("error");
    expect(c.state().error).toMatch(/./);
  });

  it("cancel keeps the rows that arrived", async () => {
    let release: (() => void) | undefined;
    const { c, engine } = await setup({ stemsPerCall: 1 });
    const inner = engine.stems.bind(engine);
    let n = 0;
    engine.stems = async (w, o) => {
      if (++n === 2) await new Promise<void>((r) => (release = r));
      return inner(w, o);
    };
    const running = c.run();
    while (!release) await new Promise((r) => setTimeout(r, 1));
    expect(c.state().status).toBe("running");
    c.cancel();
    release();
    await running;
    expect(c.state().status).toBe("cancelled");
    expect(c.state().rows.length).toBeGreaterThan(0);
  });
});

describe("RootFinderController and a hidden view", () => {
  it("reads nothing for changed files while hidden, and counts again once when shown", async () => {
    const { c, log } = await setup();
    expect(log.prepared).toBe(1);
    await c.rescan(false);
    await c.rescan(false);
    expect(log.prepared).toBe(1);
    await c.shown();
    expect(log.prepared).toBe(2);
    await c.shown();
    expect(log.prepared).toBe(2);
    await c.rescan(true);
    expect(log.prepared).toBe(3);
  });

  it("files that change while the hidden view is scanning are counted when it is shown", async () => {
    let release: (() => void) | undefined;
    const log = { prepared: 0 };
    const { c } = await setup(
      {},
      {
        prepare: async () => {
          log.prepared++;
          if (log.prepared === 2) await new Promise<void>((r) => (release = r));
          return { ok: true, value: facts() };
        },
      },
    );
    const scanning = c.rescan(true);
    expect(c.state().status).toBe("scanning");
    await c.rescan(false);
    release?.();
    await scanning;
    const n = log.prepared;
    await c.shown();
    expect(log.prepared).toBe(n + 1);
  });

  it("a count made by open() clears the stale mark, so showing the view does not count again", async () => {
    const { c, log } = await setup();
    await c.rescan(false);
    await c.open();
    const n = log.prepared;
    await c.shown();
    expect(log.prepared).toBe(n);
  });
});

describe("RootFinderController and rows of a project it no longer shows (#654)", () => {
  const two = () => [
    { project: "/p", label: "Swahili" },
    { project: "/q", label: "Digo" },
  ];

  it("writes nothing and says so when the project changes between the tick and Accept", async () => {
    const { c, engine, target, log } = await setup({}, { projects: two });
    await engine.loadProject("/q");
    await c.run();
    const key = c.state().rows[0]?.key as string;
    await c.setFilter({ pattern: "" }, "/q");
    await c.run();
    // The same stem is proposed for the other project.
    expect(c.state().rows.map((r) => r.key)).toContain(key);
    const r = await c.accept("/p", [{ key }]);
    expect(r).toMatchObject({ ok: false, error: { code: "project_changed" } });
    c.reject("/p", [key]);
    await c.ignore("/p", [key]);
    expect(readRoots(target.workspaceDir, "swh")).toEqual({ ok: true, value: undefined });
    expect(log.accepted).toBe(0);
    expect(log.ignored).toEqual([]);
    expect(c.state().rows.map((row) => row.key)).toContain(key);
    expect(c.state().notes).toEqual([
      "Nothing was written: those candidate roots were for a project the Root finder no longer shows.",
    ]);
  });

  /** Holds `engine[method]` until released. */
  const hold = (engine: FakeEngine, method: "check" | "lexicon") => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let entered = () => {};
    const reached = new Promise<void>((r) => (entered = r));
    const real = (engine[method] as (...a: unknown[]) => Promise<unknown>).bind(engine);
    (engine as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
      entered();
      await gate;
      return real(...args);
    };
    return { reached, release: () => release() };
  };

  it.each([
    ["writing", "lexicon"],
    ["re-checking", "check"],
  ] as const)(
    "says once, naming the project, what an Accept still %s did when the view has moved on",
    async (_when, method) => {
      const lines: string[] = [];
      const t = await setup(
        { inactiveStems: ["kitab"] },
        { projects: two, log: (l) => void lines.push(l) },
      );
      await t.c.run();
      const key = t.c.state().rows[0]?.key as string;
      const held = hold(t.engine, method);
      const accept = t.c.accept("/p", [{ key }]);
      await held.reached;
      await t.c.setFilter({ pattern: "" }, "/q");
      held.release();
      expect(await accept).toEqual({ ok: true, value: 1 });
      const notes = t.c.state().notes;
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatch(/^Added 1 root to Swahili, the project shown before\. .*kitab/);
      expect(lines).toContain(`Vern roots: ${notes[0]}`);
      // Nothing of it is settled out of the project shown next.
      await t.c.run();
      expect(t.c.state().rows).toHaveLength(3);
    },
  );

  it("names the project when a write fails after the view has moved on", async () => {
    const t = await setup(
      {},
      {
        projects: two,
        store: () => ({ ok: false, error: { code: "no_workspace", message: "open a folder" } }),
      },
    );
    await t.c.run();
    const accept = t.c.accept("/p", [{ key: t.c.state().rows[0]?.key as string }]);
    // The failure is still on its way: the view moves before it is read.
    const switched = t.c.setFilter({ pattern: "" }, "/q");
    expect((await accept).ok).toBe(false);
    await switched;
    expect(t.c.state().error).toBeUndefined();
    expect(t.c.state().notes).toEqual([
      "Could not add roots to Swahili, the project shown before: open a folder",
    ]);
  });

  it("logs a project shown before without its whole path (#677)", async () => {
    const lines: string[] = [];
    const t = await setup(
      {},
      {
        projects: () => [
          { project: "/p", label: "tam (/home/ana/tam)" },
          { project: "/q", label: "tam (/home/ben/tam)" },
        ],
        sharedLabel: () => "tam (tam) 1",
        log: (l) => void lines.push(l),
      },
    );
    await t.c.run();
    const key = t.c.state().rows[0]?.key as string;
    const ignored = t.c.ignore("/p", [key]);
    await t.c.setFilter({ pattern: "" }, "/q");
    await ignored;
    expect(t.c.state().notes.join()).toContain("tam (/home/ana/tam)");
    expect(lines.join("\n")).toContain("tam (tam) 1");
    expect(lines.join("\n")).not.toContain("/home/");
  });

  it.each([
    [
      "shown",
      undefined,
      "Nothing was ignored: 1 word could not be written to the list, so it is still shown.",
    ],
    ["moved on", "/q", "Could not ignore 1 word in Swahili, the project shown before."],
  ])("keeps the rows of an ignore that was not written (%s)", async (_how, then, note) => {
    const t = await setup({}, { projects: two, ignore: async () => false });
    await t.c.run();
    const key = t.c.state().rows.find((r) => r.stem === "kit")?.key ?? "";
    const ignoring = t.c.ignore("/p", [key]);
    if (then) await t.c.setFilter({ pattern: "" }, then);
    await ignoring;
    expect(t.c.state().notes).toEqual([note]);
    if (then) await t.c.setFilter({ pattern: "" }, "/p");
    await t.c.run();
    expect(t.c.state().rows.map((r) => r.key)).toContain(key);
  });

  it.each([
    ["written", undefined, "Ignored 1 word in Swahili, the project shown before."],
    [
      "not written",
      "disk full",
      "Could not ignore 1 word in Swahili, the project shown before: disk full",
    ],
  ])(
    "says that an ignore list %s after the view moved on, and settles nothing there",
    async (_how, error, note) => {
      let release = () => {};
      const gate = new Promise<void>((r) => (release = r));
      const t = await setup(
        {},
        {
          projects: two,
          ignore: async () => {
            await gate;
            if (error) throw new Error(error);
            return true;
          },
        },
      );
      await t.c.run();
      const ignoring = t.c.ignore("/p", [
        t.c.state().rows.find((r) => r.stem === "kit")?.key ?? "",
      ]);
      await t.c.setFilter({ pattern: "" }, "/q");
      release();
      await ignoring;
      expect(t.c.state().notes).toEqual([note]);
      await t.c.run();
      expect(t.c.state().rows).toHaveLength(3);
    },
  );

  it("names a project removed from projects() using label/sharedLabel on Ignore and Add (#708)", async () => {
    const lines: string[] = [];
    let open = [
      { project: "/p", label: "tam (/home/ana/tam)" },
      { project: "/q", label: "tam (/home/ben/tam)" },
    ];
    let releaseIgnore = () => {};
    const ignoreGate = new Promise<void>((r) => (releaseIgnore = r));
    const t = await setup(
      { inactiveStems: ["kitab"] },
      {
        projects: () => open,
        label: (p) =>
          p === "/p" ? "tam (/home/ana/tam)" : p === "/q" ? "tam (/home/ben/tam)" : "",
        sharedLabel: (p) => (p === "/p" ? "tam (tam) 1" : p === "/q" ? "tam (tam) 2" : ""),
        ignore: async () => {
          await ignoreGate;
          return true;
        },
        log: (l) => void lines.push(l),
      },
    );
    await t.c.run();
    const kitKey = t.c.state().rows.find((r) => r.stem === "kit")?.key as string;
    const kitabKey = t.c.state().rows.find((r) => r.stem === "kitab")?.key as string;

    // Project /p has already left projects() before Ignore starts.
    open = [{ project: "/q", label: "tam (/home/ben/tam)" }];
    const ignoring = t.c.ignore("/p", [kitKey]);
    await t.c.setFilter({ pattern: "" }, "/q");
    releaseIgnore();
    await ignoring;

    expect(t.c.state().notes).toEqual([
      "Ignored 1 word in tam (/home/ana/tam), the project shown before.",
    ]);
    expect(lines).toContain("Vern roots: Ignored 1 word in tam (tam) 1, the project shown before.");
    expect(lines.join("\n")).not.toContain("another project");
    expect(lines.join("\n")).not.toContain("/home/");

    // Now test Add (Accept) after /p has already left projects().
    lines.length = 0;
    open = [
      { project: "/p", label: "tam (/home/ana/tam)" },
      { project: "/q", label: "tam (/home/ben/tam)" },
    ];
    await t.c.setFilter({ pattern: "" }, "/p");
    await t.c.run();
    open = [{ project: "/q", label: "tam (/home/ben/tam)" }];
    const held = hold(t.engine, "lexicon");
    const accepting = t.c.accept("/p", [{ key: kitabKey }]);
    await held.reached;
    await t.c.setFilter({ pattern: "" }, "/q");
    held.release();
    expect(await accepting).toEqual({ ok: true, value: 1 });

    expect(t.c.state().notes).toHaveLength(1);
    expect(t.c.state().notes[0]).toMatch(
      /^Added 1 root to tam \(\/home\/ana\/tam\), the project shown before\./,
    );
    expect(lines[0]).toMatch(
      /^Vern roots: Added 1 root to tam \(tam\) 1, the project shown before\./,
    );
    expect(lines.join("\n")).not.toContain("another project");
    expect(lines.join("\n")).not.toContain("/home/");
  });

  it("falls back to 'another project' when neither projects() nor label knows it (#708)", async () => {
    const lines: string[] = [];
    let open = [{ project: "/p", label: "Swahili" }];
    let releaseIgnore = () => {};
    const ignoreGate = new Promise<void>((r) => (releaseIgnore = r));
    const t = await setup(
      {},
      {
        projects: () => open,
        label: () => "",
        sharedLabel: () => "",
        ignore: async () => {
          await ignoreGate;
          return true;
        },
        log: (l) => void lines.push(l),
      },
    );
    await t.c.run();
    const key = t.c.state().rows.find((r) => r.stem === "kit")?.key as string;
    open = [{ project: "/q", label: "Digo" }];
    const ignoring = t.c.ignore("/p", [key]);
    await t.c.setFilter({ pattern: "" }, "/q");
    releaseIgnore();
    await ignoring;

    expect(t.c.state().notes).toEqual([
      "Ignored 1 word in another project, the project shown before.",
    ]);
    expect(lines).toContain(
      "Vern roots: Ignored 1 word in another project, the project shown before.",
    );
  });

  it("keeps NFD workspace words when PanGloss returns NFC candidate words, and settles them cleanly", async () => {
    const nfd = "a\u0301d";
    const nfc = "\u00e1d";
    const { c } = await setup(
      {
        stems: { [nfd]: [choice(nfc)] },
        known: [],
      },
      {
        prepare: async () => ({ ok: true, value: [factsOfClass(nfd, 4, "unknown")] }),
      },
    );
    await c.run();
    expect(c.state().rows.map((r) => [r.stem, r.wordCount, r.tokens])).toEqual([[nfc, 1, 4]]);
    expect(c.state().rows[0]?.words.map((w) => w.word)).toEqual([nfc]);
    await c.ignore("/p", [nfc]);
    expect(c.state().rows).toEqual([]);
  });
});
