import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addRoot,
  emptyDocument,
  type LexiconDocument,
  lexiconContent,
  type PanGlossEngine,
  posSignature,
  type RootsResult,
  readRoots,
  rootsPath,
  serializeLexiconDocument,
} from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";

const wh = vi.hoisted(() => ({ on: {} as Record<string, (uri: { fsPath: string }) => void> }));
vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: {
    createFileSystemWatcher: (glob: string) => {
      const kind = glob.endsWith("/.pangloss") ? "folder" : "file";
      const on = (event: string) => (fn: (uri: { fsPath: string }) => void) => {
        wh.on[`${kind} ${event}`] = fn;
        return { dispose() {} };
      };
      return {
        dispose() {},
        onDidChange: on("change"),
        onDidCreate: on("create"),
        onDidDelete: on("delete"),
      };
    },
  },
}));

import { watchPangloss } from "./pangloss-folder.ts";
import {
  handleRootsOnDisk,
  projectsWithRootsFile,
  RootsCache,
  rootsFileDiffers,
} from "./roots-cache.ts";
import { sendRoots } from "./roots-send.ts";

const doc = (gloss: string): LexiconDocument =>
  ({
    version: 1,
    grammar: "g",
    glossLanguage: "en",
    grammarFingerprint: null,
    signatures: [],
    entries: [{ id: "pgl_1", stem: "zog", gloss, signatures: [] }],
  }) as unknown as LexiconDocument;

const ws = "/ws";
const taFile = join(ws, ".pangloss", "roots.ta.json");
const swFile = join(ws, ".pangloss", "roots.sw.json");

