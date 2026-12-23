import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  acceptRoots,
  FakeEngine,
  type WordformOccurrences,
  workspaceWordforms,
} from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// vern#565: the files Vern writes under `.pangloss/` are not the user's text. The real scan (walk, extractors, words) runs
// over a real folder; only `vscode` is a stand-in.
const h = vi.hoisted(() => ({
  commands: new Map<string, (arg?: unknown) => Promise<unknown>>(),
  root: "",
  docs: [] as unknown[],
  edited: [] as string[],
}));

vi.mock("vscode", () => {
  const loose = (): unknown =>
    new Proxy(() => {}, {
      get: (_t, k) => (k === "then" ? undefined : loose()),
      apply: () => loose(),
      construct: () => loose() as object,
    });
  class Uri {
    readonly scheme = "file";
    readonly path: string;
    readonly fsPath: string;
    constructor(fsPath: string) {
      this.fsPath = fsPath;
      this.path = fsPath;
    }
    toString() {
      return `file://${this.fsPath}`;
    }
    static file(p: string) {
      return new Uri(p);
    }
    static joinPath(base: { fsPath: string }, ...parts: string[]) {
      return new Uri(join(base.fsPath, ...parts));
    }
  }
  const uri = Uri.file;
  class Range {
    start: { line: number; character: number };
    end: { line: number; character: number };
    constructor(line: number, column: number, endLine: number, endColumn: number) {
      this.start = { line, character: column };
      this.end = { line: endLine, character: endColumn };
    }
  }
  class WorkspaceEdit {
    replace(u: { fsPath: string }) {
      h.edited.push(u.fsPath);
    }
  }
  return {
    Range,
    WorkspaceEdit,
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    Uri,
    languages: { createDiagnosticCollection: () => loose() },
    window: loose(),
    commands: {
      registerCommand: (name: string, run: (arg?: unknown) => Promise<unknown>) => {
        h.commands.set(name, run);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
    env: loose(),
    workspace: {
      get workspaceFolders() {
        return [{ uri: uri(h.root), name: "ws", index: 0 }];
      },
      get textDocuments() {
        return h.docs;
      },
      getWorkspaceFolder: (u: { fsPath: string }) =>
        u.fsPath.startsWith(`${h.root}/`) || u.fsPath === h.root ? { uri: uri(h.root) } : undefined,
      asRelativePath: (u: { fsPath: string }, withFolder?: boolean) =>
        `${withFolder ? "ws/" : ""}${u.fsPath.slice(h.root.length + 1)}`,
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      onDidChangeTextDocument: () => ({ dispose() {} }),
      onDidCloseTextDocument: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      openTextDocument: async (u: { fsPath: string }) => {
        const lines = readFileSync(u.fsPath, "utf8").split("\n");
        return {
          isDirty: false,
          lineCount: lines.length,
          lineAt: (i: number) => ({ text: lines[i] ?? "" }),
          getText: (r: Range) =>
            (lines[r.start.line] ?? "").slice(r.start.character, r.end.character),
        };
      },
      applyEdit: async () => true,
      fs: {
        readDirectory: async (u: { fsPath: string }) =>
          (await readdir(u.fsPath, { withFileTypes: true })).map(
            (e) => [e.name, e.isDirectory() ? 2 : 1] as const,
          ),
        readFile: async (u: { fsPath: string }) => new Uint8Array(await readFile(u.fsPath)),
        stat: async (u: { fsPath: string }) => {
          const s = await stat(u.fsPath);
          return { size: s.size, type: s.isDirectory() ? 2 : 1 };
        },
      },
    },
  };
});

import * as vscode from "vscode";
import { register } from "./features/search.ts";
import { applyScriptFix } from "./features/words-fix-apply.ts";
import { planFix } from "./words-fix.ts";

// A Cyrillic "a" in a Latin word: the wrong-script word the fix is for.
const WORD = "t\u0430y";

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(h.root, path)), { recursive: true });
  writeFileSync(join(h.root, path), text);
};

