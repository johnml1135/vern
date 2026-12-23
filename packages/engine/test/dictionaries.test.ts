import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  chooseSource,
  DICTIONARIES_CAPABILITY,
  type DictionaryEntry,
  type DictionaryList,
  DictionaryStore,
  describeHasDictionaryFlag,
  dictionaryArgs,
  dictionaryFor,
  dictionaryListProblems,
  dictionaryUrl,
  emptyDocument,
  PINNED_DICTIONARIES,
  parseSourceOverrides,
  ServeEngine,
  supportsOp,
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

  it("gives a language named in the private part no other language's dictionary (#646)", () => {
    const [en] = PINNED_DICTIONARIES.dictionaries;
    if (!en) throw new Error("no pinned dictionary");
    const list = { ...PINNED_DICTIONARIES, dictionaries: [{ ...en, tag: "qaa-x-abc" }] };
    expect(dictionaryFor("qaa-x-def", list)).toBeUndefined();
    expect(dictionaryFor("qaa-Latn-x-abc", list)?.tag).toBe("qaa-x-abc");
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
    expect(readFileSync(`${pack.prefix}.dic`)).toEqual(Buffer.from(dic));
    expect(store.packFor("sw", list)?.prefix).toBe(pack.prefix);
    expect(JSON.parse(readFileSync(`${pack.prefix}.pgdict.json`, "utf8"))).toEqual({
      version: "1.2.3",
      licence: "MIT",
    });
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
    writeFileSync(`${pack.prefix}.dic`, "changed");
    store.refresh();
    expect(store.packFor("sw", list)).toBeUndefined();
  });

  it("hashes a pack once at startup load or install, never per lookup, and again only after refresh", async () => {
    const dir = tmp();
    let hashes = 0;
    const counting = (b: Uint8Array) => {
      hashes++;
      return sha(b);
    };
    const first = new DictionaryStore(dir, counting);
    await first.download(entry, async (u) => (u.endsWith(".aff") ? aff : dic), list);
    expect(hashes).toBe(2); // the download's check; the pack is then known verified
    for (let i = 0; i < 5000; i++) first.packFor("sw", list);
    expect(hashes).toBe(2);
    // A new session: the first lookup verifies (startup load), later ones do not.
    hashes = 0;
    const next = new DictionaryStore(dir, counting);
    for (let i = 0; i < 5000; i++) expect(next.packFor("sw", list)?.origin).toBe("pinned");
    expect(next.installed(list).map((p) => p.language)).toEqual(["sw"]);
    expect(hashes).toBe(2);
    next.refresh();
    next.packFor("sw", list);
    expect(hashes).toBe(4);
  });

  it("prefers the user's own pair", async () => {
    const store = new DictionaryStore(tmp());
    await store.download(entry, async (u) => (u.endsWith(".aff") ? aff : dic), list);
    store.addUser("sw", aff, dic);
    expect(store.packFor("sw", list)?.origin).toBe("user");
    expect(() => store.addUser("sw", new Uint8Array(), dic)).toThrow(/empty/);
    for (const bad of ["..", ".", "a/b", "en us", ""])
      expect(() => store.addUser(bad, aff, dic)).toThrow(/language tag/);
    expect(store.packFor("..", list)).toBeUndefined();
  });

  it("passes the pinned size as the cap on each fetch", async () => {
    const caps: number[] = [];
    await new DictionaryStore(tmp()).download(
      entry,
      async (u, max) => {
        caps.push(max);
        return u.endsWith(".aff") ? aff : dic;
      },
      list,
    );
    expect(caps).toEqual([aff.length, dic.length]);
  });
});

