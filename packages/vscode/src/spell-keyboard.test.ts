import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, type FakeEngineData, KeyboardImportError } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureKmp } from "../../engine/test/keyboard/make-kmp.ts";
import { type KeyboardAsker, keyboardShower, SpellKeyboard } from "./spell-keyboard.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const keyboards = [
  { layout: "fr-windows", layoutName: "French", languages: ["fr"] },
  { layout: "pt-abnt2", layoutName: "Portuguese (Brazil)", languages: ["pt"], uncertain: true },
  { layout: "en-windows", layoutName: "US" },
];

const make = (setting?: Record<string, string>, data: Partial<FakeEngineData> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "vern-spell-kbd-"));
  dirs.push(dir);
  const log: string[] = [];
  const warned: string[] = [];
  const resolved: (string | undefined)[] = [];
  const kb = new SpellKeyboard({
    storageDir: dir,
    setting: () => setting,
    log: (l) => log.push(l),
    warn: (m) => warned.push(m),
    onResolved: (l) => resolved.push(l),
  });
  const engine = new FakeEngine({ analyses: {}, known: [], keyboards, ...data });
  return { kb, log, warned, resolved, engine, ready: () => engine.loadProject("/p") };
};

describe("SpellKeyboard", () => {
  it("asks PanGloss for the language's keyboard and labels it with the answer", async () => {
    const { kb, engine, ready } = make();
    await ready();
    expect(kb.label("fr").text).toBe("$(keyboard) Keyboard"); // not asked yet
    const t = await kb.costTable(engine, "fr");
    expect(t?.source).toBe("cldr:fr-windows");
    expect(engine.keyboardCalls).toEqual([{ language: "fr" }]);
    expect(kb.label("fr").text).toContain("French");
    expect(kb.label("fr").tooltip).toContain("chosen for the language");
    await kb.costTable(engine, "pt");
    expect(kb.label("pt").tooltip).toContain("unconfirmed");
  });

  it("sends no table for a language with no keyboard (unknown_keyboard), never a US QWERTY default", async () => {
    const { kb, engine, ready } = make();
    await ready();
    expect(await kb.costTable(engine, "sw")).toBeUndefined();
    expect(await kb.costTable(engine, "zzz")).toBeUndefined();
    expect(await kb.costTable(engine, undefined)).toBeUndefined();
    // Asked by language only; with no language nothing is asked (an empty request would answer US QWERTY).
    expect(engine.keyboardCalls).toEqual([{ language: "sw" }, { language: "zzz" }]);
    for (const c of engine.keyboardCalls) expect(Object.keys(c).length).toBe(1);
    expect(kb.label("sw").text).toBe("$(keyboard) US QWERTY");
    expect(kb.label("sw").tooltip).toContain("not weighted");
  });

  it("sends the explicit layout only where vern.spell.keyboard sets it", async () => {
    const { kb, engine, ready } = make({ zzz: "en-windows" });
    await ready();
    const t = await kb.costTable(engine, "zzz");
    expect(t?.source).toBe("cldr:en-windows");
    expect(engine.keyboardCalls).toEqual([{ layout: "en-windows" }]);
    expect(kb.label("zzz").tooltip).toContain("set by vern.spell.keyboard");
    expect(await kb.costTable(engine, "sw")).toBeUndefined(); // no setting for sw: not the English table
  });

  it("reads a language-region key for a language-only setting", async () => {
    const { kb, engine, ready } = make({ fr: "pt-abnt2" });
    await ready();
    expect((await kb.costTable(engine, "fr-CA"))?.source).toBe("cldr:pt-abnt2");
  });

  it("falls back to the language when a setting names a layout PanGloss lacks, and says so", async () => {
    const { kb, engine, ready, log } = make({ fr: "zz-windows" });
    await ready();
    const t = await kb.costTable(engine, "fr");
    expect(t?.source).toBe("cldr:fr-windows");
    expect(engine.keyboardCalls).toEqual([{ layout: "zz-windows" }, { language: "fr" }]);
    expect(log.join()).toContain("not a layout PanGloss has");
    expect(kb.label("fr").tooltip).toContain("not a layout PanGloss has");
  });

  it("asks once per PanGloss version and request, and again after an error", async () => {
    const { kb, engine, ready } = make();
    await ready();
    await Promise.all([kb.costTable(engine, "fr"), kb.costTable(engine, "fr")]);
    await kb.costTable(engine, "fr");
    expect(engine.keyboardCalls).toHaveLength(1);
    // A PanGloss that does not list the op builds no tables, quietly.
    const none = make(undefined, { keyboards: undefined });
    await none.ready();
    expect(await none.kb.costTable(none.engine, "fr")).toBeUndefined();
    expect(none.log).toEqual([]);
  });

  it("keeps an answer per PanGloss version: a new version is asked again", async () => {
    const { kb } = make();
    let asked = 0;
    const engineAt = (version: string) =>
      ({
        state: { kind: "ready", project: "/p", loadMs: 0, engine: { version } },
        async keyboardCostTable() {
          asked++;
          return {
            ok: true,
            value: {
              costTable: { source: `cldr:fr@${version}` },
              layout: "fr-windows",
              layoutName: "French",
              chosenBy: "language",
              uncertain: false,
            },
          };
        },
      }) as unknown as KeyboardAsker;
    const old = engineAt("0.44.0");
    await kb.costTable(old, "fr");
    await kb.costTable(engineAt("0.44.0"), "fr"); // a restarted PanGloss of the same version
    expect(asked).toBe(1);
    expect((await kb.costTable(engineAt("0.45.0"), "fr"))?.source).toBe("cldr:fr@0.45.0");
    expect(asked).toBe(2);
  });

  it("does not keep an error: an engine that has not loaded answers not_loaded, and is asked again", async () => {
    const { kb, engine, log } = make();
    expect(await kb.costTable(engine, "fr")).toBeUndefined();
    expect(log.join()).toContain("not_loaded");
    await engine.loadProject("/p");
    expect((await kb.costTable(engine, "fr"))?.source).toBe("cldr:fr-windows");
  });

  it("tells the status bar when a language's keyboard becomes known", async () => {
    const { kb, engine, ready, resolved } = make();
    await ready();
    await kb.costTable(engine, "fr");
    await kb.costTable(engine, "fr");
    expect(resolved).toEqual(["fr"]);
    kb.forget();
    expect(kb.label("fr").text).toBe("$(keyboard) Keyboard");
  });
});

