import * as assert from "node:assert";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { type FixtureEntry, writeZip } from "../fixtures/zip-fixture.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { setSetting } from "../suite/settings.ts";

// #307: "Open a FieldWorks backup..." on the public tam sample (vern-sample.pin.json) and the pinned PanGloss. The
// file dialogs cannot be driven, so `vern.pickProject { backup }` runs the same unpack the picker row runs.
const bin = process.env.PANGLOSS_BIN;
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const walk = (dir: string, base = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), `${base}${e.name}/`) : [`${base}${e.name}`],
  );

suite("vern backup on the tam sample", () => {
  test("a .fwbackup of the tam sample opens once, is reused, and a known word is analysed on the tam sample", async function () {
    if (!bin) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    const sample = await ensureTamSample(mkdtempSync(join(tmpdir(), "vern-tam-backup-")));
    const projectDir = dirname(sample.project);
    const entries: FixtureEntry[] = walk(projectDir).map((name) => ({
      name,
      data: readFileSync(join(projectDir, name)),
    }));
    const keep = mkdtempSync(join(tmpdir(), "vern-fwbackup-"));
    const backup = writeZip(join(keep, "tam 2026-12-14 1200.fwbackup"), entries);
    const before = sha(backup);
    const kept = readdirSync(keep);

    const opened = await vscode.commands.executeCommand<string>("vern.pickProject", { backup });
    assert.ok(opened, "the backup opened");
    assert.ok(opened.startsWith(join(api.globalStorage, "backups")), opened);
    assert.strictEqual(api.getProject(), opened);
    assert.ok(
      existsSync(join(dirname(opened), "WritingSystemStore")),
      "the writing systems came too",
    );

    // The same backup again: the same folder, nothing unpacked twice.
    const unpackedAt = statSync(opened).mtimeMs;
    const again = await vscode.commands.executeCommand<string>("vern.pickProject", { backup });
    assert.strictEqual(again, opened);
    assert.strictEqual(statSync(opened).mtimeMs, unpackedAt);
    assert.strictEqual(sha(backup), before, "the backup file is unchanged");
    assert.deepStrictEqual(readdirSync(keep), kept, "nothing is written next to the backup");

    // The copy is a row of the picker, marked as from the backup.
    const row = (await api.projectChoices()).find((p) => p.path === opened);
    assert.strictEqual(row?.backup, "tam 2026-12-14 1200.fwbackup");

    // A word of the grammar is analysed from the unpacked copy.
    const ix = api.getIndex();
    assert.ok(ix, "the unpacked project is indexed");
    const stems = [
      ...new Set(
        ix
          .entryIds()
          .flatMap((id) => Object.values(ix.entry(id)?.lexemeForm ?? {}))
          .filter((f) => /^[஀-௿]+$/.test(f)),
      ),
    ].slice(0, 40);
    const endings = ["கிறான்", "கிறார்கள்", "ான்", "ார்கள்", "த", "ினான்", "வான்", "ுகிறேன்", "ும்", "ாள்"];
    let word: string | undefined;
    outer: for (const s of stems) {
      for (const e of endings) {
        await vscode.commands.executeCommand("vern.showAnalysis", { word: s + e });
        if (api.lastAnalysis()?.status === "ok" && api.lastAnalysis()?.analyses.length) {
          word = s + e;
          break outer;
        }
      }
    }
    assert.ok(word, "a tam word of the unpacked backup is analysed");

    // #312: a second backup (a newer one of the same project) is a second copy; Remove keeps the one that is open,
    // removes the other, and refuses a name that points out of Vern's backups folder.
    const newer = writeZip(join(keep, "tam 2026-12-15 0900.fwbackup"), [
      ...entries,
      { name: "newer.txt", data: "x" },
    ]);
    const second = await vscode.commands.executeCommand<string>("vern.pickProject", {
      backup: newer,
    });
    assert.ok(second && second !== opened, "the newer backup is a second copy");
    const folder = (p: string) =>
      p.slice(join(api.globalStorage, "backups").length + 1).split(/[\\/]/)[0] ?? "";
    const outside = join(api.globalStorage, "must-survive.txt");
    writeFileSync(outside, "mine");
    // The picture of the list the command shows (no path in it: the file name, size and date).
    const listing = vscode.commands.executeCommand("vern.removeBackups");
    await new Promise((r) => setTimeout(r, 2000));
    await takeScreenshot("backup-remove-list", { theme: "both", settleMs: 1500 });
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await listing;
    type Removed = { removed: string[]; kept: { name: string; reason: string }[] };
    const result = await vscode.commands.executeCommand<Removed>("vern.removeBackups", {
      names: [folder(opened), folder(second), "../must-survive.txt"],
    });
    assert.deepStrictEqual(result.removed, [folder(opened)]);
    assert.deepStrictEqual(
      result.kept.map((k) => k.name),
      [folder(second), "../must-survive.txt"],
    );
    assert.ok(!existsSync(dirname(opened)) || !existsSync(opened), "the older copy is gone");
    assert.ok(existsSync(second), "the open project's copy stays");
    assert.strictEqual(readFileSync(outside, "utf8"), "mine");
    assert.ok(existsSync(backup), "the backup files are untouched");
  });

  test("an unsafe backup is refused with nothing written, and a backup with no project says so, on the tam sample host", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const base = mkdtempSync(join(tmpdir(), "vern-fwbackup-bad-"));
    mkdirSync(join(base, "in"));
    const evil = writeZip(join(base, "in", "evil.fwbackup"), [
      { name: "P.fwdata", data: "<x/>" },
      { name: "../escaped.txt", data: "x" },
    ]);
    const stored = () =>
      existsSync(join(api.globalStorage, "backups"))
        ? readdirSync(join(api.globalStorage, "backups")).length
        : 0;
    const before = stored();
    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { backup: evil }),
      undefined,
    );
    assert.strictEqual(existsSync(join(base, "escaped.txt")), false);
    assert.strictEqual(stored(), before);
    const none = writeZip(join(base, "in", "none.fwbackup"), [{ name: "a.txt", data: "x" }]);
    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { backup: none }),
      undefined,
    );
  });

  test("a large backup (50 MB of pictures) unpacks through the command and a rerun reuses it, on the tam sample host", async function () {
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const sample = await ensureTamSample(mkdtempSync(join(tmpdir(), "vern-tam-big-backup-")));
    const pad = Buffer.alloc(1024 * 1024, 9);
    const entries: FixtureEntry[] = [
      { name: "tam.fwdata", data: readFileSync(sample.project) },
      ...Array.from({ length: 50 }, (_, i) => ({
        name: `LinkedFiles/Pictures/p${i}.bin`,
        data: pad,
      })),
    ];
    const backup = writeZip(
      join(mkdtempSync(join(tmpdir(), "vern-fwbackup-big-")), "big.fwbackup"),
      entries,
    );
    const opened = await vscode.commands.executeCommand<string>("vern.pickProject", { backup });
    assert.ok(opened);
    assert.ok(
      statSync(join(dirname(opened), "LinkedFiles", "Pictures", "p49.bin")).size === pad.length,
    );
    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { backup }),
      opened,
    );
  });
});
