import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BackupResult } from "./backup.ts";
import {
  BACKUP,
  BACKUP_LABEL,
  BROWSE,
  BROWSE_LABEL,
  type ChoiceUi,
  chooseProject,
  chosenRows,
  folderToRemember,
  pickerRows,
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
  /** What the warning's button click answers (default: the BROWSE_LABEL button). */
  click?: string;
  /** The project row picked, or `BROWSE` / `BACKUP` for the two extra rows. */
  pick?: number | typeof BROWSE | typeof BACKUP;
  /** What the backup file picker answers. */
  backup?: string;
  /** What unpacking the backup answers. */
  unpacked?: BackupResult;
}

function harness(over: Over = {}) {
  const warnings: { message: string; buttons: string[] }[] = [];
  const listed: ProjectEntry[][] = [];
  const remembered: string[] = [];
  let browsed = 0;
  const ui: ChoiceUi = {
    warn: async (message, ...buttons) => {
      warnings.push({ message, buttons });
      return buttons.length > 0 ? (over.click ?? BROWSE_LABEL) : undefined;
    },
    pick: async (projects) => {
      listed.push([...projects]);
      return over.pick === BROWSE || over.pick === BACKUP ? over.pick : projects[over.pick ?? 0];
    },
    browse: async () => {
      browsed++;
      return over.browse;
    },
    browseBackup: async () => over.backup,
  };
  const unpacked: string[] = [];
  return {
    ui,
    warnings,
    listed,
    remembered,
    browsed: () => browsed,
    unpacked,
    openBackup: async (file: string): Promise<BackupResult> => {
      unpacked.push(file);
      return over.unpacked ?? { kind: "refused", message: "unset" };
    },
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
  backups: join(tmpdir(), "vern-choice-no-backups"),
  current: undefined,
  remember: h.remember,
  openBackup: h.openBackup,
  ui: h.ui,
  ...over,
});

