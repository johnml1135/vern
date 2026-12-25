import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FakeEngine, WordListsError, type WordListsPatchRequest } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedWords,
  languageOfListFile,
  listedWords,
  WordListStore,
  wordListsFilePath,
} from "./spell-ignore.ts";

const makeStore = (seen?: WordListsPatchRequest[]) => {
  const engine = new FakeEngine({ known: [], analyses: {} });
  const loaded = engine.loadProject("/p");
  return new WordListStore(async (req) => {
    await loaded;
    seen?.push(req);
    return engine.patchWordLists(req);
  });
};

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-ignore-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const head = (lang: string) => `format = "pangloss-word-lists/v2"\nlanguage = "${lang}"\n`;
const toml = (lang: string, accepted: string[], ignored: string[]) => {
  const list = (n: string, w: string[]) =>
    w.length === 0 ? `${n} = []\n` : `${n} = [\n${w.map((x) => `  "${x}",\n`).join("")}]\n`;
  return head(lang) + list("accepted", accepted) + list("ignored", ignored);
};
const put = (root: string, lang: string, text: string) => {
  const path = wordListsFilePath(root, lang);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};

describe("word list files", () => {
  it("puts a language's lists at .pangloss/word-lists.<lang>.toml, a project-less one at default", () => {
    expect(wordListsFilePath("/w", "sw")).toBe(join("/w", ".pangloss", "word-lists.sw.toml"));
    expect(wordListsFilePath("/w", undefined)).toBe(
      join("/w", ".pangloss", "word-lists.default.toml"),
    );
    expect(wordListsFilePath("/w", "../x")).toBe(
      join("/w", ".pangloss", "word-lists.~2e~~2e~~2f~x.toml"),
    );
  });

  it("gets the tag back from a file name, undefined for default and for another file", () => {
    expect(languageOfListFile(join("/w", ".pangloss", "word-lists.fil-Latn-PH.toml"))).toBe(
      "fil-Latn-PH",
    );
    expect(languageOfListFile(join("/w", ".pangloss", "word-lists.~2e~~2e~~2f~x.toml"))).toBe(
      "../x",
    );
    expect(languageOfListFile(join("/w", ".pangloss", "word-lists.default.toml"))).toBeUndefined();
    expect(languageOfListFile(join("/w", ".pangloss", "roots.sw.json"))).toBeUndefined();
    expect(languageOfListFile(join("/w", ".pangloss", "words.sw.txt"))).toBeUndefined();
  });
});

