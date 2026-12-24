import { join } from "node:path";
import type { LexiconDocument, RootsResult } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { handleRootsOnDisk, projectsWithRootsFile, RootsCache } from "./roots-cache.ts";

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
});
