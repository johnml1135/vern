import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ opened: 0, stale: false, gone: false, buildFails: false }));

vi.mock("node:fs/promises", () => ({
  mkdir: async () => undefined,
  access: async () => {
    if (h.gone) throw new Error("ENOENT");
  },
}));
vi.mock("vscode", () => ({
  window: { showErrorMessage: () => undefined, state: { focused: false } },
  workspace: {
    createFileSystemWatcher: () => ({
      onDidChange: () => ({ dispose() {} }),
      onDidCreate: () => ({ dispose() {} }),
      onDidDelete: () => ({ dispose() {} }),
      dispose() {},
    }),
  },
  Uri: { file: (p: string) => p },
  RelativePattern: class {},
}));
vi.mock("@vern/fieldworks", () => ({
  openProject: async (sourcePath: string) => {
    h.opened += 1;
    const handle = {
      sourcePath,
      cachedPath: `/cache/${h.opened}/p.fwdata`,
      problems: [],
      isStale: async () => h.stale,
      settled: async () => true,
      refresh: async () => {
        handle.cachedPath = `${handle.cachedPath}-r`;
        return true;
      },
    };
    return handle;
  },
  ProjectIndex: {
    build: async () => {
      if (h.buildFails) throw new Error("torn");
      return { problems: () => [] };
    },
  },
}));

import { ProjectSession } from "./project-session.ts";

describe("picking the project already open (#644)", () => {
  it("keeps the copy it has, also a reloaded one, until the files change or another is picked", async () => {
    const session = new ProjectSession("/tmp/vern-session-test", {} as never);
    await session.open("/fw/a/a.fwdata");
    const first = session.project;

    await session.open("/fw/a/a.fwdata");
    expect(session.project).toBe(first);

    h.stale = true;
    await session.open("/fw/a/a.fwdata");
    expect(session.project?.cachedPath).not.toBe(first?.cachedPath);

    h.stale = false;
    await session.open("/fw/b/b.fwdata");
    expect(session.project?.sourcePath).toBe("/fw/b/b.fwdata");
    session.dispose();
  });

  it.each([
    [
      "a reload failed",
      async (session: ProjectSession) => {
        h.buildFails = true;
        expect(await session.reload()).toBe(false);
        h.buildFails = false;
      },
    ],
    [
      "the copy was deleted",
      async () => {
        h.gone = true;
      },
    ],
  ])("reads the project again after %s", async (_name, breakIt) => {
    Object.assign(h, { stale: false, gone: false, buildFails: false });
    const session = new ProjectSession("/tmp/vern-session-test", {} as never);
    await session.open("/fw/a/a.fwdata");
    await breakIt(session);
    const opened = h.opened;

    expect(await session.open("/fw/a/a.fwdata")).toBe(true);

    expect(h.opened).toBe(opened + 1);
    h.gone = false;
    session.dispose();
  });
});