describe("RootsCache", () => {
  it("reads disk once across repeated lookups for the same project", () => {
    const read = vi.fn(
      (): RootsResult<LexiconDocument | undefined> => ({
        ok: true,
        value: doc("tree"),
      }),
    );
    const cache = new RootsCache({
      folder: () => ws,
      langOf: () => "ta",
      read,
    });
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("tree");
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("tree");
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("tree");
    expect(read).toHaveBeenCalledTimes(1);
    expect(cache.get("/p/ta")?.path).toBe(taFile);
  });

  it("refreshes only projects using the invalidated file", () => {
    const files = new Map<string, RootsResult<LexiconDocument | undefined>>([
      ["ta", { ok: true, value: doc("old-ta") }],
      ["sw", { ok: true, value: doc("old-sw") }],
    ]);
    const langs: Record<string, string> = { "/p/ta": "ta", "/p/sw": "sw" };
    const read = vi.fn(
      (_dir: string, lang: string): RootsResult<LexiconDocument | undefined> =>
        files.get(lang) ?? { ok: true, value: undefined },
    );
    const cache = new RootsCache({
      folder: () => ws,
      langOf: (p) => langs[p],
      read,
    });
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("old-ta");
    expect(cache.get("/p/sw")?.doc?.entries[0]?.gloss).toBe("old-sw");
    expect(read).toHaveBeenCalledTimes(2);

    files.set("ta", { ok: true, value: doc("new-ta") });
    files.set("sw", { ok: true, value: doc("new-sw") });
    cache.invalidateFile(taFile);

    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("new-ta");
    expect(cache.get("/p/sw")?.doc?.entries[0]?.gloss).toBe("old-sw");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("refreshes all projects after invalidate(), and only one after forget()", () => {
    const files = new Map<string, RootsResult<LexiconDocument | undefined>>([
      ["ta", { ok: true, value: doc("v1-ta") }],
      ["sw", { ok: true, value: doc("v1-sw") }],
    ]);
    const langs: Record<string, string> = { "/p/ta": "ta", "/p/sw": "sw" };
    const read = vi.fn(
      (_dir: string, lang: string): RootsResult<LexiconDocument | undefined> =>
        files.get(lang) ?? { ok: true, value: undefined },
    );
    const cache = new RootsCache({
      folder: () => ws,
      langOf: (p) => langs[p],
      read,
    });
    cache.get("/p/ta");
    cache.get("/p/sw");
    expect(read).toHaveBeenCalledTimes(2);

    files.set("ta", { ok: true, value: doc("v2-ta") });
    files.set("sw", { ok: true, value: doc("v2-sw") });
    cache.forget("/p/ta");
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("v2-ta");
    expect(cache.get("/p/sw")?.doc?.entries[0]?.gloss).toBe("v1-sw");
    expect(read).toHaveBeenCalledTimes(3);

    cache.invalidate();
    expect(cache.get("/p/sw")?.doc?.entries[0]?.gloss).toBe("v2-sw");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("re-reads when workspace folder or project default language changes", () => {
    let folder = "/ws1";
    let lang = "ta";
    const read = vi.fn(
      (dir: string, l: string): RootsResult<LexiconDocument | undefined> => ({
        ok: true,
        value: doc(`${dir}:${l}`),
      }),
    );
    const cache = new RootsCache({
      folder: () => folder,
      langOf: () => lang,
      read,
    });
    expect(cache.get("/p")?.doc?.entries[0]?.gloss).toBe("/ws1:ta");
    expect(cache.get("/p")?.doc?.entries[0]?.gloss).toBe("/ws1:ta");
    expect(read).toHaveBeenCalledTimes(1);

    folder = "/ws2";
    expect(cache.get("/p")?.doc?.entries[0]?.gloss).toBe("/ws2:ta");
    expect(read).toHaveBeenCalledTimes(2);

    lang = "sw";
    expect(cache.get("/p")?.doc?.entries[0]?.gloss).toBe("/ws2:sw");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("returns { doc: undefined, path } when a file becomes unreadable, and recovers once fixed", () => {
    let current: RootsResult<LexiconDocument | undefined> = { ok: true, value: doc("good") };
    const read = vi.fn(() => current);
    const cache = new RootsCache({
      folder: () => ws,
      langOf: () => "ta",
      read,
    });
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("good");

    current = { ok: false, error: { code: "invalid_json", message: "bad json" } };
    cache.invalidateFile(taFile);
    expect(cache.get("/p/ta")).toEqual({ doc: undefined, path: taFile });
    // Cached unreadable result is not re-read until invalidated again.
    expect(cache.get("/p/ta")).toEqual({ doc: undefined, path: taFile });
    expect(read).toHaveBeenCalledTimes(2);

    current = { ok: true, value: doc("fixed") };
    cache.invalidateFile(taFile);
    expect(cache.get("/p/ta")?.doc?.entries[0]?.gloss).toBe("fixed");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("returns undefined for a missing file without confusing it with unreadable", () => {
    const read = vi.fn(
      (): RootsResult<LexiconDocument | undefined> => ({
        ok: true,
        value: undefined,
      }),
    );
    const cache = new RootsCache({
      folder: () => ws,
      langOf: () => "ta",
      read,
    });
    expect(cache.get("/p/ta")).toBeUndefined();
    expect(cache.get("/p/ta")).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("projectsWithRootsFile", () => {
  it("matches only projects whose default vernacular roots file is the changed path", () => {
    const langs: Record<string, string> = { "/p/ta1": "ta", "/p/ta2": "ta", "/p/sw": "sw" };
    expect(
      projectsWithRootsFile(
        [{ project: "/p/ta1" }, { project: "/p/sw" }, { project: "/p/ta2" }],
        ws,
        (p) => langs[p],
        taFile,
      ),
    ).toEqual(["/p/ta1", "/p/ta2"]);
    expect(projectsWithRootsFile([{ project: "/p/ta1" }], ws, (p) => langs[p], swFile)).toEqual([]);
  });
});

describe("handleRootsOnDisk", () => {
  function setup(opts: {
    up?: string[];
    readResult?: RootsResult<LexiconDocument | undefined>;
    taken?: boolean;
    filePath?: string;
  }) {
    const calls: string[] = [];
    const rootsChanged = vi.fn();
    const recheckWords = vi.fn();
    const sendRoots = vi.fn(async () => {
      calls.push("sendRoots");
      return opts.taken ?? false;
    });
    const rootsTaken = vi.fn(async () => {
      calls.push("rootsTaken");
    });
    const invalidateFile = vi.fn(() => calls.push("invalidateFile"));
    const tellUnreadable = vi.fn(() => calls.push("tellUnreadable"));
    const langs: Record<string, string> = { "/p/ta": "ta", "/p/sw": "sw" };
    const run = () =>
      handleRootsOnDisk({
        folder: () => ws,
        filePath: opts.filePath ?? taFile,
        tellUnreadable,
        rootsCache: { invalidateFile },
        catalog: () => [{ project: "/p/ta" }, { project: "/p/sw" }],
        startedEngines: () => (opts.up ?? []).map((project) => ({ project })),
        langOf: (p) => langs[p],
        read: () => opts.readResult ?? { ok: true, value: doc("fresh") },
        analysis: { rootsChanged },
        recheckWords,
        sendRoots,
        rootsTaken,
        log: () => {},
      });
    return {
      run,
      calls,
      rootsChanged,
      recheckWords,
      sendRoots,
      rootsTaken,
      invalidateFile,
      tellUnreadable,
    };
  }

  it("refreshes the Analysis panel and Words when no serve is running", async () => {
    const t = setup({ up: [], readResult: { ok: true, value: doc("fresh") } });
    await t.run();
    expect(t.invalidateFile).toHaveBeenCalledWith(taFile);
    expect(t.tellUnreadable).toHaveBeenCalledWith(taFile);
    expect(t.rootsChanged).toHaveBeenCalledWith(["/p/ta"], { reanalyze: true });
    expect(t.recheckWords).toHaveBeenCalledTimes(1);
    expect(t.sendRoots).not.toHaveBeenCalled();
  });

  it("redraws without re-analyzing when no serve is running and the file is unreadable", async () => {
    const t = setup({
      up: [],
      readResult: { ok: false, error: { code: "invalid_json", message: "boom" } },
    });
    await t.run();
    expect(t.invalidateFile).toHaveBeenCalledWith(taFile);
    expect(t.rootsChanged).toHaveBeenCalledWith(["/p/ta"], { reanalyze: false });
    expect(t.recheckWords).toHaveBeenCalledTimes(1);
    expect(t.sendRoots).not.toHaveBeenCalled();
  });

  it("notifies a down project even when another project has a running serve", async () => {
    const t = setup({ up: ["/p/sw"], taken: false });
    await t.run();
    expect(t.rootsChanged).toHaveBeenCalledWith(["/p/ta"], { reanalyze: true });
    expect(t.sendRoots).toHaveBeenCalledWith([{ project: "/p/sw" }]);
    expect(t.rootsTaken).not.toHaveBeenCalled();
    expect(t.recheckWords).toHaveBeenCalledTimes(1);
  });

  it("does not recheck words when a down project's file is unreadable while another serve is up (#697)", async () => {
    const t = setup({
      up: ["/p/sw"],
      taken: false,
      readResult: { ok: false, error: { code: "invalid_json", message: "boom" } },
    });
    await t.run();
    expect(t.rootsChanged).toHaveBeenCalledWith(["/p/ta"], { reanalyze: false });
    expect(t.sendRoots).toHaveBeenCalledWith([{ project: "/p/sw" }]);
    expect(t.rootsTaken).not.toHaveBeenCalled();
    expect(t.recheckWords).not.toHaveBeenCalled();
  });

  it("rechecks words only via rootsTaken when a running serve took a file shared with a down project (#697)", async () => {
    const t = setup({ up: ["/p/ta"], taken: true });
    await t.run();
    expect(t.rootsTaken).toHaveBeenCalledTimes(1);
    expect(t.recheckWords).not.toHaveBeenCalled();
  });

  it("redraws cards when a running serve took nothing (e.g. typo fixed back to held content)", async () => {
    const t = setup({ up: ["/p/ta"], taken: false });
    await t.run();
    expect(t.sendRoots).toHaveBeenCalledWith([{ project: "/p/ta" }]);
    expect(t.rootsTaken).not.toHaveBeenCalled();
    expect(t.rootsChanged).toHaveBeenCalledWith(["/p/ta"], { reanalyze: false });
  });

  it("calls rootsTaken when a running serve took new roots", async () => {
    const t = setup({ up: ["/p/ta"], taken: true });
    await t.run();
    expect(t.sendRoots).toHaveBeenCalledWith([{ project: "/p/ta" }]);
    expect(t.rootsTaken).toHaveBeenCalledTimes(1);
    expect(t.rootsChanged).not.toHaveBeenCalled();
  });

  it("shares one roots file across two projects with the same default language (#697)", async () => {
    const fileDoc = {
      ...emptyDocument("g1", "fp", null),
      entries: [{ id: "e1", stem: "zog", gloss: "tree", signatures: [] }],
    } as unknown as LexiconDocument;
    const sent = new Map<string, LexiconDocument[]>();
    const notices = new Map<string, string | undefined>();
    const makeEngine = (project: string, grammarName: string) => {
      let content = lexiconContent(emptyDocument(grammarName, "", null));
      return {
        project,
        engine: {
          sentLexicon: () => ({ content }),
          lexicon: async (d: LexiconDocument) => {
            sent.set(project, [...(sent.get(project) ?? []), d]);
            if (d.grammarName !== grammarName) {
              return {
                ok: false as const,
                error: { code: "grammar_name_mismatch", message: "other grammar" },
              };
            }
            content = lexiconContent(d);
            return { ok: true as const, value: { inactiveEntries: [], inactive: [] } };
          },
        } as unknown as PanGlossEngine,
      };
    };
    const e1 = makeEngine("/p/ta1", "g1");
    const e2 = makeEngine("/p/ta2", "g2");
    const langs: Record<string, string> = { "/p/ta1": "ta", "/p/ta2": "ta" };
    const names: Record<string, string> = { "/p/ta1": "g1", "/p/ta2": "g2" };
    let current: LexiconDocument | undefined = fileDoc;
    const rootsTaken = vi.fn(async () => {});
    const run = () =>
      handleRootsOnDisk({
        folder: () => ws,
        filePath: taFile,
        tellUnreadable: () => {},
        rootsCache: { invalidateFile: () => {} },
        catalog: () => [{ project: "/p/ta1" }, { project: "/p/ta2" }],
        startedEngines: () => [e1, e2],
        langOf: (p) => langs[p],
        read: () => ({ ok: true, value: current }),
        analysis: { rootsChanged: () => {} },
        recheckWords: () => {},
        sendRoots: (up) =>
          sendRoots(
            up,
            (cached) => current ?? emptyDocument(names[cached] ?? cached, "", null),
            (p, n) => notices.set(p, n),
          ),
        rootsTaken,
        log: () => {},
      });

    // Present: both get the file as written; g1 accepts, g2 refuses and records the notice immediately.
    await run();
    expect(sent.get("/p/ta1")).toEqual([fileDoc]);
    expect(sent.get("/p/ta2")).toEqual([fileDoc]);
    expect(notices.get("/p/ta1")).toBeUndefined();
    expect(notices.get("/p/ta2")).toContain("other grammar");
    expect(rootsTaken).toHaveBeenCalledTimes(1);

    // Deleted: g1 receives an empty document under its own name; g2 already held nothing so its notice clears.
    current = undefined;
    await run();
    expect(sent.get("/p/ta1")?.at(-1)?.grammarName).toBe("g1");
    expect(sent.get("/p/ta1")?.at(-1)?.entries).toEqual([]);
    expect(sent.get("/p/ta2")).toHaveLength(1);
    expect(notices.get("/p/ta2")).toBeUndefined();

    // When a second project previously held its own roots and the file is deleted, it clears under its own name.
    const e2WithOwn = makeEngine("/p/ta2", "g2");
    await e2WithOwn.engine.lexicon({
      ...emptyDocument("g2", "fp", null),
      entries: [{ id: "e2", stem: "bim", gloss: "rock", signatures: [] }],
    } as unknown as LexiconDocument);
    sent.delete("/p/ta2");
    await handleRootsOnDisk({
      folder: () => ws,
      filePath: taFile,
      tellUnreadable: () => {},
      rootsCache: { invalidateFile: () => {} },
      catalog: () => [{ project: "/p/ta1" }, { project: "/p/ta2" }],
      startedEngines: () => [e1, e2WithOwn],
      langOf: (p) => langs[p],
      read: () => ({ ok: true, value: undefined }),
      analysis: { rootsChanged: () => {} },
      recheckWords: () => {},
      sendRoots: (up) =>
        sendRoots(
          up,
          (cached) => emptyDocument(names[cached] ?? cached, "", null),
          (p, n) => notices.set(p, n),
        ),
      rootsTaken,
      log: () => {},
    });
    expect(sent.get("/p/ta2")?.at(-1)?.grammarName).toBe("g2");
    expect(sent.get("/p/ta2")?.at(-1)?.entries).toEqual([]);
  });
});

describe("watchPangloss -> handleRootsOnDisk wiring (#697)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    for (const k of Object.keys(wh.on)) delete wh.on[k];
  });

  function setupReal(opts: { up: boolean }) {
    const root = mkdtempSync(join(tmpdir(), "vern-roots-watch-"));
    dirs.push(root);
    const dir = join(root, ".pangloss");
    mkdirSync(dir);
    const file = join(dir, "roots.ta.json");
    const sig = posSignature({ id: "pos-n", label: "n" }, 1);
    const makeDoc = (stem: string): LexiconDocument => {
      const added = addRoot(
        emptyDocument("g1", "fp", "en"),
        { stem, gloss: stem, signatures: [sig] },
        { now: "2026-12-24 00:00:00.000" },
      );
      if (!added.ok) throw new Error(added.error.message);
      return added.value.document;
    };
    const writeDoc = (d: LexiconDocument | undefined) => {
      if (d) writeFileSync(file, serializeLexiconDocument(d));
      else rmSync(file, { force: true });
    };
    let held = lexiconContent(emptyDocument("g1", "", null));
    const sent: LexiconDocument[] = [];
    const engine = {
      project: "/p/ta",
      engine: {
        sentLexicon: () => ({ content: held }),
        lexicon: async (d: LexiconDocument) => {
          sent.push(d);
          held = lexiconContent(d);
          return { ok: true as const, value: { inactiveEntries: [], inactive: [] } };
        },
      } as unknown as PanGlossEngine,
    };
    let wordsRechecks = 0;
    const recheckWords = () => {
      wordsRechecks++;
    };
    const pending: Promise<void>[] = [];
    const catalog = [{ project: "/p/ta" }];
    const started = () => (opts.up ? [engine] : []);
    const langOf = () => "ta";
    watchPangloss(
      () => root,
      "roots.*.json",
      (uri) => {
        pending.push(
          handleRootsOnDisk({
            folder: () => root,
            filePath: uri.fsPath,
            tellUnreadable: () => {},
            rootsCache: { invalidateFile: () => {} },
            catalog: () => catalog,
            startedEngines: started,
            langOf,
            analysis: { rootsChanged: () => {} },
            recheckWords,
            sendRoots: (up) =>
              sendRoots(
                up,
                () => {
                  const r = readRoots(root, "ta");
                  if (!r.ok) return undefined;
                  return r.value ?? emptyDocument("g1", "", null);
                },
                () => {},
              ),
            rootsTaken: async () => {
              recheckWords();
            },
            log: () => {},
          }),
        );
      },
      {
        extraPaths: () => {
          const p = rootsPath(root, "ta");
          return opts.up && p.ok ? [p.value] : [];
        },
        differs: (filePath) =>
          rootsFileDiffers({
            folder: root,
            filePath,
            catalog,
            startedEngines: started(),
            langOf,
          }),
      },
    );
    const flush = async () => {
      await Promise.all(pending.splice(0));
    };
    return {
      root,
      dir,
      file,
      makeDoc,
      writeDoc,
      hold: (d: LexiconDocument) => {
        held = lexiconContent(d);
      },
      sent,
      rechecks: () => wordsRechecks,
      flush,
    };
  }

  it("rechecks words once per roots file event when a serve is running", async () => {
    const t = setupReal({ up: true });
    t.writeDoc(t.makeDoc("alpha"));
    wh.on["file change"]?.({ fsPath: t.file });
    await t.flush();
    expect(t.sent).toHaveLength(1);
    expect(t.rechecks()).toBe(1);
  });

  it("rechecks words once per roots file event when no serve is running", async () => {
    const t = setupReal({ up: false });
    t.writeDoc(t.makeDoc("alpha"));
    wh.on["file change"]?.({ fsPath: t.file });
    await t.flush();
    expect(t.sent).toHaveLength(0);
    expect(t.rechecks()).toBe(1);
  });

  it("sends the old roots on a folder swap back after a missed event and a grammar load", async () => {
    const t = setupReal({ up: true });
    const a = t.makeDoc("alpha");
    const b = t.makeDoc("beta");
    t.writeDoc(a);
    wh.on["file change"]?.({ fsPath: t.file });
    await t.flush();
    expect(t.sent).toHaveLength(1);
    // File event for `b` missed, then a grammar loaded `b`.
    t.hold(b);
    // Folder swapped back to `a`: matches known text, differs from what PanGloss holds.
    t.writeDoc(a);
    wh.on["folder change"]?.({ fsPath: t.dir });
    await t.flush();
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.entries.map((e) => e.stem)).toEqual(["alpha"]);
    expect(t.rechecks()).toBe(2);
  });

  it("takes back roots when the .pangloss folder is deleted after the file arrived without an event", async () => {
    const t = setupReal({ up: true });
    t.hold(t.makeDoc("alpha"));
    rmSync(t.dir, { recursive: true });
    wh.on["folder delete"]?.({ fsPath: t.dir });
    await t.flush();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.entries).toEqual([]);
    expect(t.rechecks()).toBe(1);
  });
});
