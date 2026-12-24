import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (uri: { fsPath: string }) => void;
const h = vi.hoisted(() => ({ on: {} as Record<string, (uri: { fsPath: string }) => void> }));

vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: {
    createFileSystemWatcher: (glob: string) => {
      const kind = glob.endsWith("/.pangloss") ? "folder" : "file";
      const on = (event: string) => (fn: Handler) => {
        h.on[`${kind} ${event}`] = fn;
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

describe("watchPangloss", () => {
  let root: string;
  let dir: string;
  let told: string[];
  const list = () => join(dir, "word-lists.ta.toml");
  const watch = () =>
    watchPangloss(
      () => root,
      "word-lists.*.toml",
      (uri) => told.push(uri.fsPath),
    );
  const folder = (event: string) => h.on[`folder ${event}`]?.({ fsPath: dir });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vern-folder-"));
    dir = join(root, ".pangloss");
    told = [];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("tells the file that came with its folder, once, and again when the folder goes", () => {
    watch();
    mkdirSync(dir);
    writeFileSync(list(), "a");
    writeFileSync(join(dir, "roots.ta.json"), "{}");
    folder("create");
    folder("change");
    expect(told).toEqual([list()]);
    rmSync(dir, { recursive: true });
    folder("delete");
    expect(told).toEqual([list(), list()]);
  });

  it("tells the files of a folder put in the place of another, and nothing for a write that leaves them", () => {
    mkdirSync(dir);
    writeFileSync(list(), "a");
    watch();
    writeFileSync(join(dir, "roots.ta.json"), "{}");
    folder("change");
    expect(told).toEqual([]);
    const next = join(root, "next");
    mkdirSync(next);
    writeFileSync(join(next, "word-lists.sw.toml"), "b");
    renameSync(dir, join(root, "old"));
    renameSync(next, dir);
    folder("change");
    expect(told.sort()).toEqual([join(dir, "word-lists.sw.toml"), list()]);
  });

  it("passes on a file event of the first folder only", () => {
    watch();
    h.on["file change"]?.({ fsPath: list() });
    h.on["file create"]?.({ fsPath: join(root, "other", ".pangloss", "word-lists.ta.toml") });
    h.on["folder create"]?.({ fsPath: join(root, "other", ".pangloss") });
    expect(told).toEqual([list()]);
  });

  it("checks differs on a folder event so a swap back after a missed event is still passed on (#697)", () => {
    let held = "a";
    watchPangloss(
      () => root,
      "word-lists.*.toml",
      (uri) => told.push(uri.fsPath),
      { differs: (_path, text) => text !== held },
    );
    mkdirSync(dir);
    writeFileSync(list(), "a");
    folder("create");
    expect(told).toEqual([list()]);
    // A file event for "b" is missed, then a grammar loads "b".
    held = "b";
    // Folder swapped back to "a": text equals known ("a") but differs from held ("b").
    folder("change");
    expect(told).toEqual([list(), list()]);
    // Once held agrees with disk, an unrelated write inside `.pangloss` sends nothing.
    held = "a";
    writeFileSync(join(dir, "roots.ta.json"), "{}");
    folder("change");
    expect(told).toEqual([list(), list()]);
  });

  it("checks extraPaths on a folder delete so a file that arrived without an event is still passed on (#697)", () => {
    watchPangloss(
      () => root,
      "word-lists.*.toml",
      (uri) => told.push(uri.fsPath),
      { extraPaths: () => [list()] },
    );
    folder("delete");
    expect(told).toEqual([list()]);
  });
});
