import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  chooseSource,
  DICTIONARIES_CAPABILITY,
  type DictionaryEntry,
  type DictionaryList,
  DictionaryStore,
  dictionaryFor,
  dictionaryListProblems,
  dictionaryUrl,
  PINNED_DICTIONARIES,
  parseSourceOverrides,
  ServeEngine,
} from "../src/index.ts";

const dirs: string[] = [];
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-dict-"));
  dirs.push(d);
  return d;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("the pinned dictionary list", () => {
  it("has a pinned version, both sha256, and a licence for every entry", () => {
    expect(dictionaryListProblems()).toEqual([]);
    expect(PINNED_DICTIONARIES.dictionaries.length).toBeGreaterThan(50);
  });

  it("reports a missing licence, a range, a bad hash and a duplicate tag", () => {
    const e = PINNED_DICTIONARIES.dictionaries[0] as DictionaryEntry;
    const bad: DictionaryList = {
      ...PINNED_DICTIONARIES,
      dictionaries: [
        { ...e, licence: "" },
        { ...e, tag: "x1", version: "^2.0.0" },
        { ...e, tag: "x2", dic: { bytes: 1, sha256: "abc" } },
        { ...e, tag: e.tag.toUpperCase() },
      ],
    };
    const p = dictionaryListProblems(bad).join("\n");
    expect(p).toContain("licence");
    expect(p).toContain("version is not pinned");
    expect(p).toContain("dic sha256");
    expect(p).toContain("duplicate tag");
  });

  it("matches the exact tag, then the bare primary tag, then a lone variant", () => {
    expect(dictionaryFor("en-GB")?.tag).toBe("en-GB");
    expect(dictionaryFor("en-NZ")?.tag).toBe("en");
    expect(dictionaryFor("pt-BR")?.tag).toBe("pt");
    expect(dictionaryFor("sw")).toBeUndefined();
    expect(dictionaryFor("zzz")).toBeUndefined();
  });
});

describe("source choice", () => {
  const none = new Map();
  const has =
    (...tags: string[]) =>
    (t: string) =>
      tags.includes(t);
  it("is the grammar, else a dictionary, else unchecked", () => {
    expect(
      chooseSource("en", { hasGrammar: true, overrides: none, hasDictionary: has("en") }),
    ).toBe("grammar");
    expect(
      chooseSource("en", { hasGrammar: false, overrides: none, hasDictionary: has("en") }),
    ).toBe("dictionary");
    expect(
      chooseSource("sw", { hasGrammar: false, overrides: none, hasDictionary: has("en") }),
    ).toBe("unchecked");
  });
  it("lets vern.spell.sources override, one source per language", () => {
    const o = parseSourceOverrides({
      en: "dictionary",
      fr: "off",
      de: "grammar",
      xx: "both",
      yy: 3,
    });
    expect([...o.keys()].sort()).toEqual(["de", "en", "fr"]);
    expect(chooseSource("en", { hasGrammar: true, overrides: o, hasDictionary: has("en") })).toBe(
      "dictionary",
    );
    expect(chooseSource("fr", { hasGrammar: true, overrides: o, hasDictionary: has("fr") })).toBe(
      "off",
    );
    expect(chooseSource("de", { hasGrammar: false, overrides: o, hasDictionary: has("de") })).toBe(
      "unchecked",
    );
    expect(chooseSource("en", { hasGrammar: true, overrides: o, hasDictionary: has() })).toBe(
      "unchecked",
    );
  });
});

