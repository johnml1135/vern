import { describe, expect, it, vi } from "vitest";
import { register } from "./fwmd.ts";

const h = vi.hoisted(() => ({
  documents: [] as { languageId: string }[],
  opened: [] as ((d: { languageId: string }) => void)[],
  extensionsChanged: [] as (() => void)[],
  installed: false,
  activated: 0,
}));
vi.mock("vscode", () => {
  const on = <T>(list: T[], f: T) => {
    list.push(f);
    return { dispose() {} };
  };
  return {
    ThemeIcon: class {},
    workspace: {
      get textDocuments() {
        return h.documents;
      },
      onDidOpenTextDocument: (f: (d: { languageId: string }) => void) => on(h.opened, f),
    },
    extensions: {
      getExtension: () =>
        h.installed
          ? {
              activate: async () => {
                h.activated++;
              },
            }
          : undefined,
      onDidChange: (f: () => void) => on(h.extensionsChanged, f),
    },
  };
});

function setup(chosen: () => boolean, restored: PromiseLike<unknown>) {
  Object.assign(h, { documents: [], opened: [], extensionsChanged: [], activated: 0 });
  h.installed = true;
  const changed: (() => void)[] = [];
  register({ subscriptions: [] } as never, {
    projectChosen: chosen,
    writingSystems: () => [],
    otherWritingSystems: () => [],
    projectNames: () => [],
    onGrammarsChanged: () => ({ dispose() {} }),
    editors: { attach() {}, detach() {} } as never,
    pickers: {} as never,
    onProjectChanged: (f) => {
      changed.push(f as () => void);
      return { dispose() {} };
    },
    restored,
    log: () => {},
  });
  return {
    projectChanged: () => {
      for (const f of changed) f();
    },
  };
}

const never = new Promise<never>(() => {});
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("when vern wakes FieldWorks Markdown", () => {
  it("does so when a Markdown document opens, not another kind", async () => {
    setup(() => true, never);
    h.documents.push({ languageId: "plaintext" });
    for (const f of h.opened) f({ languageId: "plaintext" });
    await settle();
    expect(h.activated).toBe(0);
    h.documents.push({ languageId: "markdown" });
    for (const f of h.opened) f({ languageId: "markdown" });
    await settle();
    expect(h.activated).toBe(1);
  });

  it("does so when the last project has been restored, which fires no project change", async () => {
    let chosen = false;
    let restore = () => {};
    setup(
      () => chosen,
      new Promise<void>((r) => {
        restore = r;
      }),
    );
    h.documents.push({ languageId: "markdown" });
    chosen = true;
    await settle();
    expect(h.activated).toBe(0);
    restore();
    await settle();
    expect(h.activated).toBe(1);
  });

  it("does so on a project change and on FieldWorks Markdown being installed", async () => {
    let chosen = false;
    const t = setup(() => chosen, never);
    h.documents.push({ languageId: "markdown" });
    chosen = true;
    t.projectChanged();
    await settle();
    expect(h.activated).toBe(1);

    setup(() => true, never);
    h.installed = false;
    h.documents.push({ languageId: "markdown" });
    for (const f of h.opened) f({ languageId: "markdown" });
    await settle();
    h.installed = true;
    for (const f of h.extensionsChanged) f();
    await settle();
    expect(h.activated).toBe(1);
  });
});
