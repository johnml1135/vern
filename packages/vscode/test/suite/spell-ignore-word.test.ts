import * as assert from "node:assert";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// "Ignore word" in a real window: the word is written to `.pangloss/word-lists.<language>.toml`, sent to PanGloss
// (`wordLists`), and the new `inputsStamp` makes Vern check again (PanGloss's verdict cache is warm, so it is quick, and the
// old squiggles stay until the answers arrive); then the squiggles are gone.
// Runs only in the `live` job. A proxy between the extension and the real PanGloss logs the `check` and `wordLists` requests.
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
        const req = JSON.parse(l);
        if (req.op === "check") appendFileSync(log, "check " + Date.now() + " " + (req.checks || []).length + "\\n");
        if (req.op === "wordLists") appendFileSync(log, "wordLists " + Date.now() + " 0\\n");
      } catch {}
    }
    child.stdin.write(d);
  });
  process.stdin.on("end", () => child.stdin.end());
  child.on("exit", (c) => process.exit(c ?? 0));
}
`;

suite("vern Ignore word in a real window", () => {
  test("removes the word's squiggles through PanGloss's wordLists and the check that follows its new inputsStamp, on the witness", async function () {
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
    const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const checks = () => lines().filter((l) => l.startsWith("check ")).length;
    const listsSent = () => lines().filter((l) => l.startsWith("wordLists ")).length;

    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(folder, "the test workspace folder");
    const file = join(folder, "out", "ignore-word-test.fw.md");
    const lists = join(folder, ".pangloss");
    const sections = ['---\nfwmd: 1\nanalysis: "fr"\nvernacular: "en"\n---\n\n# Ignore word\n'];
    for (let i = 1; i <= 300; i++)
      sections.push(`## Words ${i}\n`, `The form [taga]{.v} and [tada]{.v} and [ga]{.v}.`, "");
    mkdirSync(join(folder, "out"), { recursive: true });
    writeFileSync(file, sections.join("\n"));
    let before: string | undefined;
    try {
      before = vscode.workspace
        .getConfiguration("vern")
        .inspect<string>("pangloss.path")?.globalValue;
      await setSetting("pangloss.path", proxy);
      await vscode.commands.executeCommand("vern.pickProject", { path: witness });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const uri = vscode.Uri.file(file);
      await vscode.window.showTextDocument(uri, { preview: false });
      await until(() => api.spellFindings(uri).length === 300, "300 findings of tada", 200_000);
      const found = api.spellFindings(uri);
      assert.ok(found.every((f) => f.word === "tada"));
      // Quiet first: the counts below start once PanGloss has been asked nothing for 3 s.
      for (let last = -1; last !== checks(); await sleep(3000)) last = checks();
      const asked = checks();
      const clickAt = Date.now();
      assert.ok(asked > 0, "the check was asked");

      // A watcher of the test's own on the same files: it tells when the change event has reached the extension host.
      let events = 0;
      const mine = vscode.workspace.createFileSystemWatcher("**/.pangloss/word-lists.*.toml");
      mine.onDidChange(() => events++);
      mine.onDidCreate(() => events++);
      try {
        await vscode.commands.executeCommand("vern.spell.ignoreWord", uri, found[0]?.lang, "tada");
        await until(() => api.spellFindings(uri).length === 0, "the squiggles to go", 60_000);
        await until(() => events > 0, "the list file's change event", 60_000);
        // Vern's own handler of that event is asynchronous: give it a moment to act on it.
        await sleep(1500);
      } finally {
        mine.dispose();
      }
      assert.strictEqual(api.spellFindings(uri).length, 0);
      assert.ok(listsSent() >= 1, "the word list was sent to PanGloss (wordLists)");
      const timeline = lines()
        .filter((l) => l.startsWith("check "))
        .slice(asked);
      console.log(
        `checks after the click (ms after, words): ${timeline.map((t) => `${Number(t.split(" ")[1]) - clickAt}/${t.split(" ")[2]}`).join(" ")}`,
      );
      console.log(
        `METRIC ignore-word ${JSON.stringify({ checksBefore: asked, checksAfter: checks(), listsSent: listsSent() })}`,
      );
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(join(folder, "out"), { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
      // The list file the click wrote is not tracked: the workspace guard (#269) wants the workspace as found.
      if (existsSync(lists))
        for (const f of readdirSync(lists).filter((n) => /^word-lists\..+\.toml$/.test(n)))
          rmSync(join(lists, f), { force: true });
      // The test's PanGloss proxy must not outlive it.
      await setSetting("pangloss.path", before);
    }
  });
});