describe("downloading a dictionary", () => {
  const aff = new TextEncoder().encode("SET UTF-8\n");
  const dic = new TextEncoder().encode("2\nkitabu\nmtoto\n");
  const entry: DictionaryEntry = {
    tag: "sw",
    package: "dictionary-sw",
    version: "1.2.3",
    licence: "MIT",
    aff: { bytes: aff.length, sha256: sha(aff) },
    dic: { bytes: dic.length, sha256: sha(dic) },
  };
  const list: DictionaryList = {
    source: "t",
    urlTemplate: "https://x/{package}@{version}/index.{ext}",
    dictionaries: [entry],
  };
  const fetchOf = (files: Record<string, Uint8Array>) => async (url: string) => {
    const f = files[url];
    if (!f) throw new Error(`no ${url}`);
    return f;
  };

  it("keeps both files when the pinned sha256 match, and finds them again", async () => {
    const store = new DictionaryStore(tmp());
    const urls: string[] = [];
    const pack = await store.download(
      entry,
      async (u) => {
        urls.push(u);
        return u.endsWith(".aff") ? aff : dic;
      },
      list,
    );
    expect(urls).toEqual([
      "https://x/dictionary-sw@1.2.3/index.aff",
      "https://x/dictionary-sw@1.2.3/index.dic",
    ]);
    expect(pack.origin).toBe("pinned");
    expect(readFileSync(pack.dic)).toEqual(Buffer.from(dic));
    expect(store.packFor("sw", list)?.aff).toBe(pack.aff);
    expect(dictionaryUrl(entry, "dic", list)).toBe(urls[1]);
  });

  it("refuses a file whose sha256 differs and writes nothing", async () => {
    const dir = tmp();
    const store = new DictionaryStore(dir);
    const tampered = new TextEncoder().encode("2\nkitabu\nEVIL!\n");
    await expect(
      store.download(entry, async (u) => (u.endsWith(".aff") ? aff : tampered), list),
    ).rejects.toThrow(/does not match the pinned sha256/);
    expect(store.packFor("sw", list)).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not use a pinned copy that was changed on disk", async () => {
    const store = new DictionaryStore(tmp());
    const pack = await store.download(entry, async (u) => (u.endsWith(".aff") ? aff : dic), list);
    writeFileSync(pack.dic, "changed");
    expect(store.packFor("sw", list)).toBeUndefined();
  });

  it("prefers the user's own pair", async () => {
    const store = new DictionaryStore(tmp());
    await store.download(entry, async (u) => (u.endsWith(".aff") ? aff : dic), list);
    store.addUser("sw", aff, dic);
    expect(store.packFor("sw", list)?.origin).toBe("user");
    expect(() => store.addUser("sw", new Uint8Array(), dic)).toThrow(/empty/);
  });
});

describe("handing packs to PanGloss", () => {
  const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
  const pack = { language: "en", aff: "/d/en.aff", dic: "/d/en.dic", origin: "pinned" as const };
  const load = async (capabilities: string[], extra: object[]) => {
    const path = join(tmp(), "t.jsonl");
    const lines = [
      { type: "transcript", pin: "t", schema: "pangloss.serve", schemaVersion: 4 },
      {
        type: "ready",
        schema: "pangloss.serve",
        schemaVersion: 4,
        loadMs: 1,
        diagnostics: [],
        grammarId: "pg1:aa:bb:0.39.99+0123456789ab",
        capabilities,
      },
      ...extra,
    ];
    writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const log: string[] = [];
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: [fake],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      onLog: (l) => log.push(l),
      dictionaries: () => [pack],
    });
    engines.push(e);
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    return { e, log };
  };
  const loadEntry = {
    request: { op: "load_dictionary", language: "en", aff: "/d/en.aff", dic: "/d/en.dic" },
    response: { type: "result", op: "load_dictionary", language: "en" },
  };

  it("sends nothing to a PanGloss that does not advertise dictionaries (the capability-absent path)", async () => {
    const { e, log } = await load(["check", "suggest"], []);
    expect(e.state.kind).toBe("ready");
    expect(log.filter((l) => l.includes("dictionary"))).toEqual([]);
  });

  it("sends one load_dictionary per pack when it does", async () => {
    const { log } = await load(["check", "suggest", DICTIONARIES_CAPABILITY], [loadEntry]);
    expect(log.filter((l) => l.includes("not loaded"))).toEqual([]);
  });

  it("logs a refused pack once and stays ready", async () => {
    const { e, log } = await load(["check", DICTIONARIES_CAPABILITY], []);
    expect(e.state.kind).toBe("ready");
    expect(log.some((l) => l.startsWith("dictionary en not loaded"))).toBe(true);
  });
});
