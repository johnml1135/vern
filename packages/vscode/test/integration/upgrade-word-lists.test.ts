import * as assert from "node:assert";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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

    // With the warnings gone, the status bar's tooltip still leads to the file (#597).
    await vscode.commands.executeCommand("notifications.clearAll");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const link = /\(command:vern\.openRefusedFile\?([^)]*)\)/.exec(api.statusTooltip());
    assert.ok(link?.[1], `no Open File link in ${api.statusTooltip()}`);
    const [linked] = JSON.parse(decodeURIComponent(link[1])) as [string];
    await vscode.commands.executeCommand("vern.openRefusedFile", linked);
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, path);
    // And from the keyboard: the Command Palette offers it while a file is refused, and one file needs no pick (#602).
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.quickOpen", ">Vern: Open Refused");
    await takeScreenshot("keep-your-words-palette", { settleMs: 1000 });
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await until(
      () => vscode.window.activeTextEditor?.document.uri.fsPath === path,
      "the refused file, opened from the Command Palette",
    );
    seed("word-lists.ta.toml", list("ta", ""));
    await until(() => !api.statusText().includes("$(warning)"), "the fixed list clears the mark");
  });

  const list = (language: string, accepted: string, ignored = "") =>
    `format = "pangloss-word-lists/v2"\nlanguage = "${language}"\naccepted = [${accepted}]\nignored = [${ignored}]\n`;
  const REFUSED = /PanGloss did not take \.pangloss\/word-lists\.ta\.toml/;
  /** Made-up: the French span is in no grammar's language, so only the word lists can say what the word is. */
  const FRENCH = "brimolette";

  const until = async (ok: () => boolean, what: string) => {
    const deadline = Date.now() + 300_000;
    while (!ok()) {
      assert.ok(Date.now() < deadline, `timed out: ${what}`);
      await sleep(200);
    }
  };

  /** A serve started anew on the list as given, with the story checked so that it is up. */
  const startOn = async (text: string): Promise<string> => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("vern.closeProject");
    const path = seed("word-lists.ta.toml", text);
    await sleep(1000);
    await vscode.commands.executeCommand("notifications.clearAll");
    await pick();
    const story = await vscode.workspace.openTextDocument(
      vscode.Uri.file(join(manifest.workspace, manifest.story.file)),
    );
    await vscode.window.showTextDocument(story);
    await until(() => api.spellFindings(story.uri).length > 0, "the story is checked");
    return path;
  };

  test("with delayed autosave a list that stays refused is warned about once", async () => {
    const path = await startOn(list("ta", ""));
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    await vscode.window.showTextDocument(doc);
    const files = vscode.workspace.getConfiguration("files");
    await files.update("autoSaveDelay", 200, vscode.ConfigurationTarget.Global);
    await files.update("autoSave", "afterDelay", vscode.ConfigurationTarget.Global);
    /** One pause while typing: the whole text changes, and autosave writes it. */
    const type = async (text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(0, 0, doc.lineCount, 0), text);
      assert.ok(await vscode.workspace.applyEdit(edit));
      await until(() => !doc.isDirty, "autosave");
    };
    /** The log's latest refusal, with its time: the trace keeps only its last lines, so they cannot be counted. */
    const lastRefusal = () =>
      api
        .outputTrace()
        .filter((l) => l.includes("did not take the ta word lists"))
        .at(-1);
    try {
      await type(list("ta", '"ab'));
      await notice(REFUSED);
      await vscode.commands.executeCommand("notifications.clearAll");
      for (const half of ['"abc', '"abcd', '"abcde']) {
        const before = lastRefusal();
        await type(list("ta", half));
        await until(() => lastRefusal() !== before, "PanGloss refuses the new text");
      }
      await sleep(1000);
      assert.deepStrictEqual(await notices(REFUSED), [], "no second warning");
      assert.match(api.statusText(), /\$\(warning\)/, "the status bar still says it");
      await vscode.commands.executeCommand("notifications.hideList");
      await takeScreenshot("keep-your-words-status", { settleMs: 500 });
      // The same half-typed list, as the mark's hover tells it.
      await window.hover(".statusbar-item", "Vern:");
      await takeScreenshot("keep-your-words-tooltip", { settleMs: 1500 });
      await window.leave();

      await type(list("ta", '"abcde"'));
      await until(() => !api.statusText().includes("$(warning)"), "the list is taken");
      await type(list("ta", '"ab'));
      await notice(REFUSED);
    } finally {
      await files.update("autoSave", undefined, vscode.ConfigurationTarget.Global);
      await files.update("autoSaveDelay", undefined, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
  });

  test("the Words view keeps the words of the last list PanGloss took", async () => {
    const french = join(manifest.workspace, "stories", "french.fw.md");
    writeFileSync(french, `[${FRENCH}]{lang=fr}\n`);
    made.push(french);
    const path = await startOn(list("ta", "", `"${FRENCH}"`));
    const bucket = async (): Promise<string | undefined> => {
      await vscode.commands.executeCommand("vern.words.focus");
      await vscode.commands.executeCommand("vern.words.refresh");
      await sleep(1000);
      await until(
        () => api.wordsScans().settled && api.wordsView().status === "done",
        "the Words view",
      );
      return api
        .wordsView()
        .languages.flatMap((l) => l.groups)
        .find((g) => g.words.some((w) => w.word === FRENCH))?.key;
    };
    assert.strictEqual(await bucket(), "ignored");

    writeFileSync(path, list("ta", '"half'));
    await notice(REFUSED);
    assert.strictEqual(await bucket(), "ignored", "PanGloss keeps the last good list");
  });

  test("an import whose list PanGloss refuses says why and claims no import", async () => {
    const dics = join(manifest.workspace, "..", "fieldworks-words");
    mkdirSync(dics, { recursive: true });
    const dic = join(dics, "ta.dic");
    writeFileSync(dic, "1\nbrimolette\n");
    made.push(dic);
    const path = await startOn(list("sw", ""));
    await notice(REFUSED);
    await vscode.commands.executeCommand("notifications.clearAll");
    await setSetting("spell.fieldWorksWordLists", dics);
    try {
      await vscode.commands.executeCommand("vern.spell.importFieldWorksWords");
      assert.match(await notice(REFUSED), /no spelling source holds that language/);
      assert.match(readFileSync(path, "utf8"), /brimolette/, "the word is in the file");
      await sleep(1000);
      assert.deepStrictEqual(await notices(/imported \d+ new word/), []);
    } finally {
      await setSetting("spell.fieldWorksWordLists", "");
    }
  });

  test("a list two projects of one name refuse is told once, naming both by folder (#606)", async () => {
    // A second project with the sample's own name, in another folder.
    const copy = join(manifest.workspace, "..", "secondcopy");
    cpSync(dirname(manifest.project), copy, { recursive: true });
    const path = await startOn(list("sw", ""));
    // Cleared once only: `setSetting` waits for a change event, and clearing an empty list again fires none.
    let listed = true;
    try {
      await setSetting("grammarProjects", [join(copy, basename(manifest.project))]);
      await until(() => api.extraProjects().length === 1, "the second project is open");
      // Its PanGloss starts when something is asked of it.
      await vscode.commands.executeCommand("vern.showAnalysis", {
        word: manifest.wordList.misspelling,
        project: api.extraProjects()[0]?.cachedPath,
      });
      // The hover is markdown, which escapes punctuation: the folder's name has none.
      await until(
        () => api.statusTooltip().includes("secondcopy"),
        "the second grammar's refusal in the hover",
      ).catch((e) => {
        throw new Error(`${e.message}\n${api.statusTooltip()}\n${api.outputTrace().join("\n")}`);
      });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("notifications.clearAll");
      const story = vscode.Uri.file(join(manifest.workspace, manifest.story.file));
      await vscode.window.showTextDocument(story);
      await vscode.commands.executeCommand(
        "vern.spell.addWord",
        story,
        "ta",
        manifest.wordList.misspelling,
      );
      const both = /for .+ \(.+\) and .+ \(secondcopy\), so words in it may be marked/;
      await notice(both);
      assert.strictEqual((await notices(REFUSED)).length, 1, "one warning for both");
      await takeScreenshot("keep-your-words-two-refused", {
        theme: "both",
        keepNotifications: true,
        settleMs: 500,
      });
      await vscode.commands.executeCommand("notifications.clearAll");
      // One file, so nothing to choose.
      // Not awaited: a pick left open would hold the command until the test times out.
      void vscode.commands.executeCommand("vern.openRefusedFile");
      await until(
        () => vscode.window.activeTextEditor?.document.uri.fsPath === path,
        "the refused file, opened with nothing to pick",
      );

      await setSetting("grammarProjects", undefined);
      listed = false;
      await until(
        () => !api.statusTooltip().includes("secondcopy"),
        "the removed project leaves the hover at once",
      );
      assert.match(api.statusText(), /\$\(warning\)/, "the first grammar still refuses it");
    } finally {
      if (listed) await setSetting("grammarProjects", undefined);
    }
  });
});