describe("WordListStore", () => {
  it("keeps both words of two adds, or an add and an import, started together (#696)", async () => {
    const root = tmp();
    put(root, "sw", toml("sw", ["seed"], []));
    const store = makeStore();
    await Promise.all([
      store.add(root, "sw", "accepted", "one"),
      store.add(root, "sw", "ignored", "two"),
      store.mergeAccepted(root, "sw", ["three"]),
    ]);
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", ["one", "seed", "three"], ["two"]),
    );
  });

  it("adds to the file as it is now, not as it was read before a pull changed it (#689)", async () => {
    const root = tmp();
    const store = makeStore();
    await store.load(root, "sw");
    put(root, "sw", toml("sw", ["pulled"], []));
    await store.add(root, "sw", "accepted", "mine");
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", ["mine", "pulled"], []),
    );
  });

  it("reads a missing file as empty lists and a hand-edited one with comments", async () => {
    const root = tmp();
    const store = makeStore();
    expect(await store.load(root, "sw")).toEqual({ language: "sw", accepted: [], ignored: [] });
    expect(await store.readRaw(root, "sw")).toBeUndefined();
    put(
      root,
      "sw",
      `\uFEFF${head("sw")}# mine\naccepted = ["b", "a"] # two\nignored = ["Yerusalemu"]\n`,
    );
    const fresh = makeStore();
    expect(await fresh.load(root, "sw")).toEqual({
      language: "sw",
      accepted: ["a", "b"],
      ignored: ["Yerusalemu"],
    });
    expect([...(await fresh.listed(root, "sw"))].sort()).toEqual(["Yerusalemu", "a", "b"]);
  });

  it("refuses a file PanGloss would refuse, naming why", async () => {
    const root = tmp();
    put(root, "sw", `${head("sw")}accepted = ["a"]\nignored = ["a"]\n`);
    await expect(makeStore().load(root, "sw")).rejects.toThrow(WordListsError);
    put(root, "ta", 'format = "pangloss-word-lists/v1"\nlanguage = "ta"\n');
    await expect(makeStore().load(root, "ta")).rejects.toThrow(/v1/);
  });

  it("delegates to patchWordLists (omitting document when missing, omitting language when present) and writes atomically", async () => {
    const root = tmp();
    const seen: WordListsPatchRequest[] = [];
    const store = makeStore(seen);
    const r = await store.add(root, "sw", "accepted", "kitabu");
    expect(r).toMatchObject({ path: wordListsFilePath(root, "sw"), added: 1 });
    expect(seen[0]).toEqual({
      language: "sw",
      edits: [{ op: "add", list: "accepted", words: ["kitabu"], onConflict: "move" }],
    });
    await store.addAll(root, "sw", "accepted", ["caf\u00e9", "cafe\u0301", "a", "kitabu"]);
    expect(seen[1]).toEqual({
      document: toml("sw", ["kitabu"], []),
      edits: [
        {
          op: "add",
          list: "accepted",
          words: ["caf\u00e9", "cafe\u0301", "a", "kitabu"],
          onConflict: "move",
        },
      ],
    });
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", ["a", "cafe\u0301", "kitabu"], []),
    );
    expect(readdirSync(dirname(wordListsFilePath(root, "sw")))).toEqual(["word-lists.sw.toml"]);
  });

  it("writes nothing when every word is already there, and says how many were new", async () => {
    const root = tmp();
    const seen: WordListsPatchRequest[] = [];
    const store = makeStore(seen);
    await store.addAll(root, "sw", "ignored", ["a", "b"]);
    const again = await store.addAll(root, "sw", "ignored", ["b", "b"]);
    expect(again).toEqual({ path: wordListsFilePath(root, "sw"), added: 0, text: undefined });
    expect(seen).toHaveLength(1);
    const more = await store.addAll(root, "sw", "ignored", ["b", "c"]);
    expect(more.added).toBe(1);
  });

  it("keeps the two lists apart: accepting an ignored word moves it, and the reverse", async () => {
    const root = tmp();
    const store = makeStore();
    await store.add(root, "sw", "ignored", "Yerusalemu");
    await store.add(root, "sw", "accepted", "Yerusalemu");
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", ["Yerusalemu"], []),
    );
    await store.add(root, "sw", "ignored", "Yerusalemu");
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", [], ["Yerusalemu"]),
    );
  });

  it("preserves comments, BOM, CRLF, and the document's language on add via patchWordLists", async () => {
    const root = tmp();
    put(
      root,
      "sw",
      `\uFEFF# header\r\nformat = "pangloss-word-lists/v2"\r\nlanguage = "SW"\r\naccepted = [\r\n  # keep me\r\n  "b",\r\n] # trailing\r\nignored = []\r\n`,
    );
    await makeStore().add(root, "sw", "accepted", "a");
    const after = readFileSync(wordListsFilePath(root, "sw"), "utf8");
    expect(after).toBe(
      `\uFEFF# header\r\nformat = "pangloss-word-lists/v2"\r\nlanguage = "SW"\r\naccepted = [\r\n  # keep me\r\n  "a",\r\n  "b",\r\n] # trailing\r\nignored = []\r\n`,
    );
  });

  it("leaves the file as it was when PanGloss refuses it, and propagates non-bad_request errors", async () => {
    const root = tmp();
    const bad = `${head("sw")}accepted = [\n`;
    put(root, "sw", bad);
    await expect(makeStore().add(root, "sw", "accepted", "a")).rejects.toThrow(WordListsError);
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(bad);

    const unavailable = new WordListStore(async () => ({
      ok: false,
      error: { code: "unavailable", message: "No PanGloss engine is available." },
    }));
    await expect(unavailable.add(root, "ta", "accepted", "a")).rejects.toThrow(
      "No PanGloss engine is available.",
    );
    expect(existsSync(wordListsFilePath(root, "ta"))).toBe(false);
  });

  it("refuses a word with white space and leaves the file alone", async () => {
    const root = tmp();
    await expect(makeStore().add(root, "sw", "accepted", "a b")).rejects.toThrow(
      /not a single word/,
    );
    expect(existsSync(wordListsFilePath(root, "sw"))).toBe(false);
  });

  it("keeps a read file until invalidated, then reads the new text", async () => {
    const root = tmp();
    put(root, "sw", toml("sw", ["a"], []));
    const store = makeStore();
    expect((await store.load(root, "sw")).accepted).toEqual(["a"]);
    put(root, "sw", toml("sw", ["a", "b"], []));
    expect((await store.load(root, "sw")).accepted).toEqual(["a"]);
    store.invalidate(wordListsFilePath(root, "sw"));
    expect((await store.load(root, "sw")).accepted).toEqual(["a", "b"]);
    put(root, "sw", toml("sw", ["c"], []));
    store.invalidate();
    expect((await store.load(root, "sw")).accepted).toEqual(["c"]);
  });

  it("treats a file deleted on disk as empty lists after invalidation", async () => {
    const root = tmp();
    const path = put(root, "sw", toml("sw", ["a"], []));
    const store = makeStore();
    await store.load(root, "sw");
    rmSync(path);
    store.invalidate(path);
    expect(await store.load(root, "sw")).toEqual({ language: "sw", accepted: [], ignored: [] });
  });

  it("merges FieldWorks words into accepted; a word already ignored stays ignored", async () => {
    const root = tmp();
    put(root, "sw", toml("sw", ["kitabu"], ["Yerusalemu"]));
    const r = await makeStore().mergeAccepted(root, "sw", [
      "kitabu",
      "mtu",
      "Yerusalemu",
      "nyumba",
    ]);
    expect(r).toMatchObject({ added: 2, kept: 1 });
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(
      toml("sw", ["kitabu", "mtu", "nyumba"], ["Yerusalemu"]),
    );
    const again = await makeStore().mergeAccepted(root, "sw", ["mtu", "Yerusalemu"]);
    expect(again).toMatchObject({ added: 0, kept: 1, text: undefined });
  });

  it("fails cleanly on missing patchedDocument and returns empty words when merge adds nothing", async () => {
    const root = tmp();
    const initial = toml("sw", ["kitabu"], []);
    put(root, "sw", initial);

    const missingDoc = new WordListStore(async () => ({
      ok: true,
      value: {
        language: "sw",
        sourceSha256: "0".repeat(64),
        accepted: 2,
        ignored: 0,
        changed: false,
        documentChanged: true,
      },
    }));
    await expect(missingDoc.add(root, "sw", "accepted", "mtu")).rejects.toThrow(
      "no patchedDocument",
    );
    expect(readFileSync(wordListsFilePath(root, "sw"), "utf8")).toBe(initial);

    const unchanged = new WordListStore(async () => ({
      ok: true,
      value: {
        language: "sw",
        sourceSha256: "0".repeat(64),
        accepted: 1,
        ignored: 0,
        changed: false,
        documentChanged: false,
        patchedDocument: initial,
      },
    }));
    expect(await unchanged.mergeAccepted(root, "sw", ["mtu"])).toMatchObject({
      added: 0,
      kept: 0,
      words: [],
      text: undefined,
    });
  });

  it("names the words whose place changed between two readings: added, dropped, moved; nothing for an unreadable one", () => {
    const l = (accepted: string[], ignored: string[]) => ({ language: "sw", accepted, ignored });
    expect(
      changedWords(
        l(["a", "b", "cafe\u0301"], ["c"]),
        l(["a", "c", "d"], ["b", "cafe\u0301"]),
      ).sort(),
    ).toEqual(["b", "c", "caf\u00e9", "d"]);
    expect(changedWords(l(["a"], []), l(["a"], []))).toEqual([]);
    expect(changedWords(l(["a"], ["b"]), l([], []))).toEqual(["a", "b"]);
    expect(changedWords(undefined, l(["a"], []))).toEqual([]);
    expect(changedWords(l(["a"], []), undefined)).toEqual([]);
  });

  it("lists the words of both lists as NFC, for a lookup with no grammar", () => {
    expect(
      [...listedWords({ language: "x", accepted: ["cafe\u0301"], ignored: ["b"] })].sort(),
    ).toEqual(["b", "caf\u00e9"]);
  });
});
