import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FakeEngine,
  type Lexicon,
  type LexiconDocument,
  type PanGlossEngine,
  type ServeEngineOptions,
} from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { EngineSession, type EngineSessionDeps } from "./engine-session.ts";
import { nodeFs } from "./language-host.ts";

const lexicon = {} as Lexicon;

function writeConfig(root: string, limits: object): void {
  mkdirSync(join(root, ".pangloss"), { recursive: true });
  writeFileSync(
    join(root, ".pangloss", "pangloss.config.json"),
    JSON.stringify({ version: 1, limits }),
  );
}

function setup(over: Partial<EngineSessionDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "vern-session-"));
  const user = join(root, "user");
  mkdirSync(user);
  const engines: ServeEngineOptions[] = [];
  const events = { changes: 0, ready: [] as string[] };
  const state = { guess: false };
  const deps: EngineSessionDeps = {
    resolveBinary: async () => "/bin/pangloss",
    settings: () => ({ guess: state.guess, maxResident: undefined, idleMinutes: undefined }),
    folders: () => [],
    userRoot: user,
    fs: nodeFs,
    sourceOf: () => undefined,
    catalog: () => [],
    defaultProject: () => undefined,
    onLog: () => {},
    configDebounceMs: 20,
    onChange: () => void events.changes++,
    onReady: (p) => void events.ready.push(p),
    createEngine: (o) => {
      engines.push(o);
      return new FakeEngine({ analyses: {}, known: [] });
    },
    ...over,
  };
  const make = (extra: Partial<EngineSessionDeps> = {}) => new EngineSession({ ...deps, ...extra });
  return { session: make(), make, root, user, engines, events, state };
}