describe("SpellKeyboard status bar", () => {
  it("warm asks a ready engine and names the keyboard", async () => {
    const { kb, engine, ready } = make();
    await ready();
    await kb.warm(engine, "fr");
    expect(engine.keyboardCalls).toEqual([{ language: "fr" }]);
    expect(kb.label("fr").text).toContain("French");
  });

  it("warm never wakes an idle engine, and reads its kept answers at the last version seen", async () => {
    const { kb, engine, ready } = make();
    await ready();
    await kb.warm(engine, "fr");
    // The engine goes idle (the pool evicted it), the label is forgotten (a setting changed).
    await engine.dispose();
    expect(engine.state.kind).toBe("idle");
    kb.forget();
    await kb.warm(engine, "fr");
    expect(engine.keyboardCalls).toHaveLength(1); // nothing sent to the idle engine
    expect(kb.label("fr").text).toContain("French"); // read from the kept answer
    // A language never asked: nothing is sent and the label stays a placeholder.
    await kb.warm(engine, "pt");
    expect(engine.keyboardCalls).toHaveLength(1);
    expect(kb.label("pt").text).toBe("$(keyboard) Keyboard");
    // A suggestion still asks, which starts an engine.
    expect(await kb.costTable(engine, "pt")).toBeUndefined(); // the fake answers not_loaded when idle
    expect(engine.keyboardCalls).toHaveLength(2);
  });

  it("leaves the placeholder when this PanGloss has no keyboardCostTable", async () => {
    const { kb, engine, ready } = make(undefined, { keyboards: undefined });
    await ready();
    expect(kb.label("fr").text).toBe("$(keyboard) Keyboard");
    await kb.warm(engine, "fr");
    expect(kb.label("fr").text).toBe("$(keyboard) US QWERTY");
    expect(kb.label("fr").tooltip).toContain("does not build keyboard tables");
  });
});

