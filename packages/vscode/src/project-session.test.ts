import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ opened: 0, stale: false }));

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
    return {
      sourcePath,
      cachedPath: `/cache/${h.opened}/p.fwdata`,
      problems: [],
      isStale: async () => h.stale,
    };
  },
  ProjectIndex: { build: async () => ({ problems: () => [] }) },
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
});
