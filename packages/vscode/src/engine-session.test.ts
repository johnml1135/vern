import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, type Lexicon, type QueryScreen, type ServeEngineOptions } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { EngineSession, type EngineSessionDeps, type ScreenSpec } from "./engine-session.ts";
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
  const screens: ScreenSpec[] = [];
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
    onChange: () => void events.changes++,
    onReady: (p) => void events.ready.push(p),
    createEngine: (o) => {
      engines.push(o);
      return new FakeEngine({ analyses: {}, known: [] });
    },
    createScreen: (s) => {
      screens.push(s);
      return { grammar: s.grammar } as QueryScreen;
    },
    ...over,
  };
  const make = (extra: Partial<EngineSessionDeps> = {}) => new EngineSession({ ...deps, ...extra });
  return { session: make(), make, root, user, engines, screens, events, state };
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

  it("builds one query screen per project and reuses it", async () => {
    const { session, screens } = setup();
    const first = await session.searchDepsFor("/p", lexicon);
    const second = await session.searchDepsFor("/p", lexicon);
    await session.searchDepsFor("/q", lexicon);
    expect(first.ok && second.ok && first.value.screen === second.value.screen).toBe(true);
    expect(screens.map((s) => s.grammar)).toEqual(["/p", "/q"]);
  });

  it("takes guess from the pool's settings snapshot until the pool is rebuilt", async () => {
    const { session, screens, engines, state } = setup();
    await session.searchDepsFor("/p", lexicon);
    state.guess = true; // the live setting moved, but this pool was built with false
    await session.searchDepsFor("/q", lexicon);
    expect(screens.map((s) => s.guess)).toEqual([false, false]);
    expect(engines.map((e) => e.guess)).toEqual([false, false]);
    await session.reset();
    await session.searchDepsFor("/p", lexicon);
    expect(screens.at(-1)?.guess).toBe(true);
    expect(engines.at(-1)?.guess).toBe(true);
  });

  it("refuses a project that has no lexicon", async () => {
    const { session } = setup();
    expect(await session.searchDepsFor("/p", undefined)).toMatchObject({
      ok: false,
      error: { code: "no_project", message: "project /p is not open" },
    });
  });

  it("gives each serve and screen the limits of the workspace folder that owns the project", async () => {
    const { make, root, engines, screens } = setup();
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
    expect(screens.map((sp) => sp.limits)).toEqual([{ workSteps: 111 }, { workSteps: 222 }]);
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

  it("repaints on a state change and reports the ready edge once", async () => {
    const { session, events } = setup();
    await session.engineOf("/p");
    expect(events.ready).toEqual(["/p"]);
    expect(events.changes).toBeGreaterThan(0);
  });
});