describe("keyboardShower", () => {
  const later = () => {
    let release: (e: KeyboardAsker) => void = () => {};
    const p = new Promise<KeyboardAsker>((r) => {
      release = r;
    });
    return { p, release };
  };
  const stub = (): KeyboardAsker => ({ state: { kind: "idle" } }) as KeyboardAsker;

  it("does not let an older publish's engine overwrite a newer language or a hidden bar", async () => {
    const shown: (string | undefined)[] = [];
    const first = later();
    const second = later();
    const engines = [first.p, second.p];
    const show = keyboardShower(
      { show: (lang, engine) => shown.push(engine ? `${lang}+engine` : lang) },
      () => engines.shift() as Promise<KeyboardAsker>,
    );
    show({ lang: "fr", project: "p" });
    show({ lang: "pt", project: "p" });
    first.release(stub());
    await first.p;
    await Promise.resolve();
    expect(shown).toEqual(["fr", "pt"]); // the late fr engine is dropped
    second.release(stub());
    await second.p;
    await Promise.resolve();
    expect(shown).toEqual(["fr", "pt", "pt+engine"]);
  });

  it("a publish with no language hides the bar and drops an engine still on its way", async () => {
    const shown: (string | undefined)[] = [];
    const slow = later();
    const show = keyboardShower(
      { show: (lang, engine) => shown.push(engine ? `${lang}+engine` : lang) },
      () => slow.p,
    );
    show({ lang: "fr", project: "p" });
    show(undefined);
    slow.release(stub());
    await slow.p;
    await Promise.resolve();
    expect(shown).toEqual(["fr", undefined]);
  });
});

describe("SpellKeyboard Keyman import", () => {
  it("imports a .kmp, keeps the raw .kmx, and sends it with its id and version through a keyman: setting", async () => {
    const { kb, engine, ready, log } = make({ sw: "keyman:test_az" });
    await ready();
    expect(await kb.costTable(engine, "sw")).toBeUndefined(); // not imported: no table (not the English default)
    expect(log.join()).toContain("not imported");
    expect(engine.keyboardCalls).toEqual([{ language: "sw" }]);
    expect(kb.importKmp(fixtureKmp())).toEqual({ id: "keyman:test_az", name: "Test AZ" });
    const t = await kb.costTable(engine, "sw");
    expect(t?.source).toBe("keyman:test_az@1.2");
    const sent = engine.keyboardCalls.at(-1);
    expect(sent).toMatchObject({ keyboardId: "test_az", keyboardVersion: "1.2" });
    expect(sent && "kmx" in sent && Buffer.from(sent.kmx, "base64").subarray(0, 4).toString()).toBe(
      "KXTS",
    );
    expect(kb.label("sw").text).toContain("keyman:test_az");
    expect(kb.label("sw").tooltip).toContain("imported Keyman keyboard");
  });

  it("keeps an imported keyboard across SpellKeyboard instances (the user's files)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-spell-kbd-"));
    dirs.push(dir);
    const deps = { storageDir: dir, setting: () => ({ sw: "keyman:test_az" }), log: () => {} };
    new SpellKeyboard(deps).importKmp(fixtureKmp());
    const engine = new FakeEngine({ analyses: {}, known: [], keyboards });
    await engine.loadProject("/p");
    expect((await new SpellKeyboard(deps).costTable(engine, "sw"))?.source).toBe(
      "keyman:test_az@1.2",
    );
  });

  it("does not use a sequence-driven keyboard (sil_ipa: keysRecovered 0), warns once, and falls back to the language", async () => {
    const { kb, engine, ready, log, warned } = make(
      { fr: "keyman:test_az" },
      {
        kmxRecovery: {
          keysRecovered: 0,
          notes: ["every rule needs earlier keystrokes: a sequence-driven keyboard"],
        },
      },
    );
    await ready();
    kb.importKmp(fixtureKmp());
    const t = await kb.costTable(engine, "fr");
    expect(t?.source).toBe("cldr:fr-windows"); // the language's own keyboard, not a table of US characters
    expect(engine.keyboardCalls.map((c) => ("kmx" in c ? "kmx" : Object.keys(c)[0]))).toEqual([
      "kmx",
      "language",
    ]);
    expect(log.join()).toContain("sequence-driven");
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("Test AZ");
    expect(warned[0]).toContain("PanGloss read 0 keys");
    await kb.costTable(engine, "fr");
    expect(warned).toHaveLength(1); // once per package
  });

  it("uses a sequence-driven keyboard for no table when the language has none either", async () => {
    const { kb, engine, ready } = make(
      { sw: "keyman:test_az" },
      { kmxRecovery: { keysRecovered: 2 } },
    );
    await ready();
    kb.importKmp(fixtureKmp());
    expect(await kb.costTable(engine, "sw")).toBeUndefined();
  });

  it("still refuses a package that is not safe, at import", () => {
    const { kb } = make();
    expect(() => kb.importKmp(Buffer.from("not a zip"))).toThrow(KeyboardImportError);
  });
});