const doc = (path: string) => ({
  uri: {
    scheme: "file",
    fsPath: join(h.root, path),
    toString: () => `file://${join(h.root, path)}`,
  },
  fileName: join(h.root, path),
  languageId: "plaintext",
  isClosed: false,
  isDirty: true,
  getText: () => readFileSync(join(h.root, path), "utf8"),
});

const addRootsFile = () => {
  const r = acceptRoots(
    { workspaceDir: h.root, lang: "swh", grammarName: "g", glossLanguage: "en" },
    [
      {
        stem: WORD,
        gloss: "vern wrote this",
        class: {
          id: `sig_${createHash("sha256").update("c").digest("hex")}`,
          pos: null,
          features: [],
          mpr: [],
          canonicalEncoding: "c",
          entryCount: 0,
        },
      },
    ],
  );
  expect(r.ok ? "" : r.error.message).toBe("");
};

const feature = () =>
  register(
    { subscriptions: [], extensionPath: h.root } as never,
    {
      session: {},
      onProjectChanged: () => ({ dispose() {} }),
      onGrammarsChanged: () => ({ dispose() {} }),
      restored: Promise.resolve(),
    } as never,
  );

async function scan(search: ReturnType<typeof feature>) {
  const ws = await search.workspace(new AbortController().signal);
  if (!ws) throw new Error("no scan");
  const engine = new FakeEngine({ analyses: {}, known: [] });
  await engine.loadProject("/p");
  const r = await workspaceWordforms(ws.files, {
    routing: {
      catalog: [{ project: "p", vernacular: ["swh"] }],
      defaultProject: "p",
      sources: () => ({ default: "swh" }),
      segmenterOf: async () => ({ ok: true, value: engine }),
    },
  });
  if (!r.ok) throw new Error(r.error.message);
  const words = new Map<string, WordformOccurrences>(
    r.value.groups.flatMap((g) => [...g.wordforms]),
  );
  return { ws, words, files: ws.files.map((f) => f.path).sort() };
}

const counts = (words: Map<string, WordformOccurrences>) =>
  [...words].map(([w, f]) => [w, f.count]).sort();

describe("vern's own files are not the user's text (vern#565)", () => {
  beforeEach(() => {
    h.root = mkdtempSync(join(tmpdir(), "vern-565-"));
    h.docs = [];
    h.edited = [];
    write("texts/a.txt", `kati ${WORD}\n`);
  });
  afterEach(() => rmSync(h.root, { recursive: true, force: true }));

  it("a roots file leaves the scanned files and word counts unchanged", async () => {
    const search = feature();
    const before = await scan(search);
    addRootsFile();
    write(".pangloss/notes.txt", "extra words\n");
    write(".vscode/settings.json", '{ "cSpell.ignoreRegExpList": ["extra"] }\n');
    const after = await scan(search);
    expect(after.files).toEqual(before.files);
    expect(counts(after.words)).toEqual(counts(before.words));
  });

  it("the wrong-script fix finds no place in the roots file and does not edit it", async () => {
    addRootsFile();
    const { ws, words } = await scan(feature());
    const found = words.get(WORD);
    if (!found) throw new Error("the planted word was not found");
    const plan = planFix(WORD, "tay", found);
    await applyScriptFix(
      plan,
      (p) => ws.uris.get(p),
      async (items) => items,
    );
    expect(h.edited).toEqual([join(h.root, "texts/a.txt")]);
    expect(plan.sites.filter((s) => s.path.includes(".pangloss"))).toEqual([]);
  });

  it("an open document there is not read, nor is it a file of the scan", async () => {
    write(".pangloss/notes.txt", "extra words\n");
    h.docs = [doc(".pangloss/notes.txt")];
    const search = feature();
    expect((await scan(search)).files).toEqual(["ws/texts/a.txt"]);
    expect(search.isScanned(doc(".pangloss/notes.txt").uri as never)).toBe(false);
  });

  it("reads nothing when the folder searched is inside .pangloss", async () => {
    addRootsFile();
    const search = feature();
    // "Search Morphemes in Folder" on the folder itself: the walk starts inside it.
    await h.commands.get("vern.searchMorphemesInFolder")?.(
      vscode.Uri.file(join(h.root, ".pangloss")),
    );
    expect((await scan(search)).files).toEqual([]);
  });
});
