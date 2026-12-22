import * as assert from "node:assert";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { setSetting } from "../suite/settings.ts";
import { Workbench } from "./cdp.ts";

// What a person who had 0.4.0 word lists sees, on the tam sample: the one-time notice, its button, and the warning
// when PanGloss refuses a word list.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;

const MESSAGE = ".notification-list-item-message";
const BUTTON = ".notification-list-item-buttons-container .monaco-button";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

suite("vern word lists from 0.4.0 on the tam sample", () => {
  let api: VernApi;
  let window: Workbench;
  let manifest: {
    workspace: string;
    project: string;
    story: { file: string };
    wordList: { misspelling: string };
  };
  let lists: string;
  const made: string[] = [];
  const seed = (name: string, text: string) => {
    mkdirSync(lists, { recursive: true });
    const path = join(lists, name);
    writeFileSync(path, text);
    made.push(path);
    return path;
  };

  /** The messages in the notification centre that match; the centre is opened so a toast that left is still read. */
  const notices = async (pattern: RegExp): Promise<string[]> => {
    await vscode.commands.executeCommand("notifications.showList");
    await sleep(500);
    return (await window.texts(MESSAGE)).filter((t) => pattern.test(t));
  };
  const notice = async (pattern: RegExp): Promise<string> => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const [first] = await notices(pattern);
      if (first) return first;
      assert.ok(Date.now() < deadline, `no notification matching ${pattern}`);
      await sleep(500);
    }
  };
  const pick = async () => {
    await vscode.commands.executeCommand("vern.pickProject", { path: manifest.project });
    assert.ok(api.getIndex(), "the sample project index is open");
  };

  suiteSetup(async function () {
    if (!manifestPath || !bin) {
      if (process.env.CI) assert.fail("VERN_INTEGRATION_MANIFEST and PANGLOSS_BIN are not set");
      return this.skip();
    }
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    lists = join(manifest.workspace, ".pangloss");
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await setSetting("pangloss.path", bin);
    window = await Workbench.connect(Number(process.env.VERN_INTEGRATION_CDP_PORT));
  });

  suiteTeardown(async () => {
    for (const path of made) rmSync(path, { force: true });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    window?.close();
  });

  test("a folder with a 0.4.0 list is told once, and the button opens the steps", async () => {
    seed("words.ta.txt", `${manifest.wordList.misspelling}\n`);
    await pick();
    const told = /no longer uses the word lists from version 0\.4\.0/;
    const message = await notice(told);
    assert.match(message, /\/\.pangloss \(words\.ta\.txt\), so those words are marked again/);
    await takeScreenshot("keep-your-words-notice", { keepNotifications: true, settleMs: 500 });
    await window.click(BUTTON, "Show how to keep them");
    const preview = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .map((tab) => tab.input)
        .find(
          (input) =>
            input instanceof vscode.TabInputCustom && /changelog\.md$/i.test(input.uri.path),
        );
    for (let i = 0; i < 100 && !preview(); i++) await sleep(100);
    assert.ok(preview(), "the release notes are open in a preview");
    await takeScreenshot("keep-your-words-steps", { settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // The project closed and chosen again runs the same check a new window does.
    await vscode.commands.executeCommand("vern.closeProject");
    await vscode.commands.executeCommand("notifications.clearAll");
    await pick();
    await sleep(3000);
    assert.deepStrictEqual(await notices(told), []);
    await vscode.commands.executeCommand("notifications.clearAll");
  });

  test("a list PanGloss refuses is shown with its reason, and This word is fine does not claim success", async () => {
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(join(manifest.workspace, manifest.story.file)),
    );
    await vscode.window.showTextDocument(doc);
    const marked = () => api.spellFindings(doc.uri).map((f) => f.word);
    for (let i = 0; i < 600 && marked().length === 0; i++) await sleep(200);
    assert.deepStrictEqual(marked(), [manifest.wordList.misspelling]);

    // Vern reads this file; PanGloss refuses it, because the sample's grammar does not check `sw`.
    const path = seed(
      "word-lists.ta.toml",
      'format = "pangloss-word-lists/v2"\nlanguage = "sw"\naccepted = []\nignored = []\n',
    );
    const refused = /PanGloss did not take \.pangloss\/word-lists\.ta\.toml/;
    assert.match(await notice(refused), /no spelling source holds that language/);
    await takeScreenshot("keep-your-words-refused", { keepNotifications: true, settleMs: 500 });
    await window.click(BUTTON, "Open File");
    for (let i = 0; i < 100 && vscode.window.activeTextEditor?.document.uri.fsPath !== path; i++)
      await sleep(100);
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, path);
    await vscode.commands.executeCommand("notifications.clearAll");

    await vscode.commands.executeCommand(
      "vern.spell.addWord",
      doc.uri,
      "ta",
      manifest.wordList.misspelling,
    );
    await notice(refused);
    assert.ok(existsSync(path));
    assert.deepStrictEqual(marked(), [manifest.wordList.misspelling], "the word stays marked");
  });
});
