import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, textPolicyPath, textPolicyRequests } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Item = {
  label: string;
  key?: string;
  on?: boolean;
  open?: boolean;
  kind?: number;
  buttons?: unknown[];
};

const h = vi.hoisted(() => ({
  command: undefined as (() => Promise<void>) | undefined,
  handlers: {} as Record<string, (uri: { fsPath: string }) => void>,
  picks: [] as unknown[],
  warnings: [] as string[],
  infos: [] as string[],
  shown: [] as string[],
  statOk: true,
}));

vi.mock("vscode", () => {
  class ThemeIcon {
    readonly id: string;
    constructor(id: string) {
      this.id = id;
    }
  }
  return {
    ThemeIcon,
    QuickPickItemKind: { Separator: -1, Default: 0 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    commands: {
      registerCommand: (_id: string, fn: () => Promise<void>) => {
        h.command = fn;
        return { dispose() {} };
      },
    },
    workspace: {
      createFileSystemWatcher: () => ({
        dispose() {},
        onDidChange: (fn: (u: { fsPath: string }) => void) => {
          h.handlers.change = fn;
          return { dispose() {} };
        },
        onDidCreate: (fn: (u: { fsPath: string }) => void) => {
          h.handlers.create = fn;
          return { dispose() {} };
        },
        onDidDelete: (fn: (u: { fsPath: string }) => void) => {
          h.handlers.delete = fn;
          return { dispose() {} };
        },
      }),
      fs: {
        stat: async () => {
          if (!h.statOk) throw new Error("ENOENT");
          return {};
        },
      },
    },
    window: {
      showWarningMessage: (m: string) => void h.warnings.push(m),
      showInformationMessage: (m: string) => void h.infos.push(m),
      showTextDocument: async (u: { fsPath: string }) => void h.shown.push(u.fsPath),
      createQuickPick: () => {
        const pick = {
          title: "",
          placeholder: "",
          items: [] as Item[],
          selectedItems: [] as Item[],
          busy: false,
          matchOnDescription: false,
          accept: undefined as (() => void) | undefined,
          button: undefined as ((e: { item: Item }) => void) | undefined,
          hide: undefined as (() => void) | undefined,
          onDidAccept(fn: () => void) {
            pick.accept = fn;
          },
          onDidTriggerItemButton(fn: (e: { item: Item }) => void) {
            pick.button = fn;
          },
          onDidHide(fn: () => void) {
            pick.hide = fn;
          },
          show() {},
          dispose() {},
        };
        h.picks.push(pick);
        return pick;
      },
    },
  };
});

import { register } from "./text-policy.ts";

type Pick = {
  title: string;
  placeholder: string;
  items: Item[];
  selectedItems: Item[];
  accept(): void;
  button(e: { item: Item }): void;
  hide(): void;
};

const dirs: string[] = [];
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vern-feature-policy-"));
  dirs.push(root);
  h.command = undefined;
  h.handlers = {};
  h.picks = [];
  h.warnings = [];
  h.infos = [];
  h.shown = [];
  h.statOk = true;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup(over: { folder?: string | undefined; tag?: string | undefined } = {}) {
  const engine = new FakeEngine({ known: [], analyses: {} });
  await engine.loadProject("/p");
  const sent: string[] = [];
  const deps = {
    workspaceFolder: () => ("folder" in over ? over.folder : root),
    defaultVernacular: () => ("tag" in over ? over.tag : "swh"),
    loadedEngines: () => [
      { project: "/p", engine, vernacular: ["swh"], defaultTag: "swh" as string | undefined },
    ],
    engine: async () => engine,
    requestsFor: (tags: readonly string[], def: string | undefined) => {
      sent.push(`${tags.join(",")}|${def}`);
      return textPolicyRequests(root, tags, def, () => {});
    },
    log: () => {},
  };
  register({ subscriptions: [] } as never, deps);
  return { engine, sent };
}

const settle = () => new Promise((r) => setTimeout(r, 20));
/** Polls (a loaded machine may be slow) until the condition holds; the assertion after it gives the message. */
async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

describe("Text Policy feature", () => {
  it("sends the files only for a change in the first folder's .pangloss", async () => {
    const { sent } = await setup();
    h.handlers.change?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await settle();
    expect(sent).toEqual(["swh|swh"]);
    // Another folder, and a file nested deeper, are not what PanGloss holds.
    h.handlers.create?.({ fsPath: join(root, "other", ".pangloss", "text-policy.swh.toml") });
    h.handlers.delete?.({
      fsPath: join(tmpdir(), "elsewhere", ".pangloss", "text-policy.swh.toml"),
    });
    await settle();
    expect(sent).toHaveLength(1);
    h.handlers.delete?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("ignores a change when no folder is open", async () => {
    const { sent } = await setup({ folder: undefined });
    h.handlers.change?.({ fsPath: join(root, ".pangloss", "text-policy.swh.toml") });
    await settle();
    expect(sent).toEqual([]);
  });

  it("asks for a folder and for a project before showing anything", async () => {
    await setup({ folder: undefined });
    await h.command?.();
    expect(h.warnings[0]).toContain("Open the folder");
    expect(h.picks).toHaveLength(0);
    await setup({ tag: undefined });
    await h.command?.();
    expect(h.warnings[1]).toContain("choose a FieldWorks project");
    expect(h.picks).toHaveLength(0);
  });

  it("shows a title, a summary and a row per switch, with a discard button only on a workspace value", async () => {
    await setup();
    const shown = h.command?.();
    await settle();
    const pick = h.picks[0] as Pick;
    expect(pick.title).toBe("Vern: Text Policy");
    expect(pick.placeholder).toContain("Text policy for swh");
    const rules = pick.items.filter((i) => i.key);
    expect(rules).toHaveLength(11);
    expect(rules.every((r) => (r.buttons ?? []).length === 0)).toBe(true);
    pick.hide();
    await shown;
  });

  it("turns a switch on by writing only that key, shows PanGloss's answer, and discards it with the button", async () => {
    const { engine } = await setup();
    const shown = h.command?.();
    await settle();
    const pick = h.picks[0] as Pick;
    const urls = pick.items.find((i) => i.key === "urls") as Item;
    expect(urls.on).toBe(false);
    pick.selectedItems = [urls];
    pick.accept();
    const path = textPolicyPath(root, "swh");
    await until(() => existsSync(path) && (pick.items.find((i) => i.key === "urls")?.on ?? false));
    expect(readFileSync(path, "utf8")).toContain("urls = true");
    const after = pick.items.find((i) => i.key === "urls") as Item;
    expect(after.on).toBe(true);
    expect(after.buttons).toHaveLength(1);
    expect(pick.placeholder).toContain("is in force");
    // The picker's own write also reached the engine (the watcher need not fire for it).
    expect(engine.textPolicyCalls.length).toBeGreaterThan(0);
    // Toggling again turns it off; the discard button drops the key and removes the empty file.
    pick.selectedItems = [after];
    pick.accept();
    await until(() => !(pick.items.find((i) => i.key === "urls")?.on ?? true));
    expect(readFileSync(path, "utf8")).toContain("urls = false");
    pick.button({ item: pick.items.find((i) => i.key === "urls") as Item });
    await until(() => !existsSync(path));
    expect(existsSync(path)).toBe(false);
    expect((pick.items.find((i) => i.key === "urls") as Item).buttons).toHaveLength(0);
    pick.hide();
    await shown;
  });

  it("opens the file when it exists and says so when it does not", async () => {
    await setup();
    const shown = h.command?.();
    await settle();
    const pick = h.picks[0] as Pick;
    const open = pick.items.find((i) => i.open && i.label.includes("Open .pangloss")) as Item;
    h.statOk = false;
    pick.selectedItems = [open];
    pick.accept();
    await settle();
    expect(h.infos[0]).toContain("no .pangloss/text-policy.swh.toml yet");
    expect(h.shown).toEqual([]);
    h.statOk = true;
    pick.accept();
    await settle();
    expect(h.shown).toEqual([textPolicyPath(root, "swh")]);
    pick.hide();
    await shown;
  });

  it("warns instead of writing when the file cannot be rewritten safely", async () => {
    await setup();
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(textPolicyPath(root, "swh"), "this is not toml = =");
    const shown = h.command?.();
    await settle();
    const pick = h.picks[0] as Pick;
    pick.selectedItems = [pick.items.find((i) => i.key === "urls") as Item];
    pick.accept();
    await settle();
    expect(h.warnings[0]).toContain("Fix .pangloss/text-policy.swh.toml");
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toBe("this is not toml = =");
    pick.hide();
    await shown;
  });
});