describe("EngineSession", () => {
  it("refuses with no_project before one is picked and no_binary when the binary is not prepared", async () => {
    const a = setup();
    expect(await a.session.engineOf(undefined)).toMatchObject({
      ok: false,
      error: { code: "no_project" },
    });
    const b = setup({ resolveBinary: async () => undefined });
    expect(await b.session.engineOf("/p")).toMatchObject({
      ok: false,
      error: { code: "no_binary" },
    });
  });

  it("answers the dictionary flag from --describe without building a pool, once per binary", async () => {
    let asked = 0;
    const t = setup({
      dictionaries: () => [],
      hasDictionaryFlag: async () => {
        asked++;
        return true;
      },
    });
    expect(await t.session.dictionaryFlag()).toBe(true);
    expect(await t.session.dictionaryFlag()).toBe(true);
    expect(asked).toBe(1);
    expect(t.session.pool()).toBeUndefined();
    expect(t.engines).toEqual([]);
    expect(await setup({ resolveBinary: async () => undefined }).session.dictionaryFlag()).toBe(
      false,
    );
  });

  it("hands the minimum PanGloss version to every serve, and tells the person once when one is too old", async () => {
    const told: string[] = [];
    const handlers: ((st: unknown) => void)[] = [];
    const t = setup({
      minVersion: "0.43.2",
      onTooOld: (m) => void told.push(m),
      createEngine: (o) => {
        t.engines.push(o);
        const e = new FakeEngine({ analyses: {}, known: [] });
        e.onStateChange = ((h: (st: unknown) => void) => {
          handlers.push(h);
          return () => {};
        }) as never;
        return e;
      },
    });
    await t.session.engineOf("/p");
    expect(t.engines[0]?.minVersion).toBe("0.43.2");
    const old = { kind: "error", error: { code: "pangloss_too_old", message: "too old" } };
    for (const h of handlers) {
      h(old);
      h(old);
      h({ kind: "error", error: { code: "crashed", message: "x" } });
    }
    expect(told).toEqual(["too old"]);
  });

  it("hands each serve the word lists of its own project, read at every start", async () => {
    const asked: string[] = [];
    const t = setup({
      wordListsOf: (p) => {
        asked.push(p);
        return [{ document: `lists of ${p}` }];
      },
    });
    await t.session.engineOf("/p");
    expect(t.engines[0]?.wordLists?.()).toEqual([{ document: "lists of /p" }]);
    expect(t.engines[0]?.wordLists?.()).toEqual([{ document: "lists of /p" }]);
    expect(asked).toEqual(["/p", "/p"]);
    const none = setup();
    await none.session.engineOf("/p");
    expect(none.engines[0]?.wordLists).toBeUndefined();
  });

  it("hands each serve the text policy of its own project, read at every start, and none without a reader", async () => {
    const asked: string[] = [];
    const t = setup({
      textPolicyOf: (p) => {
        asked.push(p);
        return [{ mode: "set", document: `policy of ${p}` }];
      },
    });
    await t.session.engineOf("/p");
    expect(t.engines[0]?.textPolicy?.()).toEqual([{ mode: "set", document: "policy of /p" }]);
    expect(t.engines[0]?.textPolicy?.()).toEqual([{ mode: "set", document: "policy of /p" }]);
    expect(asked).toEqual(["/p", "/p"]);
    const none = setup();
    await none.session.engineOf("/p");
    expect(none.engines[0]?.textPolicy).toBeUndefined();
  });

  it("startedEngine gives an engine that is starting as well as one that is ready, and starts none", async () => {
    const t = setup();
    expect(t.session.startedEngine("/p")).toBeUndefined();
    await t.session.engineOf("/p");
    expect(t.session.startedEngine("/p")).toBeDefined();
    expect(t.session.startedEngine("/other")).toBeUndefined();
    expect(t.session.startedEngine(undefined)).toBeUndefined();
    expect(t.engines).toHaveLength(1);
  });

  it("lists a serve that is still loading among a catalog's engines, so it is sent a changed list (#598)", async () => {
    const t = setup({
      createEngine: () => {
        const e = new FakeEngine({ analyses: {}, known: [] });
        Object.defineProperty(e, "state", { get: () => ({ kind: "loading", project: "/p" }) });
        e.loadProject = () => new Promise(() => {});
        return e;
      },
    });
    const catalog = [
      { project: "/p", vernacular: ["ta"] },
      { project: "/other", vernacular: ["sw"] },
    ];
    expect(t.session.startedEngines(catalog)).toEqual([]);
    void t.session.engineOf("/p");
    await vi.waitFor(() => expect(t.session.startedEngine("/p")).toBeDefined());
    expect(t.session.startedEngines(catalog).map((e) => [e.project, e.vernacular])).toEqual([
      ["/p", ["ta"]],
    ]);
  });

  it("passes stemClasses to a serve only when --describe says inventory answers it", async () => {
    const yes = setup({ hasStemClasses: async () => true });
    await yes.session.engineOf("/p");
    expect(yes.engines[0]?.stemClasses).toBe(true);
    const no = setup({ hasStemClasses: async () => false });
    await no.session.engineOf("/p");
    expect(no.engines[0]?.stemClasses).toBeUndefined();
  });

  it("passes stemsBatch to a serve only when --describe says stems takes words[]", async () => {
    const yes = setup({ hasStemsBatch: async () => true });
    await yes.session.engineOf("/p");
    expect(yes.engines[0]?.stemsBatch).toBe(true);
    const no = setup({ hasStemsBatch: async () => false });
    await no.session.engineOf("/p");
    expect(no.engines[0]?.stemsBatch ?? false).toBe(false);
  });

  it("tells search how many Added stems the project's PanGloss was handed (#592)", async () => {
    const roots = { entries: [{ id: "pgl_a", state: "active" }] } as unknown as LexiconDocument;
    const { session } = setup({ lexiconOf: (p) => (p === "/p" ? roots : undefined) });
    const withStems = await session.searchDepsFor("/p", lexicon);
    const without = await session.searchDepsFor("/q", lexicon);
    expect(withStems.ok && withStems.value.addedStems).toBe(1);
    expect(without.ok && without.value.addedStems).toBe(0);
  });

  it("hands search the project's own engine, which screens and confirms", async () => {
    const { session } = setup();
    const first = await session.searchDepsFor("/p", lexicon);
    expect(first.ok && typeof first.value.engine.screen).toBe("function");
    expect(first.ok && first.value.lexicon).toBe(lexicon);
  });

  it("takes guess from the pool's settings snapshot until the pool is rebuilt", async () => {
    const { session, engines, state } = setup();
    await session.searchDepsFor("/p", lexicon);
    state.guess = true; // the live setting moved, but this pool was built with false
    await session.searchDepsFor("/q", lexicon);
    expect(engines.map((e) => e.guess)).toEqual([false, false]);
    await session.reset();
    await session.searchDepsFor("/p", lexicon);
    expect(engines.at(-1)?.guess).toBe(true);
  });

  it("keeps the serves when a setting event changes nothing the pool was built from, and resets when it does", async () => {
    const { session, engines, state } = setup();
    const first = await session.searchDepsFor("/p", lexicon);
    const pool = session.pool();
    await session.settingsChanged(); // VS Code fires for a key written with its current value
    expect(session.pool()).toBe(pool);
    expect(first.ok && (await session.searchDepsFor("/p", lexicon)).ok).toBe(true);
    expect(engines).toHaveLength(1);
    state.guess = true;
    await session.settingsChanged();
    expect(session.pool()).toBeUndefined();
    await session.searchDepsFor("/p", lexicon);
    expect(engines).toHaveLength(2);
    expect(engines.at(-1)?.guess).toBe(true);
  });

  it("counts restarts and settles only when no restart is waiting or under way", async () => {
    const a = setup();
    const folder = join(a.root, "ws");
    writeConfig(folder, { workSteps: 1 });
    const session = a.make({ folders: () => [folder] });
    await session.engineOf("/p");
    expect(session.epoch).toBe(0);
    await session.whenSettled();
    // A changed config file is being weighed: a reader waits for the verdict, which is a restart here.
    writeConfig(folder, { workSteps: 2 });
    const weighed = session.configFilesChanged();
    const epochThen = session.epoch;
    await session.whenSettled();
    // The reader is let go only after the restart: the epoch has already moved.
    expect(session.epoch).toBe(epochThen + 1);
    expect(await weighed).toBe(true);
  });

  it("keeps the build when a setting event with unchanged values lands while the pool is building", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const log: string[] = [];
    const { session, engines } = setup({
      onLog: (l) => void log.push(l),
      resolveBinary: async () => {
        await gate;
        return "/bin/pangloss";
      },
    });
    const pending = session.searchDepsFor("/p", lexicon);
    await Promise.resolve();
    const event = session.settingsChanged(); // lands mid-build, no snapshot yet
    release();
    await event;
    expect((await pending).ok).toBe(true);
    expect(session.pool()).toBeDefined();
    expect(log.filter((l) => l === "pool: build begins")).toHaveLength(1);
    expect(log).not.toContain("pool: reset");
    await session.searchDepsFor("/q", lexicon);
    expect(engines).toHaveLength(2); // two projects on one pool, no rebuild
    expect(engines.every((e) => e.guess === false)).toBe(true);
  });

  it("resets after the build when a setting moved while the pool was building", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { session, engines, state } = setup({
      resolveBinary: async () => {
        await gate;
        return "/bin/pangloss";
      },
    });
    const pending = session.searchDepsFor("/p", lexicon);
    await Promise.resolve();
    const event = session.settingsChanged();
    state.guess = true; // the build reads settings after the gate opens, so it sees true
    release();
    await event;
    await pending;
    expect(engines.at(-1)?.guess).toBe(true);
    expect(session.pool()).toBeDefined();
  });

  it("rejects settingsChanged when the binary cannot be resolved, so the host can show it", async () => {
    let fail = false;
    const { session } = setup({
      resolveBinary: async () => {
        if (fail) throw new Error("download failed");
        return "/bin/pangloss";
      },
    });
    await session.searchDepsFor("/p", lexicon);
    fail = true;
    await expect(session.settingsChanged()).rejects.toThrow("download failed");
  });

  it("resets when the binary a setting points at changes", async () => {
    let binary = "/bin/a";
    const { session, engines } = setup({ resolveBinary: async () => binary });
    await session.searchDepsFor("/p", lexicon);
    binary = "/bin/b";
    await session.settingsChanged();
    await session.searchDepsFor("/p", lexicon);
    expect(engines.map((e) => e.command)).toEqual(["/bin/a", "/bin/b"]);
  });

  it("refuses a project that has no lexicon", async () => {
    const { session } = setup();
    expect(await session.searchDepsFor("/p", undefined)).toMatchObject({
      ok: false,
      error: { code: "no_project", message: "project /p is not open" },
    });
  });

  it("gives each serve the limits of the workspace folder that owns the project", async () => {
    const { make, root, engines } = setup();
    const one = join(root, "one");
    const two = join(root, "two");
    writeConfig(one, { workSteps: 111 });
    writeConfig(two, { workSteps: 222 });
    const session = make({
      folders: () => [one, two],
      sourceOf: (p) => (p === "/in-two" ? join(two, "x.fwdata") : join(one, "y.fwdata")),
    });
    await session.searchDepsFor("/in-one", lexicon);
    await session.searchDepsFor("/in-two", lexicon);
    expect(engines.map((e) => e.limits)).toEqual([{ workSteps: 111 }, { workSteps: 222 }]);
  });

  it("falls back to the first folder for a project outside every folder, and to the user scope with no folder", async () => {
    const a = setup();
    writeConfig(a.user, { timeMs: 5 });
    const first = join(a.root, "first");
    writeConfig(first, { timeMs: 9 });
    await a.make({ folders: () => [first], sourceOf: () => "/elsewhere/x.fwdata" }).engineOf("/p");
    await a.session.engineOf("/p");
    expect(a.engines.map((e) => e.limits)).toEqual([{ timeMs: 9 }, { timeMs: 5 }]);
  });

  it("re-reads limits when a config file changes, and keeps the serves when only other fields changed", async () => {
    const a = setup();
    const folder = join(a.root, "ws");
    writeConfig(folder, { workSteps: 1 });
    const session = a.make({ folders: () => [folder] });
    expect(await session.configFilesChanged()).toBe(false); // nothing built yet
    await session.engineOf("/p");
    writeFileSync(
      join(folder, ".pangloss", "pangloss.config.json"),
      JSON.stringify({ version: 1, limits: { workSteps: 1 }, languages: ["id"] }),
    );
    expect(await session.configFilesChanged()).toBe(false);
    writeConfig(folder, { workSteps: 2 });
    expect(await session.configFilesChanged()).toBe(true);
    await session.engineOf("/p");
    expect(a.engines.map((e) => e.limits)).toEqual([{ workSteps: 1 }, { workSteps: 2 }]);
  });

  it("coalesces a burst of config events into one check and at most one reset", async () => {
    const a = setup();
    const folder = join(a.root, "ws");
    writeConfig(folder, { workSteps: 1 });
    const session = a.make({ folders: () => [folder] });
    await session.engineOf("/p");
    let before = a.events.changes;
    await session.reset(); // what one reset of a built pool repaints
    const perReset = a.events.changes - before;
    await session.engineOf("/p");
    before = a.events.changes;
    writeConfig(folder, { workSteps: 2 });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => session.configFilesChanged()),
    );
    expect(results).toEqual(Array(6).fill(true));
    expect(a.events.changes - before).toBe(perReset);
  });

  it("keeps the previous limits while a config file is half written", async () => {
    const a = setup();
    const folder = join(a.root, "ws");
    writeConfig(folder, { workSteps: 1 });
    const session = a.make({ folders: () => [folder] });
    await session.engineOf("/p");
    const before = a.events.changes;
    writeFileSync(
      join(folder, ".pangloss", "pangloss.config.json"),
      '{ "version": 1, "limits": { "workS',
    );
    expect(await session.configFilesChanged()).toBe(false);
    expect(a.events.changes).toBe(before);
    writeConfig(folder, { workSteps: 3 });
    expect(await session.configFilesChanged()).toBe(true);
    await session.engineOf("/p");
    expect(a.engines.at(-1)?.limits).toEqual({ workSteps: 3 });
  });

  it("fails an analyze that is in flight when the pool is reset, without throwing", async () => {
    let finish: (() => void) | undefined;
    const slow = (): PanGlossEngine => {
      const inner = new FakeEngine({ analyses: {}, known: [] });
      return {
        get state() {
          return inner.state;
        },
        onStateChange: (l) => inner.onStateChange(l),
        loadProject: (path) => inner.loadProject(path),
        screen: (o, w, opts) => inner.screen(o, w, opts),
        segment: (r, o) => inner.segment(r, o),
        check: (w, o) => inner.check(w, o),
        suggest: (w, o) => inner.suggest(w, o),
        stems: (w, o) => inner.stems(w, o),
        stemPreview: (w, s, c, o) => inner.stemPreview(w, s, c, o),
        inventory: (o) => inner.inventory(o),
        lexicon: (d, o) => inner.lexicon(d, o),
        readings: () => new Promise(() => {}),
        analyze: () =>
          new Promise((resolve) => {
            finish = () => resolve({ ok: false, error: { code: "cancelled", message: "stopped" } });
          }),
        dispose: async () => {
          finish?.();
          await inner.dispose();
        },
      };
    };
    const { session } = setup({ createEngine: slow });
    const engine = await session.engineOf("/p");
    if (!engine.ok) throw new Error("no engine");
    const pending = engine.value.analyze("w");
    await new Promise((r) => setTimeout(r, 5));
    await session.reset();
    expect(await pending).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("after stop (#494) a late engine, search or readiness request gets no_project and starts nothing", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const t = setup({
      resolveBinary: async () => {
        await gate;
        return "/bin/pangloss";
      },
    });
    const starting = t.session.engineOf("/p"); // PanGloss is being prepared
    await new Promise((r) => setTimeout(r, 5));
    await t.session.stop(); // the project is closed meanwhile
    const lateEngine = await t.session.engineOf("/p");
    const lateSearch = await t.session.searchDepsFor("/p", lexicon);
    open();
    const early = await starting;
    for (const r of [early, lateEngine, lateSearch])
      expect(r).toMatchObject({ ok: false, error: { code: "no_project" } });
    expect(t.engines).toHaveLength(0);
    expect(t.session.readyEngine("/p")).toBeUndefined();
    expect(t.session.loaded()).toEqual([]);
    // Choosing a project again starts PanGloss at once.
    t.session.resume();
    expect((await t.session.engineOf("/p")).ok).toBe(true);
    expect(t.engines).toHaveLength(1);
  });

  it("hands the import warnings of a serve start to the host once, until they change", async () => {
    const seen: string[][] = [];
    const warn = (code: string) => ({ level: "warning", code, description: `${code} d` });
    let diagnostics = [warn("fwdata.conflicting-spelling-marks")];
    const { session } = setup({
      createEngine: () => new FakeEngine({ analyses: {}, known: [], diagnostics }),
      onImportWarnings: (_p, ds) => void seen.push(ds.map((d) => d.code)),
    });
    await session.engineOf("/p");
    await session.reset();
    await session.engineOf("/p");
    expect(seen).toEqual([["fwdata.conflicting-spelling-marks"]]);
    diagnostics = [
      warn("fwdata.conflicting-spelling-marks"),
      warn("fwdata.unrecognized-enum-value"),
    ];
    await session.reset();
    await session.engineOf("/p");
    expect(seen).toEqual([
      ["fwdata.conflicting-spelling-marks"],
      ["fwdata.conflicting-spelling-marks", "fwdata.unrecognized-enum-value"],
    ]);
  });

  it("repaints on a state change and reports the ready edge once", async () => {
    const { session, events } = setup();
    await session.engineOf("/p");
    expect(events.ready).toEqual(["/p"]);
    expect(events.changes).toBeGreaterThan(0);
  });

  describe("import warnings across FieldWorks saves", () => {
    const warn = (code: string, subject = "a") => ({
      level: "warning",
      code,
      description: `${code} ${subject}`,
      subjects: [subject],
    });
    function warned(
      initial: ReturnType<typeof warn>[],
      sourceOf: (p: string) => string | undefined,
    ) {
      const state = { diagnostics: initial };
      const seen: string[] = [];
      const { session } = setup({
        sourceOf,
        createEngine: () =>
          new FakeEngine({ analyses: {}, known: [], diagnostics: state.diagnostics }),
        onImportWarnings: (p, ds) => void seen.push(`${p}: ${ds.map((d) => d.code).join(",")}`),
      });
      return { state, seen, session };
    }
    const source = (p: string) => p.replace(/-\d+$/, "");

    it("tells once for the same warnings on a new cached copy of one source (a save)", async () => {
      const t = warned([warn("w1")], source);
      await t.session.engineOf("/cache/x.fwdata-1");
      await t.session.engineOf("/cache/x.fwdata-2");
      await t.session.engineOf("/cache/x.fwdata-3");
      expect(t.seen).toEqual(["/cache/x.fwdata-1: w1"]);
    });

    it("tells again when the set of warnings changes, and when it clears and returns", async () => {
      const t = warned([warn("w1")], source);
      await t.session.engineOf("/cache/x.fwdata-1");
      t.state.diagnostics = [warn("w1"), warn("w2")];
      await t.session.engineOf("/cache/x.fwdata-2");
      t.state.diagnostics = [warn("w1", "b"), warn("w2")];
      await t.session.engineOf("/cache/x.fwdata-3");
      t.state.diagnostics = [];
      await t.session.engineOf("/cache/x.fwdata-4");
      t.state.diagnostics = [warn("w1", "b"), warn("w2")];
      await t.session.engineOf("/cache/x.fwdata-5");
      expect(t.seen).toEqual([
        "/cache/x.fwdata-1: w1",
        "/cache/x.fwdata-2: w1,w2",
        "/cache/x.fwdata-3: w1,w2",
        "/cache/x.fwdata-5: w1,w2",
      ]);
    });

    it("ignores the order of the warnings", async () => {
      const t = warned([warn("w1"), warn("w2")], source);
      await t.session.engineOf("/cache/x.fwdata-1");
      t.state.diagnostics = [warn("w2"), warn("w1")];
      await t.session.engineOf("/cache/x.fwdata-2");
      expect(t.seen).toHaveLength(1);
    });

    it("keeps projects apart, and a project with no known source is keyed by its own path", async () => {
      const t = warned([warn("w1")], source);
      await t.session.engineOf("/cache/x.fwdata-1");
      await t.session.engineOf("/cache/y.fwdata-1");
      expect(t.seen).toEqual(["/cache/x.fwdata-1: w1", "/cache/y.fwdata-1: w1"]);
      const u = warned([warn("w1")], () => undefined);
      await u.session.engineOf("/p-1");
      await u.session.engineOf("/p-2");
      await u.session.reset();
      await u.session.engineOf("/p-1");
      expect(u.seen).toEqual(["/p-1: w1", "/p-2: w1"]);
    });
  });
});
