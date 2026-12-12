import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHOOSE, type ChoiceUi, chooseProject } from "./project-choice.ts";
import type { ProjectEntry } from "./projects.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "vern-choice-"));
const touch = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "<x/>");
  return path;
};

function harness(over: { browse?: string; click?: string; pickIndex?: number } = {}) {
  const warnings: { message: string; buttons: string[] }[] = [];
  const listed: ProjectEntry[][] = [];
  const remembered: string[] = [];
  const ui: ChoiceUi = {
    warn: async (message, ...buttons) => {
      warnings.push({ message, buttons });
      return buttons.length > 0 ? (over.click ?? CHOOSE) : undefined;
    },
    pick: async (projects) => {
      listed.push([...projects]);
      return projects[over.pickIndex ?? 0]?.path;
    },
    browse: async () => over.browse,
  };
  return { ui, warnings, listed, remembered, remember: (f: string) => void remembered.push(f) };
}

describe("choosing a project (#226)", () => {
  it("with no folder anywhere, offers a file picker and never names an empty folder", async () => {
    const h = harness();
    const out = await chooseProject({
      configured: "",
      platformDefault: "",
      remembered: undefined,
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(out).toBeUndefined();
    expect(h.warnings[0]?.message).toBe("Vern: no FieldWorks projects folder is set.");
    expect(h.warnings[0]?.message).not.toContain('""');
    expect(h.warnings[0]?.buttons).toEqual([CHOOSE]);
  });

  it("a chosen .fwdata file is returned and its folder remembered", async () => {
    const dir = tmp();
    const file = touch(join(dir, "mine", "mine.fwdata"));
    const h = harness({ browse: file });
    const out = await chooseProject({
      configured: "",
      platformDefault: "",
      remembered: undefined,
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(out).toBe(file);
    expect(h.remembered).toEqual([join(dir, "mine")]);
  });

  it("the remembered folder is used next time, with no prompt", async () => {
    const dir = tmp();
    const file = touch(join(dir, "mine", "mine.fwdata"));
    const h = harness();
    const out = await chooseProject({
      configured: "",
      platformDefault: "",
      remembered: join(dir, "mine"),
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(out).toBe(file);
    expect(h.warnings).toEqual([]);
  });

  it("a chosen folder with several projects lists them and is remembered", async () => {
    const dir = tmp();
    touch(join(dir, "a", "a.fwdata"));
    const b = touch(join(dir, "b", "b.fwdata"));
    const h = harness({ browse: dir, pickIndex: 1 });
    const out = await chooseProject({
      configured: "",
      platformDefault: "",
      remembered: undefined,
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(out).toBe(b);
    expect(h.listed[0]?.map((p) => p.name)).toEqual(["a", "b"]);
    expect(h.remembered).toEqual([dir]);
  });

  it("an empty configured folder is named, and the picker is still offered", async () => {
    const empty = tmp();
    const h = harness();
    await chooseProject({
      configured: empty,
      platformDefault: "",
      remembered: undefined,
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(h.warnings[0]?.message).toBe(`Vern: no .fwdata projects under "${empty}".`);
    expect(h.warnings[0]?.buttons).toEqual([CHOOSE]);
  });

  it("refuses a file that is not .fwdata and a folder with none, remembering nothing", async () => {
    const dir = tmp();
    const txt = join(dir, "notes.txt");
    writeFileSync(txt, "x");
    for (const browse of [txt, dir, join(dir, "gone")]) {
      const h = harness({ browse });
      const out = await chooseProject({
        configured: "",
        platformDefault: "",
        remembered: undefined,
        current: undefined,
        remember: h.remember,
        ui: h.ui,
      });
      expect(out).toBeUndefined();
      expect(h.remembered).toEqual([]);
      expect(h.warnings).toHaveLength(2);
    }
  });

  it("a configured folder with projects wins and asks nothing else", async () => {
    const dir = tmp();
    const file = touch(join(dir, "p", "p.fwdata"));
    const h = harness();
    const out = await chooseProject({
      configured: dir,
      platformDefault: "/nowhere",
      remembered: "/elsewhere",
      current: undefined,
      remember: h.remember,
      ui: h.ui,
    });
    expect(out).toBe(file);
    expect(h.warnings).toEqual([]);
  });
});