describe("choosing a project (#226)", () => {
  it("with no folder anywhere, offers a file picker and never names an empty folder", async () => {
    const h = harness();
    expect(await chooseProject(input(h))).toBeUndefined();
    expect(h.warnings[0]?.message).toBe("Vern: no FieldWorks projects folder is set.");
    expect(h.warnings[0]?.message).not.toContain('""');
    expect(h.warnings[0]?.buttons).toEqual([BROWSE_LABEL, BACKUP_LABEL]);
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
    expect(h.warnings[0]?.buttons).toEqual([BROWSE_LABEL, BACKUP_LABEL]);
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

  describe("browse and backup (#307)", () => {
    it("the picker rows end with both entries and mark a sample and a backup copy", () => {
      const rows = pickerRows(
        [
          { name: "mine", path: "/p/mine.fwdata" },
          { name: "tam", path: "/s/tam.fwdata", sample: true },
          { name: "P", path: "/b/P.fwdata", backup: "P 2026.fwbackup" },
          { name: "Q", path: "/b/Q.fwdata", backup: "Q.fwbackup" },
        ],
        "/b/Q.fwdata",
      );
      expect(rows.map((r) => [r.label, r.description])).toEqual([
        ["mine", undefined],
        ["tam", "sample grammar"],
        ["P", "from backup P 2026.fwbackup"],
        ["Q", "current, from backup Q.fwbackup"],
        ["Browse for a project…", undefined],
        ["Open a FieldWorks backup…", undefined],
      ]);
      expect(rows.slice(-2).map((r) => r.value)).toEqual([BROWSE, BACKUP]);
    });

    it("Pick ends with Close and Add while a project is chosen, and neither with none (#611)", () => {
      expect(chosenRows(true)).toEqual([
        { label: "Close the FieldWorks project", command: "vern.closeProject" },
        { label: "Add another project…", command: "vern.addProject" },
      ]);
      expect(chosenRows(false)).toEqual([]);
    });

    it("Browse takes a project folder with one project and remembers it", async () => {
      const dir = tmp();
      const file = touch(join(dir, "mine", "mine.fwdata"));
      const h = harness({ browse: join(dir, "mine") });
      expect(await chooseProject(input(h))).toBe(file);
      expect(h.remembered).toEqual([dir]);
    });

    it("Browse takes a folder of several projects, asks which, and remembers the folder", async () => {
      const dir = tmp();
      touch(join(dir, "a", "a.fwdata"));
      const b = touch(join(dir, "b", "b.fwdata"));
      const h = harness({ browse: dir, pick: 1 });
      expect(await chooseProject(input(h))).toBe(b);
      expect(h.remembered).toEqual([dir]);
      expect(h.listed[0]?.map((p) => p.name)).toEqual(["a", "b"]);
    });

    it("Browse says so for a folder with no .fwdata and remembers nothing", async () => {
      const dir = tmp();
      const h = harness({ browse: dir });
      expect(await chooseProject(input(h))).toBeUndefined();
      expect(h.remembered).toEqual([]);
      expect(h.warnings.at(-1)?.message).toBe(`Vern: no .fwdata project in "${dir}".`);
    });

    it("a remembered browse choice is listed next time", async () => {
      const dir = tmp();
      const file = touch(join(dir, "mine", "mine.fwdata"));
      const first = harness({ browse: file });
      await chooseProject(input(first));
      const next = harness();
      expect(await chooseProject(input(next, { remembered: first.remembered[0] }))).toBe(file);
    });

    it("the backup entry opens the chosen file through the unpacker and returns its project", async () => {
      const dir = tmp();
      const backup = join(dir, "x.fwbackup");
      writeFileSync(backup, "zip");
      const fwdata = join(dir, "unpacked", "X.fwdata");
      const only = harness({
        click: BACKUP_LABEL,
        backup,
        unpacked: { kind: "opened", dir, fwdata, reused: false },
      });
      expect(await chooseProject(input(only))).toBe(fwdata);
      expect(only.unpacked).toEqual([backup]);
      expect(only.remembered).toEqual([]);
    });

    it("a refused backup says why and opens nothing; a cancelled one is silent", async () => {
      const dir = tmp();
      const backup = join(dir, "x.fwbackup");
      writeFileSync(backup, "zip");
      const refused = harness({
        click: BACKUP_LABEL,
        backup,
        unpacked: { kind: "refused", message: "Vern: no project." },
      });
      expect(await chooseProject(input(refused))).toBeUndefined();
      expect(refused.warnings.at(-1)?.message).toBe("Vern: no project.");
      const cancelled = harness({ click: BACKUP_LABEL, backup, unpacked: { kind: "cancelled" } });
      expect(await chooseProject(input(cancelled))).toBeUndefined();
      expect(cancelled.warnings).toHaveLength(1);
      const none = harness({ click: BACKUP_LABEL });
      expect(await chooseProject(input(none))).toBeUndefined();
      expect(none.unpacked).toEqual([]);
    });

    it("an unpacked backup is a row marked from its backup, after the person's projects", async () => {
      const dir = tmp();
      const mine = touch(join(dir, "mine", "mine.fwdata"));
      const backups = tmp();
      const folder = join(backups, "P-abc");
      const copy = touch(join(folder, "P.fwdata"));
      writeFileSync(
        join(folder, ".vern-backup.json"),
        JSON.stringify({ file: "P.fwbackup", sha256: "abc", fwdata: "P.fwdata" }),
      );
      const h = harness({ pick: 1 });
      expect(await chooseProject(input(h, { configured: dir, backups }))).toBe(copy);
      expect(h.listed[0]?.map((p) => [p.path, p.backup])).toEqual([
        [mine, undefined],
        [copy, "P.fwbackup"],
      ]);
    });

    it("with only an unpacked backup, it is still offered with no warning", async () => {
      const backups = tmp();
      const folder = join(backups, "P-abc");
      const copy = touch(join(folder, "P.fwdata"));
      writeFileSync(
        join(folder, ".vern-backup.json"),
        JSON.stringify({ file: "P.fwbackup", sha256: "abc", fwdata: "P.fwdata" }),
      );
      const h = harness();
      expect(await chooseProject(input(h, { backups }))).toBe(copy);
      expect(h.warnings).toEqual([]);
    });
  });
});

describe("the list for adding another project (#607)", () => {
  it("is the same list without the projects already open, however their paths are spelled", async () => {
    const dir = tmp();
    touch(join(dir, "a", "a.fwdata"));
    touch(join(dir, "b", "b.fwdata"));
    const h = harness();
    await chooseProject(
      input(h, { configured: dir, exclude: [join(dir, "b", "..", "a", "a.fwdata")] }),
    );
    expect(h.listed[0]?.map((p) => p.name)).toEqual(["b"]);
  });
});

describe("a listed project that did not open (#607)", () => {
  it("has a row to open it again, wherever it is, once", async () => {
    const dir = tmp();
    const a = touch(join(dir, "a", "a.fwdata"));
    const elsewhere = join(tmp(), "gone.fwdata");
    const h = harness({ pick: 1 });
    const path = await chooseProject(input(h, { configured: dir, unopened: [a, elsewhere] }));
    expect(h.listed[0]?.map((p) => p.name)).toEqual(["a", "gone"]);
    expect(path).toBe(elsewhere);
  });
});
