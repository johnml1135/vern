import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeZip } from "../test/fixtures/zip-fixture.ts";
import {
  DEFAULT_MAX_UNPACKED_BYTES,
  isInside,
  listBackupProjects,
  listUnpackedBackups,
  openBackup,
  removeBackups,
  sweepPartialBackups,
} from "./backup.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "vern-backup-"));
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );

function backup(dir: string, name = "My Project 2026-12-14.fwbackup") {
  return writeZip(join(dir, name), [
    { name: "My Project.fwdata", data: "<languageproject/>" },
    { name: "WritingSystemStore/" },
    { name: "WritingSystemStore/ta.ldml", data: "<ldml/>" },
    { name: "LinkedFiles/Pictures/" },
  ]);
}

describe("opening a FieldWorks backup (#307)", () => {
  it("unpacks a copy under a folder named by the backup and its content hash", async () => {
    const root = tmp();
    const file = backup(tmp());
    const r = await openBackup({ file, root });
    if (r.kind !== "opened") throw new Error(JSON.stringify(r));
    expect(r.reused).toBe(false);
    expect(r.fwdata).toBe(join(r.dir, "My Project.fwdata"));
    expect(readFileSync(r.fwdata, "utf8")).toBe("<languageproject/>");
    expect(existsSync(join(r.dir, "WritingSystemStore", "ta.ldml"))).toBe(true);
    expect(r.dir.startsWith(root)).toBe(true);
    expect(r.dir).toContain(sha(file).slice(0, 12));
    expect(readdirSync(root)).toHaveLength(1);
  });

  it("opening the same backup again reuses the folder and unpacks nothing", async () => {
    const root = tmp();
    const file = backup(tmp());
    const first = await openBackup({ file, root });
    const marker = join((first as { dir: string }).dir, "marker.txt");
    writeFileSync(marker, "kept");
    const second = await openBackup({ file, root });
    expect(second).toMatchObject({ kind: "opened", reused: true });
    expect((second as { dir: string }).dir).toBe((first as { dir: string }).dir);
    expect(existsSync(marker)).toBe(true);
  });

  it("a different backup of the same name is a different folder", async () => {
    const root = tmp();
    const a = backup(tmp());
    const other = tmp();
    const b = writeZip(join(other, "My Project 2026-12-14.fwbackup"), [
      { name: "My Project.fwdata", data: "<languageproject changed='1'/>" },
    ]);
    const ra = await openBackup({ file: a, root });
    const rb = await openBackup({ file: b, root });
    expect((ra as { dir: string }).dir).not.toBe((rb as { dir: string }).dir);
  });

  it("never changes the backup file or writes next to it", async () => {
    const root = tmp();
    const home = tmp();
    const file = backup(home);
    const before = sha(file);
    const listing = readdirSync(home);
    await openBackup({ file, root });
    expect(sha(file)).toBe(before);
    expect(readdirSync(home)).toEqual(listing);
  });

  it.each([
    ["a .. entry", "../evil.txt"],
    ["a nested .. entry", "a/../../evil.txt"],
    ["an absolute entry", "/tmp/vern-evil.txt"],
    ["a drive entry", "C:/vern-evil.txt"],
    ["a backslash entry", "..\\evil.txt"],
  ])("refuses %s and writes nothing outside the target", async (_label, bad) => {
    const base = tmp();
    const root = join(base, "root");
    mkdirSync(root);
    const file = writeZip(join(base, "bad.fwbackup"), [
      { name: "P.fwdata", data: "<x/>" },
      { name: bad, data: "evil" },
    ]);
    const before = walk(base).sort();
    const r = await openBackup({ file, root });
    expect(r.kind).toBe("refused");
    expect((r as { message: string }).message).toMatch(/unsafe/i);
    expect(walk(base).sort()).toEqual(before);
    expect(readdirSync(root)).toEqual([]);
    expect(existsSync("/tmp/vern-evil.txt")).toBe(false);
  });

  it("refuses a symbolic link entry", async () => {
    const root = tmp();
    const file = writeZip(join(tmp(), "link.fwbackup"), [
      { name: "P.fwdata", data: "<x/>" },
      { name: "link", data: "/etc/passwd", symlink: true },
    ]);
    const r = await openBackup({ file, root });
    expect(r.kind).toBe("refused");
    expect(readdirSync(root)).toEqual([]);
  });

  it("a zip with no .fwdata says so in plain words and leaves nothing behind", async () => {
    const root = tmp();
    const file = writeZip(join(tmp(), "empty.fwbackup"), [{ name: "notes.txt", data: "hi" }]);
    const r = await openBackup({ file, root });
    expect(r).toEqual({
      kind: "refused",
      message:
        'Vern: "empty.fwbackup" holds no .fwdata project file, so it is not a FieldWorks backup.',
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it("a file that is not a zip is said so", async () => {
    const root = tmp();
    const file = join(tmp(), "x.fwbackup");
    writeFileSync(file, "not a zip at all, just text");
    const r = await openBackup({ file, root });
    expect(r.kind).toBe("refused");
    expect((r as { message: string }).message).toContain("not a FieldWorks backup");
    expect(readdirSync(root)).toEqual([]);
  });

  it("lists unpacked backups as rows marked with the backup's file name", async () => {
    const root = tmp();
    const file = backup(tmp());
    const r = await openBackup({ file, root });
    const rows = await listBackupProjects(root);
    expect(rows).toEqual([
      {
        name: "My Project",
        path: (r as { fwdata: string }).fwdata,
        backup: "My Project 2026-12-14.fwbackup",
      },
    ]);
    expect(await listBackupProjects(join(root, "missing"))).toEqual([]);
  });

  it("a large backup reports progress and cancelling leaves nothing behind", async () => {
    const root = tmp();
    const pad = Buffer.alloc(1024 * 1024, 7);
    const entries = [{ name: "Big.fwdata", data: "<x/>" }];
    for (let i = 0; i < 50; i++)
      entries.push({ name: `LinkedFiles/pad${i}.bin`, data: pad } as never);
    const file = writeZip(join(tmp(), "big.fwbackup"), entries);
    const seen: number[] = [];
    const done = await openBackup({ file, root, onProgress: (n) => void seen.push(n) });
    expect(done.kind).toBe("opened");
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.at(-1)).toBeGreaterThanOrEqual(50 * 1024 * 1024);

    const root2 = tmp();
    const abort = new AbortController();
    const r = await openBackup({
      file,
      root: root2,
      signal: abort.signal,
      onProgress: (n) => {
        if (n > 5 * 1024 * 1024) abort.abort();
      },
    });
    expect(r.kind).toBe("cancelled");
    expect(readdirSync(root2)).toEqual([]);
  });

  describe("caps (a zip bomb, too many entries, a full disk)", () => {
    const MB = 1024 * 1024;
    // 150 MB of zeros deflates to about 150 KB: a real bomb, built here and never committed.
    const bomb = () =>
      writeZip(join(tmp(), "bomb.fwbackup"), [
        { name: "P.fwdata", data: "<x/>" },
        { name: "LinkedFiles/zeros.bin", data: Buffer.alloc(150 * MB), deflate: true },
      ]);

    it("refuses a backup that would unpack past the size cap, before writing anything", async () => {
      const root = tmp();
      const file = bomb();
      expect(statSync(file).size).toBeLessThan(MB);
      const r = await openBackup({ file, root, maxBytes: 64 * MB });
      expect(r.kind).toBe("refused");
      expect((r as { message: string }).message).toMatch(
        /would unpack to about 150 MB.*limit of 64 MB/,
      );
      expect(readdirSync(root)).toEqual([]);
    });

    it("the default cap is generous: 4 GB", async () => {
      const root = tmp();
      const r = await openBackup({ file: backup(tmp()), root });
      expect(r.kind).toBe("opened");
      expect(DEFAULT_MAX_UNPACKED_BYTES).toBe(4 * 1024 * MB);
    });

    it("refuses a backup with too many entries", async () => {
      const root = tmp();
      const file = writeZip(join(tmp(), "many.fwbackup"), [
        { name: "P.fwdata", data: "<x/>" },
        ...Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.txt`, data: "x" })),
      ]);
      const r = await openBackup({ file, root, maxEntries: 20 });
      expect(r.kind).toBe("refused");
      expect((r as { message: string }).message).toMatch(/31 entries.*limit of 20/);
      expect(readdirSync(root)).toEqual([]);
    });

    it("refuses when the disk has too little free space", async () => {
      const root = tmp();
      const r = await openBackup({ file: backup(tmp()), root, freeBytes: async () => 1000 });
      expect(r.kind).toBe("refused");
      expect((r as { message: string }).message).toMatch(/free space/);
      expect(readdirSync(root)).toEqual([]);
    });
  });
});

describe("removing unpacked backups and sweeping orphan partial folders (#312)", () => {
  async function two() {
    const root = tmp();
    const a = (await openBackup({ file: backup(tmp(), "Alpha 1.fwbackup"), root })) as {
      dir: string;
      fwdata: string;
    };
    const b = (await openBackup({ file: backup(tmp(), "Beta 2.fwbackup"), root })) as {
      dir: string;
      fwdata: string;
    };
    return { root, a, b };
  }

  it("lists each copy with its size and last use, the most recently used first", async () => {
    const { root, a, b } = await two();
    utimesSync(join(a.dir, ".vern-backup.json"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const rows = await listUnpackedBackups(root);
    expect(rows.map((r) => r.file)).toEqual(["Beta 2.fwbackup", "Alpha 1.fwbackup"]);
    expect(rows[0]?.bytes).toBeGreaterThan("<languageproject/>".length);
    expect(rows[1]?.lastUsed.getFullYear()).toBe(2020);
    expect(rows[0]?.fwdata).toBe(b.fwdata);
  });

  it("opening a copy again counts as using it", async () => {
    const root = tmp();
    const file = backup(tmp());
    const first = (await openBackup({ file, root })) as { dir: string };
    utimesSync(join(first.dir, ".vern-backup.json"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    await openBackup({ file, root });
    const [row] = await listUnpackedBackups(root);
    expect(row?.lastUsed.getFullYear()).toBeGreaterThan(2020);
  });

  it("removes the chosen copies and leaves the others, and never the one in use", async () => {
    const { root, a, b } = await two();
    const r = await removeBackups(root, [basename(a.dir), basename(b.dir)], [b.fwdata]);
    expect(r.removed).toEqual([basename(a.dir)]);
    expect(r.kept).toEqual([
      { name: basename(b.dir), reason: "it is the project that is open now" },
    ]);
    expect(existsSync(a.dir)).toBe(false);
    expect(existsSync(b.fwdata)).toBe(true);
    expect((await listBackupProjects(root)).map((p) => p.backup)).toEqual(["Beta 2.fwbackup"]);
  });

  it("never deletes anything outside the backups folder, whatever the name says", async () => {
    const outer = tmp();
    const root = join(outer, "backups");
    mkdirSync(root);
    const victim = join(outer, "precious");
    mkdirSync(victim);
    writeFileSync(join(victim, "keep.txt"), "mine");
    writeFileSync(join(outer, "sibling.txt"), "mine");
    const copy = (await openBackup({ file: backup(tmp()), root })) as { dir: string };
    // A link inside the backups folder that points out of it, and a folder whose name only looks like a sibling.
    symlinkSync(victim, join(root, "linked"), "dir");
    mkdirSync(join(outer, "backups-evil"));
    const names = [
      "..",
      ".",
      "",
      "../precious",
      join("..", "backups-evil"),
      join(root, "..", "precious"),
      victim,
      "linked",
      "nope",
      "sub/dir",
    ];
    const r = await removeBackups(root, names);
    expect(r.removed).toEqual([]);
    expect(r.kept.map((k) => k.name)).toEqual(names);
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("mine");
    expect(existsSync(join(outer, "sibling.txt"))).toBe(true);
    expect(existsSync(join(outer, "backups-evil"))).toBe(true);
    expect(existsSync(copy.dir)).toBe(true);
    // A folder in the backups folder that is not a finished copy (no manifest) is not Vern's to delete either.
    mkdirSync(join(root, "someone-elses"));
    expect((await removeBackups(root, ["someone-elses"])).removed).toEqual([]);
    expect(existsSync(join(root, "someone-elses"))).toBe(true);
  });

  it("sweeps orphan .partial-* folders, keeping fresh ones, finished copies and other folders", async () => {
    const root = tmp();
    const copy = (await openBackup({ file: backup(tmp()), root })) as { dir: string };
    const old = join(root, "Crashed-abc123def456.partial-1a2b3c4d");
    const fresh = join(root, "Busy-abc123def456.partial-5e6f7a8b");
    const other = join(root, "notes.partial-zz");
    for (const d of [old, fresh, other]) {
      mkdirSync(join(d, "inner"), { recursive: true });
      writeFileSync(join(d, "inner", "x"), "x");
    }
    const longAgo = new Date(Date.now() - 2 * 3600_000);
    for (const p of [join(old, "inner", "x"), join(old, "inner"), old])
      utimesSync(p, longAgo, longAgo);
    expect(await sweepPartialBackups(root)).toEqual(["Crashed-abc123def456.partial-1a2b3c4d"]);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(copy.dir)).toBe(true);
    // With no age guard a fresh one goes too; a missing root is nothing to sweep.
    expect(await sweepPartialBackups(root, 0)).toEqual(["Busy-abc123def456.partial-5e6f7a8b"]);
    expect(await sweepPartialBackups(join(root, "missing"))).toEqual([]);
  });

  it("compares the open project's path normalised: a drive-letter case mismatch still counts as inside (Windows)", async () => {
    expect(
      await isInside("c:\\Users\\a\\backups\\x-1\\p.fwdata", "C:\\Users\\a\\Backups\\x-1", "win32"),
    ).toBe(true);
    expect(
      await isInside(
        "C:\\Users\\a\\backups\\x-10\\p.fwdata",
        "c:\\users\\a\\backups\\x-1",
        "win32",
      ),
    ).toBe(false);
    // On Linux case matters, and a link to the copy counts as the copy.
    expect(await isInside("/a/B/p.fwdata", "/a/b", "linux")).toBe(false);
    const { root, a } = await two();
    const link = join(tmp(), "link");
    symlinkSync(a.dir, link, "dir");
    expect(await isInside(join(link, "My Project.fwdata"), a.dir)).toBe(true);
    const r = await removeBackups(root, [basename(a.dir)], [join(link, "My Project.fwdata")]);
    expect(r.removed).toEqual([]);
    expect(existsSync(a.dir)).toBe(true);
    // removeBackups with a faked Windows platform and a mismatched drive-letter case keeps the copy.
    const win = await removeBackups(root, [basename(a.dir)], [a.fwdata.toUpperCase()], "win32");
    expect(win.removed).toEqual([]);
  });

  it("does not sweep a partial folder that is being written deep inside, whatever its own time says", async () => {
    const root = tmp();
    const partial = join(root, "Slow-abc123def456.partial-1a2b3c4d");
    mkdirSync(join(partial, "LinkedFiles", "Pictures"), { recursive: true });
    writeFileSync(join(partial, "LinkedFiles", "Pictures", "big.bin"), "x");
    const old = new Date(Date.now() - 3 * 3600_000);
    for (const d of [
      partial,
      join(partial, "LinkedFiles"),
      join(partial, "LinkedFiles", "Pictures"),
    ])
      utimesSync(d, old, old);
    // The file inside was written a minute ago (a slow unpack): the folder is live.
    expect(await sweepPartialBackups(root)).toEqual([]);
    expect(existsSync(partial)).toBe(true);
    utimesSync(join(partial, "LinkedFiles", "Pictures", "big.bin"), old, old);
    expect(await sweepPartialBackups(root)).toEqual(["Slow-abc123def456.partial-1a2b3c4d"]);
  });
});
