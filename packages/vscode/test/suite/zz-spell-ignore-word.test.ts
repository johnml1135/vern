import * as assert from "node:assert";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// "Ignore word" in a real window: the word's squiggles go and PanGloss is asked for nothing again, including after the
// watcher sees Vern's own append to the list file (it compares the file with the words held and finds nothing new).
// Runs only in the `live` job. A proxy between the extension and the real PanGloss counts the `check` requests.
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(50);
  assert.ok(cond(), `timed out waiting for ${what}`);
}

const PROXY = `
const { spawn } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const [log, real, ...args] = process.argv.slice(2);
if (args.includes("--describe")) {
  spawn(real, args, { stdio: "inherit" }).on("exit", (c) => process.exit(c ?? 1));
} else {
  const child = spawn(real, args, { stdio: ["pipe", "inherit", "inherit"] });
  let rest = "";
  process.stdin.on("data", (d) => {
    rest += d;
    const lines = rest.split("\\n");
    rest = lines.pop() ?? "";
    for (const l of lines) {
      try {
        if (JSON.parse(l).op === "check") appendFileSync(log, "check " + Date.now() + " " + (JSON.parse(l).checks || []).length + "\\n");
      } catch {}
    }
    child.stdin.write(d);
  });
  process.stdin.on("end", () => child.stdin.end());
  child.on("exit", (c) => process.exit(c ?? 0));
}
`;

suite("vern Ignore word in a real window", () => {
  test("removes the word's squiggles and sends PanGloss no check, also after the list file's change event, on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(240_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-ignore-word-"));
    const log = join(dir, "checks.log");
    writeFileSync(log, "");
    writeFileSync(join(dir, "proxy.cjs"), PROXY);
    const proxy = join(dir, "pangloss");
    writeFileSync(
      proxy,
      `#!/bin/sh\nexec "${process.execPath}" "${join(dir, "proxy.cjs")}" "${log}" "${bin}" "$@"\n`,
    );
    chmodSync(proxy, 0o755);
    const checks = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;

    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(folder, "the test workspace folder");
    const file = join(folder, "ignore-word-test.fw.md");
    const lists = join(folder, ".pangloss");
    const sections = ['---\nfwmd: 1\nanalysis: "fr"\nvernacular: "en"\n---\n\n# Ignore word\n'];
    for (let i = 1; i <= 300; i++)
      sections.push(`## Words ${i}\n`, `The form [taga]{.v} and [tada]{.v} and [ga]{.v}.`, "");
    writeFileSync(file, sections.join("\n"));
    try {
      await setSetting("pangloss.path", proxy);
      await vscode.commands.executeCommand("vern.pickProject", { path: witness });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const uri = vscode.Uri.file(file);
      await vscode.window.showTextDocument(uri, { preview: false });
      await until(() => api.spellFindings(uri).length === 300, "300 findings of tada", 200_000);
      const before = api.spellFindings(uri);
      assert.ok(before.every((f) => f.word === "tada"));
      // Quiet first: the counts below start once PanGloss has been asked nothing for 3 s.
      for (let last = -1; last !== checks(); await sleep(3000)) last = checks();
      const asked = checks();
      const clickAt = Date.now();
      assert.ok(asked > 0, "the check was asked");

      await vscode.commands.executeCommand("vern.spell.ignoreWord", uri, before[0]?.lang, "tada");
      await until(() => api.spellFindings(uri).length === 0, "the squiggles to go", 10_000);
      // The watcher sees Vern's own append a moment later; a full recheck would send the document again.
      await sleep(6000);
      assert.strictEqual(api.spellFindings(uri).length, 0);
      const timeline = readFileSync(log, "utf8").split("\n").filter(Boolean).slice(asked);
      console.log(
        `checks after the click (ms after, words): ${timeline.map((t) => `${Number(t.split(" ")[1]) - clickAt}/${t.split(" ")[2]}`).join(" ")}`,
      );
      assert.strictEqual(checks(), asked, `check requests after Ignore word: ${checks() - asked}`);
      console.log(
        `METRIC ignore-word ${JSON.stringify({ checksBefore: asked, checksAfter: checks() })}`,
      );
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(file, { force: true });
      // Gone from VS Code too (an open-document list and the file index), so Search reads the workspace as found.
      await until(
        () => !vscode.workspace.textDocuments.some((d) => d.uri.fsPath === file),
        "the document to be released",
        20_000,
      );
      for (let i = 0; i < 100; i++) {
        if ((await vscode.workspace.findFiles("ignore-word-test.fw.md")).length === 0) break;
        await sleep(100);
      }
      // The last suite file: the workspace files that Search reads are left as they were found.
      rmSync(join(lists, "ignore.en.txt"), { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
