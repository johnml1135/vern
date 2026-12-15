import * as assert from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import { takeScreenshot } from "../suite/screenshot.ts";

// #264: a Guide of about 5 MB opens in the live editor, its checks arrive from the worker, and the picture for
// docs/walkthroughs/live-guide-large.md is taken (CI uploads it in the `screens` artifact, light and dark).
// The text is the three public guides repeated as records, each copy with its own record path.
// dist/test-integration/live-large.test.cjs -> repo root
const guides = resolve(__dirname, "../../../..", "packages/fwmd/test/guides");

suite("vern large Guide in the live editor", () => {
  test("a Guide of about 5 MB opens, is checked in the worker and is shown", async function () {
    this.timeout(300_000);
    const parts = ["export-small.fw.md", "mixed-scripts.fw.md", "phonology.fw.md"].map((f) =>
      readFileSync(join(guides, f), "utf8"),
    );
    const chunks: string[] = [];
    let size = 0;
    for (let i = 0; size < 5_000_000; i++) {
      const part = (parts[i % parts.length] ?? "").replace(
        /record: "[^"]*"/g,
        `record: "/lists/GDR/GDR-${i}"`,
      );
      chunks.push(part);
      size += part.length + 1;
    }
    const file = join(mkdtempSync(join(tmpdir(), "vern-large-")), "large.fw.md");
    writeFileSync(file, chunks.join("\n"));
    const uri = vscode.Uri.file(file);
    const diagnosed = new Promise<void>((resolveDiag, reject) => {
      const t = setTimeout(() => reject(new Error("no diagnostics for the 5 MB Guide")), 120_000);
      const sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (!e.uris.some((u) => u.toString() === uri.toString())) return;
        clearTimeout(t);
        sub.dispose();
        resolveDiag();
      });
    });
    await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
    await diagnosed;
    await new Promise((r) => setTimeout(r, 4000));
    const shown = vscode.languages.getDiagnostics(uri).filter((d) => d.source === "fwmd");
    assert.ok(shown.length <= 2_001, `the Guide's findings are capped, got ${shown.length}`);
    await takeScreenshot("live-guide-large", { theme: "both", settleMs: 1500 });
  });
});