describe("handing packs to PanGloss", () => {
  const pack = { language: "en", prefix: "/d/sw/index", origin: "pinned" as const };
  // A stand-in serve: a `fatal` bad_request when it is given --dictionary (or always, with REFUSE_ALL), else `ready`.
  const script = join(mkdtempSync(join(tmpdir(), "vern-dict-script-")), "serve.mjs");
  afterAll(() => rmSync(join(script, ".."), { recursive: true, force: true }));
  writeFileSync(
    script,
    `const a = process.argv.slice(2);
const packs = a.flatMap((x, i) => (a[i - 1] === "--dictionary" ? [x.split("=")[0]] : []));
const refuse = packs.length > 0 && (process.env.REFUSE === "1" || (process.env.REFUSE_LANG && packs.includes(process.env.REFUSE_LANG)));
const refused = process.env.REFUSE_LANG || "en";
const nameless = process.env.REFUSE_NO_LANGUAGE === "1";
const caps = packs.length ? ["check", "dictionaries"] : ["check"];
console.log(JSON.stringify(refuse
  ? { type: "fatal", code: "bad_request", message: refused + ": a second source", ...(nameless ? {} : { language: refused }) }
  : { type: "ready", schema: "pangloss.serve", schemaVersion: 4, loadMs: 1, diagnostics: [], grammarId: "pg1:aa:bb:0.39.99+0123456789ab", capabilities: caps, args: a }));
if (refuse) process.exit(1);
process.stdin.resume();
`,
  );
  const make = (opts: { flag: boolean; refuse?: boolean }) => {
    process.env.REFUSE = opts.refuse ? "1" : "0";
    const log: string[] = [];
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: [script],
      readyTimeoutMs: 10_000,
      onLog: (l) => log.push(l),
      dictionaries: () => [pack],
      dictionaryFlag: opts.flag,
    });
    engines.push(e);
    return { e, log };
  };

  it("builds one repeatable --dictionary <language>=<prefix> per pack", () => {
    expect(dictionaryArgs([pack, { ...pack, language: "fr", prefix: "/d/fr/index" }])).toEqual([
      "--dictionary",
      "en=/d/sw/index",
      "--dictionary",
      "fr=/d/fr/index",
    ]);
  });

  it("recognizes the flag in pangloss --describe, and its absence", () => {
    const serve = (flags: string[]) => ({
      commands: [
        { name: "parse", flags: [] },
        { name: "serve", flags: flags.map((name) => ({ name })) },
      ],
    });
    expect(describeHasDictionaryFlag(serve(["--project", "--dictionary"]))).toBe(true);
    expect(describeHasDictionaryFlag(serve(["--project"]))).toBe(false);
    expect(describeHasDictionaryFlag({})).toBe(false);
  });

  it("passes no flag to a PanGloss whose --describe lacks it (the capability-absent path)", async () => {
    const { e } = make({ flag: false });
    expect(e.commandLine("/p")).not.toContain("--dictionary");
    expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
    expect(e.state.kind === "ready" && e.state.capabilities).toEqual(["check"]);
  });

  it("passes --dictionary at start when it has the flag, and the capability follows", async () => {
    const { e } = make({ flag: true });
    expect(e.commandLine("/p").slice(-2)).toEqual(["--dictionary", "en=/d/sw/index"]);
    expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
    expect(supportsOp(e, DICTIONARIES_CAPABILITY)).toBe(true);
  });

  it("drops only the refused pack, keeps the others, and remembers it for the project", async () => {
    process.env.REFUSE = "0";
    process.env.REFUSE_LANG = "en";
    try {
      const log: string[] = [];
      const told: Array<string | undefined> = [];
      const e = new ServeEngine({
        command: process.execPath,
        prefixArgs: [script],
        readyTimeoutMs: 10_000,
        onLog: (l) => log.push(l),
        dictionaries: () => [pack, { ...pack, language: "fr", prefix: "/d/fr/index" }],
        dictionaryFlag: true,
        onPackRefused: (language) => told.push(language),
      });
      engines.push(e);
      expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
      // The other pack still loaded, and the person was told which one went.
      expect(supportsOp(e, DICTIONARIES_CAPABILITY)).toBe(true);
      expect(told).toEqual(["en"]);
      // The next start does not hand it over again.
      expect(e.commandLine("/p")).toEqual(expect.arrayContaining(["fr=/d/fr/index"]));
      expect(e.commandLine("/p").join(" ")).not.toContain("en=");
      expect(e.commandLine("/other").join(" ")).toContain("en=");
    } finally {
      process.env.REFUSE_LANG = "";
    }
  });

  it("remembers a drop-all refusal per project: a respawn neither retries nor warns again", async () => {
    const told: Array<string | undefined> = [];
    process.env.REFUSE = "1";
    process.env.REFUSE_LANG = "";
    process.env.REFUSE_NO_LANGUAGE = "1";
    try {
      const e = new ServeEngine({
        command: process.execPath,
        prefixArgs: [script],
        readyTimeoutMs: 10_000,
        dictionaries: () => [pack],
        dictionaryFlag: true,
        onPackRefused: (language) => told.push(language),
      });
      engines.push(e);
      expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
      expect(told).toEqual([undefined]);
      expect(e.commandLine("/p").join(" ")).not.toContain("--dictionary");
      expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
      expect(told).toEqual([undefined]);
    } finally {
      process.env.REFUSE_NO_LANGUAGE = "";
    }
  });

  it("forgets a refusal when the pack files change, so a fixed pack is tried again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-pack-"));
    try {
      const prefix = join(dir, "index");
      for (const ext of ["aff", "dic", "pgdict.json"]) writeFileSync(`${prefix}.${ext}`, "a");
      process.env.REFUSE = "1";
      process.env.REFUSE_LANG = "";
      const told: Array<string | undefined> = [];
      const e = new ServeEngine({
        command: process.execPath,
        prefixArgs: [script],
        readyTimeoutMs: 10_000,
        dictionaries: () => [{ ...pack, prefix }],
        dictionaryFlag: true,
        onPackRefused: (language) => told.push(language),
      });
      engines.push(e);
      expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
      expect(e.commandLine("/p").join(" ")).not.toContain("en=");
      writeFileSync(`${prefix}.dic`, "a longer replacement");
      expect(e.commandLine("/p").join(" ")).toContain(`en=${prefix}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restarts after a refusal and only then sends the lexicon, in that order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-order-"));
    try {
      const log = join(dir, "events");
      const order = join(dir, "serve.mjs");
      writeFileSync(
        order,
        `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const a = process.argv.slice(2);
const dict = a.includes("--dictionary");
appendFileSync(${JSON.stringify(log)}, dict ? "spawn-with-pack\\n" : "spawn-without-pack\\n");
if (dict) {
  console.log(JSON.stringify({ type: "fatal", code: "bad_request", message: "en: a second source", language: "en" }));
  process.exit(1);
}
console.log(JSON.stringify({ type: "ready", schema: "pangloss.serve", schemaVersion: 4, loadMs: 1, diagnostics: [], grammarId: "pg1:aa:bb:0.39.99+0123456789ab", capabilities: ["check", "lexicon"] }));
createInterface({ input: process.stdin }).on("line", (l) => {
  const r = JSON.parse(l);
  appendFileSync(${JSON.stringify(log)}, r.op + "\\n");
  console.log(JSON.stringify({ id: r.id, type: "result", op: r.op, revision: "r", changed: true, exactMatch: true, compatibleMigration: false, inactiveEntries: [], supersededEntries: [], grammarFingerprint: "sha256_x", entryCount: 0, inactive: [] }));
});
`,
      );
      const e = new ServeEngine({
        command: process.execPath,
        prefixArgs: [order],
        readyTimeoutMs: 10_000,
        dictionaries: () => [pack],
        dictionaryFlag: true,
        lexicon: () => emptyDocument("G", "", null),
      });
      engines.push(e);
      expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        "spawn-with-pack",
        "spawn-without-pack",
        "lexicon",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tells the host when every pack is dropped", async () => {
    const told: Array<string | undefined> = [];
    process.env.REFUSE = "1";
    process.env.REFUSE_LANG = "";
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: [script],
      readyTimeoutMs: 10_000,
      dictionaries: () => [pack],
      dictionaryFlag: true,
      onPackRefused: (language) => told.push(language),
    });
    engines.push(e);
    expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
    expect(told).toEqual(["en"]);
  });

  it("restarts without packs after a refusal and says so quietly", async () => {
    const { e, log } = make({ flag: true, refuse: true });
    expect(await e.loadProject("/p")).toEqual({ ok: true, value: undefined });
    expect(supportsOp(e, DICTIONARIES_CAPABILITY)).toBe(false);
    expect(
      log.some((l) => l.startsWith("dictionary pack for en refused") && l.includes("en:")),
    ).toBe(true);
  });
});
