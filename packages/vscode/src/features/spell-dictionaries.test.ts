import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const listeners: ((e: { affectsConfiguration(section: string): boolean }) => void)[] = [];
  const state = {
    sources: undefined as unknown,
    getCalls: 0,
    disposed: 0,
  };
  return { listeners, state };
});

vi.mock("vscode", () => ({
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
  },
  window: {
    showInformationMessage: async () => undefined,
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    showOpenDialog: async () => undefined,
    showErrorMessage: async () => undefined,
  },
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (key: string) => {
        if (key === "sources") h.state.getCalls += 1;
        return key === "sources" ? h.state.sources : undefined;
      },
      update: async () => {},
    }),
    onDidChangeConfiguration: (
      fn: (e: { affectsConfiguration(section: string): boolean }) => void,
    ) => {
      h.listeners.push(fn);
      return {
        dispose: () => {
          h.state.disposed += 1;
        },
      };
    },
  },
}));

const { register } = await import("./spell-dictionaries.ts");

const dirs: string[] = [];
beforeEach(() => {
  h.listeners.length = 0;
  h.state.sources = undefined;
  h.state.getCalls = 0;
  h.state.disposed = 0;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("features/spell-dictionaries config cache", () => {
  it("caches vern.spell.sources (including undefined) and invalidates only when vern.spell.sources changes", () => {
    const storageDir = mkdtempSync(join(tmpdir(), "vern-sd-feat-"));
    dirs.push(storageDir);
    const subscriptions: { dispose(): void }[] = [];
    const context = {
      globalStorageUri: { fsPath: storageDir },
      globalState: { get: () => [], update: async () => {} },
      subscriptions,
    };

    const feature = register(context as never, { log: () => {}, onChange: () => {} });
    expect(feature.dictionaries.sourceOf("ta")).toBe("grammar");
    expect(feature.dictionaries.sourceOf("en")).toBe("grammar");
    expect(feature.dictionaries.sourceOf("ta")).toBe("grammar");
    expect(h.state.getCalls).toBe(1);

    for (const fn of h.listeners) {
      fn({ affectsConfiguration: (s) => s === "vern.spell.severity" });
    }
    expect(feature.dictionaries.sourceOf("en")).toBe("grammar");
    expect(h.state.getCalls).toBe(1);

    h.state.sources = { fr: "off" };
    for (const fn of h.listeners) {
      fn({ affectsConfiguration: (s) => s === "vern.spell.sources" });
    }
    expect(feature.dictionaries.sourceOf("fr")).toBe("off");
    expect(feature.dictionaries.sourceOf("fr")).toBe("off");
    expect(h.state.getCalls).toBe(2);

    for (const s of subscriptions) s.dispose();
    expect(h.state.disposed).toBe(1);
  });
});
