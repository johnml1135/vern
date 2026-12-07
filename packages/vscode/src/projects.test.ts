import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultProjectsFolder, listProjects, WINDOWS_PROJECTS, WSL_PROJECTS } from "./projects.ts";

describe("defaultProjectsFolder", () => {
  it("uses the ProgramData folder on Windows", () => {
    expect(defaultProjectsFolder("win32", {})).toBe(WINDOWS_PROJECTS);
  });
  it("uses the /mnt/c path under WSL", () => {
    expect(defaultProjectsFolder("linux", { WSL_DISTRO_NAME: "Ubuntu" })).toBe(WSL_PROJECTS);
  });
  it("has no default elsewhere", () => {
    expect(defaultProjectsFolder("linux", {})).toBe("");
    expect(defaultProjectsFolder("darwin", {})).toBe("");
  });
});

describe("listProjects", () => {
  it("finds fwdata files at both levels, sorted, and ignores the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "vern-projects-"));
    mkdirSync(join(root, "Zed"));
    writeFileSync(join(root, "Zed", "Zed.fwdata"), "");
    writeFileSync(join(root, "Zed", "Zed.bak"), "");
    mkdirSync(join(root, "Abe"));
    writeFileSync(join(root, "Abe", "Abe.fwdata"), "");
    writeFileSync(join(root, "Loose.fwdata"), "");
    writeFileSync(join(root, "notes.txt"), "");
    const list = await listProjects(root);
    expect(list.map((p) => p.name)).toEqual(["Abe", "Loose", "Zed"]);
    expect(list[0]?.path).toBe(join(root, "Abe", "Abe.fwdata"));
  });

  it("returns nothing for a missing folder", async () => {
    expect(await listProjects("/nonexistent/vern")).toEqual([]);
  });
});
