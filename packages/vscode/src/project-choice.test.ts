import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BROWSE,
  CHOOSE,
  type ChoiceUi,
  chooseProject,
  folderToRemember,
} from "./project-choice.ts";
import type { ProjectEntry } from "./projects.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "vern-choice-"));
const touch = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "<x/>");
  return path;
};

interface Over {
  /** What the file picker answers. */
  browse?: string;
  /** What the warning's button click answers (default: the CHOOSE button). */
  click?: string;
  /** The project row picked, or `BROWSE` for the "Choose a .fwdata file…" row. */
  pick?: number | typeof BROWSE;
}

function harness(over: Over = {}) {
  const warnings: { message: string; buttons: string[] }[] = [];
  const listed: ProjectEntry[][] = [];
  const remembered: string[] = [];
  let browsed = 0;
  const ui: ChoiceUi = {
    warn: async (message, ...buttons) => {
      warnings.push({ message, buttons });
      return buttons.length > 0 ? (over.click ?? CHOOSE) : undefined;
    },
    pick: async (projects) => {
      listed.push([...projects]);
      return over.pick === BROWSE ? BROWSE : projects[over.pick ?? 0];
    },
    browse: async () => {
      browsed++;
      return over.browse;
    },
  };
  return {
    ui,
    warnings,
    listed,
    remembered,
    browsed: () => browsed,
    remember: (f: string) => void remembered.push(f),
  };
}

const input = (
  h: ReturnType<typeof harness>,
  over: Partial<Parameters<typeof chooseProject>[0]> = {},
) => ({
  configured: "",
  platformDefault: "",
  remembered: undefined,
  samples: [],
  current: undefined,
  remember: h.remember,
  ui: h.ui,
  ...over,
});

describe("choosing a project (#226)", () => {
  it("with no folder anywhere, offers a file picker and never names an empty folder", async () => {
    const h = harness();
    expect(await chooseProject(input(h))).toBeUndefined();
    expect(h.warnings[0]?.message).toBe("Vern: no FieldWorks projects folder is set.");
    expect(h.warnings[0]?.message).not.toContain('""');
    expect(h.warnings[0]?.buttons).toEqual([CHOOSE]);
    expect(h.browsed()).toBe(1);
  });

  it("a chosen .fwdata file is returned and the folder above its own is remembered", async () => {
    const dir = tmp();
    const file = touch(join(dir, "mine", "mine.fwdata"));
    const h = harness({ browse: file });
    expect(await chooseProject(input(h))).toBe(file);
    expect(h.remembered).toEqual([dir]);
  });

  it("a file outside FieldWorks' name/name layout remembers its own folder", async () => {
    const dir = tmp();
    const file = touch(join(dir, "copy.fwdata"));
    const h = harness({ browse: file });
    expect(await chooseProject(input(h))).toBe(file);
    expect(h.remembered).toEqual([dir]);
    expect(folderToRemember("/a/b/c.fwdata")).toBe("/a/b");
    expect(folderToRemember("/a/c/c.fwdata")).toBe("/a");
  });

  it("the remembered folder lists its projects next time, with no warning", async () => {
    const dir = tmp();
    const a = touch(join(dir, "a", "a.fwdata"));
    touch(join(dir, "b", "b.fwdata"));
    const h = harness();
    expect(await chooseProject(input(h, { remembered: dir }))).toBe(a);
    expect(h.warnings).toEqual([]);
    expect(h.listed[0]?.map((p) => p.name)).toEqual(["a", "b"]);
  });

  it("the list always has the browse row, so a remembered folder can be changed", async () => {
    const dir = tmp();
    touch(join(dir, "a", "a.fwdata"));
    const other = tmp();
    const elsewhere = touch(join(other, "z", "z.fwdata"));
    const h = harness({ pick: BROWSE, browse: elsewhere });
    expect(await chooseProject(input(h, { remembered: dir }))).toBe(elsewhere);
    expect(h.listed).toHaveLength(1);
    expect(h.browsed()).toBe(1);
    expect(h.remembered).toEqual([other]);
  });

  it("dismissing the list or the file picker chooses nothing and remembers nothing", async () => {
    const dir = tmp();
    touch(join(dir, "a", "a.fwdata"));
    const dismissed = harness({ pick: undefined });
    dismissed.ui.pick = async () => undefined;
    expect(await chooseProject(input(dismissed, { remembered: dir }))).toBeUndefined();
    const cancelled = harness({ pick: BROWSE });
    expect(await chooseProject(input(cancelled, { remembered: dir }))).toBeUndefined();
    expect(cancelled.browsed()).toBe(1);
    expect(cancelled.remembered).toEqual([]);
  });

  it("an empty configured folder is named, and the picker is still offered", async () => {
    const empty = tmp();
    const h = harness();
    await chooseProject(input(h, { configured: empty }));
    expect(h.warnings[0]?.message).toBe(`Vern: no .fwdata projects under "${empty}".`);
    expect(h.warnings[0]?.buttons).toEqual([CHOOSE]);
  });

  it("declining the warning's button never opens the picker", async () => {
    const h = harness({ click: "" });
    expect(await chooseProject(input(h))).toBeUndefined();
    expect(h.browsed()).toBe(0);
  });

  it("refuses a file that is not .fwdata and one that is gone, remembering nothing", async () => {
    const dir = tmp();
    const txt = join(dir, "notes.txt");
    writeFileSync(txt, "x");
    for (const browse of [txt, join(dir, "gone.fwdata")]) {
      const h = harness({ browse });
      expect(await chooseProject(input(h))).toBeUndefined();
      expect(h.remembered).toEqual([]);
      expect(h.warnings).toHaveLength(2);
    }
  });

  it("a configured folder with projects wins and asks nothing else", async () => {
    const dir = tmp();
    const file = touch(join(dir, "p", "p.fwdata"));
    const h = harness();
    const out = await chooseProject(
      input(h, { configured: dir, platformDefault: "/nowhere", remembered: "/elsewhere" }),
    );
    expect(out).toBe(file);
    expect(h.warnings).toEqual([]);
  });

  it("a downloaded sample is listed with the FieldWorks projects and marked as a sample (#296)", async () => {
    const dir = tmp();
    const mine = touch(join(dir, "mine", "mine.fwdata"));
    const samples = tmp();
    const tam = touch(join(samples, "tam", "tam.fwdata"));
    const h = harness({ pick: 1 });
    expect(await chooseProject(input(h, { configured: dir, samples: [samples] }))).toBe(tam);
    expect(h.listed[0]?.map((p) => [p.name, p.path, p.sample === true])).toEqual([
      ["mine", mine, false],
      ["tam", tam, true],
    ]);
  });

  it("with no FieldWorks project at all, a downloaded sample is still offered, with no warning (#296)", async () => {
    const samples = tmp();
    const tam = touch(join(samples, "tam", "tam.fwdata"));
    const h = harness();
    expect(await chooseProject(input(h, { samples: [samples] }))).toBe(tam);
    expect(h.warnings).toEqual([]);
  });

  it("a sample already listed by the remembered folder is one row (#296)", async () => {
    const samples = tmp();
    const tam = touch(join(samples, "tam", "tam.fwdata"));
    const h = harness();
    await chooseProject(input(h, { remembered: samples, samples: [samples] }));
    expect(h.listed[0]?.map((p) => p.path)).toEqual([tam]);
  });
});
