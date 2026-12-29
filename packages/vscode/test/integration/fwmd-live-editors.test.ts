import * as assert from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { quietWindow, setSetting } from "../suite/settings.ts";
import { RichWindow } from "./cdp.ts";

// #569: vern follows the caret and the visible text in FieldWorks Markdown's Rich Text Editor, with the real pair on
// the public tam sample, at the FWMD commit pinned in fwmd.pin.json.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;
const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT ?? 0);

interface LiveEditor {
  document: vscode.TextDocument;
  documentVersion: number;
  selection: vscode.Selection;
  visibleRanges: readonly vscode.Range[];
}
interface FwmdApi {
  getActiveLiveEditor(): LiveEditor | undefined;
  revealRange(uri: vscode.Uri, range: vscode.Range): Promise<boolean>;
}

/** Not a word of any grammar, so every one is a finding. */
const UNKNOWN = "ழொழொ";
const TYPED = "ழோழோ";
const PARAGRAPHS = 130;
const PER_PARAGRAPH = 9;
const KNOWN_LINE = 6;
/** A misspelling PanGloss has a suggestion for (scripts/integration-fixture.mjs). */
const MISSPELLING = "செல்வா";
const MISS_LINE = 8;
/** The same misspelling again, for a second quick fix. */
const MISS_LINE_2 = 10;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(
  get: () => T | Promise<T>,
  what: string,
  ms = 90_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await get();
    if (value) return value as NonNullable<T>;
    assert.ok(Date.now() < deadline, `timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

suite("vern follows FieldWorks Markdown's Rich Text Editor", () => {
  let api: VernApi;
  let fwmd: FwmdApi;
  let uri: vscode.Uri;
  let doc: vscode.TextDocument;
  let lastLine: number;

  const findings = () =>
    vscode.languages.getDiagnostics(uri).filter((d) => d.source === "Vern spell");
  const source = () => vscode.languages.getDiagnostics(uri);
  const textOf = (d: vscode.Diagnostic) => doc.getText(d.range);
  const flagged = (word: string) => source().some((d) => textOf(d) === word);
  const rangeOf = (line: number, word: string) => {
    const at = doc.lineAt(line).text.indexOf(word);
    assert.ok(at >= 0, `${word} is not on line ${line}`);
    return new vscode.Range(line, at, line, at + word.length);
  };
  const caretAfter = (line: number, word: string) => {
    const end = rangeOf(line, word).end;
    return new vscode.Range(end, end);
  };

  suiteSetup(async () => {
    assert.ok(manifestPath && bin && cdpPort, "run `npm run test:integration` at the repo root");
    const extension = vscode.extensions.getExtension("johnml1135.fwmd");
    const vern = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(extension && vern, "both extensions loaded");
    const exported = (await extension.activate()) as object;
    assert.ok("revealRange" in exported, "the pinned FieldWorks Markdown has no live editors");
    fwmd = exported as unknown as FwmdApi;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      project: string;
      workspace: string;
    };
    uri = vscode.Uri.file(join(manifest.workspace, "rich-note.fw.md"));
    // FWMD's unmarked text is in no language, so every line of the note declares one.
    const ta = (text: string) => `[${text}]{lang=ta}`;
    const paragraph = Array.from({ length: PER_PARAGRAPH }, () => UNKNOWN).join(" ");
    const lines = ["---", "fwmd: 1", "---", "", "# குறிப்பு", "", ta("அவன் சென்றான் அவள்"), ""];
    lines.push(ta(`அவன் ${MISSPELLING}`), "", ta(`அவள் ${MISSPELLING}`), "");
    for (let i = 0; i < PARAGRAPHS; i++) lines.push(ta(`${paragraph}.`), "");
    lastLine = lines.length - 2;
    writeFileSync(uri.fsPath, lines.join("\n"));
    api = await vern.activate();
    await quietWindow();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.closeProject");
    await vscode.commands.executeCommand("vern.pickProject", { path: manifest.project });
    await vscode.commands.executeCommand("vscode.openWith", uri, "fwmd.liveEditor");
    doc = await vscode.workspace.openTextDocument(uri);
    await until(() => fwmd.getActiveLiveEditor(), "the Rich editor");
    assert.strictEqual(vscode.window.activeTextEditor, undefined);
  });

  suiteTeardown(async () => {
    if (!uri) return;
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("vern.closeProject");
    await setSetting("pangloss.path", undefined);
    rmSync(uri.fsPath, { force: true });
  });

  test("checking marks what is on screen in an editor that was never clicked in", async () => {
    await until(() => findings().length > 0, "findings", 120_000);
    // More findings than VS Code is given (#283): the ones near what is on screen are.
    assert.ok(!findings().some((d) => d.range.start.line === lastLine), "the last line at once");
    // Not clicked in first: what a place in Words or Search does for a user who has not used the editor.
    assert.ok(await fwmd.revealRange(uri, caretAfter(lastLine, UNKNOWN)));
    await until(
      () => findings().some((d) => d.range.start.line === lastLine),
      "the findings of the last line, once it is on screen",
    ).catch(async (e) => {
      const live = fwmd.getActiveLiveEditor();
      const lines = findings().map((d) => d.range.start.line);
      const window = await RichWindow.connect(cdpPort);
      console.log(
        `[integration] note: ${doc.lineCount} lines, ${doc.getText().length} characters, lastLine=${lastLine}; after the reveal FWMD reports visible=${JSON.stringify(live?.visibleRanges)} selection=${JSON.stringify(live?.selection)} documentVersion=${live?.documentVersion} (document ${doc.version}); page=${JSON.stringify(await window.viewport())}; Vern holds ${lines.length} diagnostics on lines ${Math.min(...lines)}-${Math.max(...lines)}, spell item ${api.spellStatusText()}`,
      );
      window.close();
      await takeScreenshot("fwmd-rich-scroll-failure", { settleMs: 500 });
      throw e;
    });
    assert.ok(findings().length <= 900, `${findings().length} findings published`);
  });

  test("the status items name the file, and the analysis follows the caret", async () => {
    await until(() => findings().length > 0, "findings", 120_000);
    await until(() => /Spell: [\d,]+ words/.test(api.spellStatusText()), "the spell item");
    await until(() => /known/.test(api.languageStatusText()), "the language item");

    await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "சென்"));
    await vscode.commands.executeCommand("vern.showAnalysis");
    await until(() => api.lastAnalysis()?.word === "சென்றான்", "the word at the caret");
    await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "அவ"));
    await until(() => api.lastAnalysis()?.word === "அவன்", "the analysis to follow the caret");
    await takeScreenshot("fwmd-rich-analysis", { theme: "both", settleMs: 3000 });
  });

  test("next finding selects in the Rich editor", async () => {
    await fwmd.revealRange(uri, caretAfter(MISS_LINE_2, MISSPELLING));
    await vscode.commands.executeCommand("vern.spell.nextMisspelling");
    await until(() => {
      const s = fwmd.getActiveLiveEditor()?.selection;
      return s && !s.isEmpty && doc.getText(s) === UNKNOWN;
    }, "the finding to be selected");
    assert.strictEqual(vscode.window.activeTextEditor, undefined, "no text editor was opened");
  });

  test("Words opens a place in the open Rich editor", async () => {
    await vscode.commands.executeCommand("vern.words.focus");
    const scans = () => api.wordsScans();
    await until(() => scans().full > 0 && scans().settled, "the Words scan", 180_000);
    // The last place, far off screen.
    const place = await until(
      () =>
        api
          .wordsView()
          .languages.flatMap((l) => api.wordPlaces(l.project, UNKNOWN))
          .findLast((p) => p.path.endsWith("rich-note.fw.md")),
      "the word's place in the note",
    );
    await vscode.commands.executeCommand("vern.words.open", place);
    await until(() => {
      const s = fwmd.getActiveLiveEditor()?.selection;
      return s && doc.getText(s) === UNKNOWN;
    }, "the place to be selected");
    await until(() => {
      const editor = fwmd.getActiveLiveEditor();
      return editor?.visibleRanges.some((r) => r.contains(editor.selection.active));
    }, "the selected place to be on screen");
    assert.strictEqual(vscode.window.activeTextEditor, undefined, "no text editor was opened");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
  });

  test("a word being typed is not marked until the caret leaves it", async () => {
    await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "அவள்"));
    const window = await RichWindow.connect(cdpPort);
    try {
      // The click focuses the page; the caret then goes inside the language span, after a middle word.
      await window.click(await window.word("அவள்"));
      await sleep(500);
      await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "சென்றான்"));
      await sleep(500);
      const before = doc.getText();
      await window.type(` ${TYPED}`);
      await until(() => doc.getText().includes(TYPED), "the typed word in the document", 10_000);
      // Longer than the debounce and the check: the word would be marked by now.
      await sleep(4000);
      assert.ok(!flagged(TYPED), "the word being typed is marked");
      // An ordinary edit changes only that word in the file, and FWMD rewrites nothing.
      assert.strictEqual(doc.getText(), before.replace("சென்றான்", `சென்றான் ${TYPED}`));
      assert.deepStrictEqual(await window.warnings(), []);
      await takeScreenshot("fwmd-rich-typing", { settleMs: 500 });
      await window.type(" ");
      await until(() => flagged(TYPED), "the mark once the caret has left the word", 20_000);
    } finally {
      window.close();
    }
  });

  test("the context menu shows Vern's analysis of the right-clicked word", async () => {
    // A right-click moves the caret, and an open panel follows the caret, so it would show the word with no menu item
    // chosen (vern#594). Leave another word as the last analysis, then close the panel: only the command changes it.
    await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "அவன்"));
    await vscode.commands.executeCommand("vern.showAnalysis");
    await until(() => api.lastAnalysis()?.word === "அவன்", "another word to be the last analysis");
    const panels = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter((tab) => tab.label === "Vern: Analysis");
    assert.ok(await vscode.window.tabGroups.close(panels()), "the analysis panel closed");
    await until(() => panels().length === 0, "the analysis panel to be gone");
    await until(() => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      return (
        tab?.input instanceof vscode.TabInputCustom && tab.input.viewType === "fwmd.liveEditor"
      );
    }, "the Rich editor tab to be active again");
    // Clear toasts before opening the menu so takeScreenshot does not run workbench commands while the menu is open.
    await vscode.commands.executeCommand("notifications.clearAll");
    await vscode.commands.executeCommand("notifications.hideToasts");
    const window = await RichWindow.connect(cdpPort);
    try {
      // The editor takes the panel's room: click only once the word has stopped moving and is hit-testable.
      let was = "";
      const at = await until(async () => {
        const now = await window.word("சென்றான்");
        const still = JSON.stringify(now) === was;
        was = JSON.stringify(now);
        return still && (await window.topAt(now)) !== "nothing" ? now : undefined;
      }, "the word to stay where it is drawn");
      const menuSelector = ".context-view .action-label";
      const wanted = "Vern: Show Analysis";
      const readMenu = async () => window.contextMenuState();
      const safeTopAt = async () =>
        window.topAt(at).catch((e: unknown) => `topAt failed: ${String(e)}`);
      const firstAttempt: { state?: Awaited<ReturnType<typeof readMenu>> } = {};
      const waitForItems = async (ms: number) => {
        const deadline = Date.now() + ms;
        for (;;) {
          const state = await readMenu();
          if (state.items.includes(wanted)) return state;
          if (Date.now() >= deadline) return state;
          await sleep(100);
        }
      };
      await window.click(at, "right");
      let state = await waitForItems(5_000);
      if (state.items.length === 0) {
        firstAttempt.state = state;
        console.log(
          `[integration] context menu was empty/missing on first right-click (#594): ${JSON.stringify(state)}`,
        );
        // The webview's focus/context keys may still have been settling after closing the Analysis panel; retry once.
        await window.key("Escape", 27);
        await until(
          async () => (await readMenu()).menus === 0,
          "the empty context menu to close before retrying",
          5_000,
        ).catch(() => undefined);
        await window.click(at, "right");
        state = await waitForItems(15_000);
      }
      if (state.items.length === 0) {
        const diag = {
          topAt: await safeTopAt(),
          contextAt: await window.contextAt(at),
          firstAttempt: firstAttempt.state,
          finalAttempt: state,
        };
        const label = state.menus > 0 ? "the context menu is empty" : "the context menu is missing";
        assert.fail(`${label} (#594); ${JSON.stringify(diag)}`);
      }
      if (!state.items.includes(wanted)) {
        const diag = {
          topAt: await safeTopAt(),
          contextAt: await window.contextAt(at),
          state,
        };
        assert.fail(`the context menu lacks "${wanted}" (#594); ${JSON.stringify(diag)}`);
      }
      await takeScreenshot("fwmd-rich-context-menu", { settleMs: 500, keepNotifications: true });
      const item = await window.find("window", menuSelector, wanted);
      assert.strictEqual(api.lastAnalysis()?.word, "அவன்", "nothing was analysed before the item");
      await window.click(item);
      await until(() => api.lastAnalysis()?.word === "சென்றான்", "the right-clicked word", 20_000);
    } finally {
      window.close();
    }
  });

  const bytes = () => Buffer.from(doc.getText(), "utf8");
  /** Ctrl+Z or Ctrl+Y in the Rich editor, after a click in it. */
  const undoKey = async (window: RichWindow, key: "z" | "y") => {
    await window.click(await window.word("குறிப்பு"));
    await window.key(key, key === "z" ? 90 : 89, 2);
  };

  test("Undo and Redo after two quick fixes in the Rich editor give back the same bytes", async () => {
    await fwmd.revealRange(uri, caretAfter(MISS_LINE, "செல்"));
    await until(() => flagged(MISSPELLING), "the misspelling's mark");
    const window = await RichWindow.connect(cdpPort);
    try {
      let shot = false;
      /** Takes the first suggestion for the first place the misspelling is drawn: only that word changes. */
      const fix = async () => {
        const before = doc.getText();
        // After an earlier fix, FWMD draws the later marks at their old places until Vern publishes again, which
        // splits the word's text: wait for it to be drawn whole.
        const asked = Date.now();
        const at = await until(
          () => window.word(MISSPELLING).catch(() => undefined),
          "the whole word",
          30_000,
        );
        console.log(`[integration] ${MISSPELLING} drawn whole after ${Date.now() - asked} ms`);
        // The menu shows what Vern has when it opens: suggestions that are still coming need it opened again.
        await window.click(at);
        let seen: string[] = [];
        const labels = await until(async () => {
          await window.key("Escape", 27);
          await window.key(".", 190, 2);
          await sleep(1500);
          seen = await window.labels("editor", ".fwmd-quickfix-item");
          return seen.some((l) => l.startsWith("Change to")) ? seen : undefined;
        }, "a suggestion in the quick fix menu").catch((e) => {
          console.log(`[integration] the Rich editor's quick fixes were ${JSON.stringify(seen)}`);
          throw e;
        });
        const suggestion = labels.find((l) => l.startsWith("Change to")) as string;
        const word = suggestion.match(/"(.+)"/)?.[1] as string;
        if (!shot) await takeScreenshot("fwmd-rich-suggestion", { settleMs: 500 });
        shot = true;
        await window.click(await window.find("editor", ".fwmd-quickfix-item", suggestion));
        await until(() => doc.getText() !== before, "the replacement", 20_000);
        // Vern's edit reaches the Rich editor a moment after the document.
        await sleep(1000);
        assert.strictEqual(doc.getText(), before.replace(MISSPELLING, word));
        assert.deepStrictEqual(await window.warnings(), []);
        return bytes();
      };
      const original = bytes();
      const one = await fix();
      const two = await fix();
      const steps = [
        ["z", one, "Undo to take back the second fix"],
        ["z", original, "Undo to take back the first fix"],
        ["y", one, "Redo to give back the first fix"],
        ["y", two, "Redo to give back the second fix"],
      ] as const;
      for (const [key, expected, what] of steps) {
        await undoKey(window, key);
        await until(() => bytes().equals(expected), what, 20_000);
      }
      await takeScreenshot("fwmd-rich-redo", { settleMs: 1000 });
    } finally {
      window.close();
    }
  });

  test("Undo after an outside change takes that change back, to the byte", async () => {
    await fwmd.revealRange(uri, caretAfter(KNOWN_LINE, "அவள்"));
    const window = await RichWindow.connect(cdpPort);
    try {
      const before = bytes();
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(KNOWN_LINE, 0), "வெளியே ");
      assert.ok(await vscode.workspace.applyEdit(edit));
      const changed = bytes();
      await sleep(2000);
      await undoKey(window, "z");
      await until(() => bytes().equals(before), "Undo to take back the outside change", 20_000);
      // Still those bytes a moment later: nothing writes the change back.
      await sleep(3000);
      assert.deepStrictEqual(bytes(), before);
      await undoKey(window, "y");
      await until(() => bytes().equals(changed), "Redo to give back the outside change", 20_000);
    } finally {
      window.close();
      // The later tests start from the saved text.
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
  });

  test("a gloss picked from the dictionary lands with its sense's GUID", async () => {
    const note = vscode.Uri.file(join(dirname(uri.fsPath), "rich-gloss.fw.md"));
    const lines = ["---", "fwmd: 1", "---", "", "```{.gloss}"];
    lines.push("\\tx-ta  சென்றான்", "\\mb-ta  செல்-ற்-ஆன்", "\\ge-en  x-PST-3SM", "```", "");
    writeFileSync(note.fsPath, lines.join("\n"));
    await vscode.commands.executeCommand("vscode.openWith", note, "fwmd.liveEditor");
    const glossed = await vscode.workspace.openTextDocument(note);
    const window = await until(
      () => RichWindow.connect(cdpPort, ".fwmd-flex-ge").catch(() => undefined),
      "the gloss in the Rich editor",
    );
    try {
      /** The pick button of the first morpheme's cell, which is drawn once the cell has the caret. */
      const openPicker = async (cell: string) => {
        await window.click(await window.element(`${cell} [data-fwmd-cell]`));
        await until(() => window.shown(`${cell} .fwmd-flex-picker-btn`), "the pick button");
        await window.click(await window.element(`${cell} .fwmd-flex-picker-btn`));
      };
      await openPicker(".fwmd-flex-ge");
      const rows = () => window.labels("window", ".quick-input-widget .monaco-list-row");
      await until(
        async () => (await rows()).some((r) => r.startsWith("செல்") && r.includes("go")),
        "the root's row",
        30_000,
      ).catch(async (e) => {
        console.log(`[integration] the picker's rows were ${JSON.stringify(await rows())}`);
        await takeScreenshot("fwmd-pickers-failure");
        throw e;
      });
      await takeScreenshot("fwmd-pickers-gloss", { theme: "both", settleMs: 1000 });
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      const tier = (marker: string) =>
        glossed
          .getText()
          .split("\n")
          .find((l) => l.startsWith(`\\${marker}`))
          ?.split(/\s+/)
          .slice(1);
      const sense = await until(() => tier("sn")?.[0], "the \\sn tier");
      // The GUID names a sense of the project, and the gloss written is that sense's.
      const manifest = JSON.parse(readFileSync(manifestPath as string, "utf8")) as {
        project: string;
      };
      const xml = readFileSync(manifest.project, "utf8");
      const rt = xml.split(`<rt class="LexSense" guid="${sense}"`)[1]?.split("</rt>")[0];
      assert.ok(rt, `${sense} is no sense of the project`);
      const gloss = rt.match(/<Gloss>\s*<AUni ws="en">([^<]*)</)?.[1];
      assert.ok(gloss, `the sense ${sense} has no English gloss`);
      // The morphemes keep the separators that join them into one word, and a gloss pick leaves them as written.
      assert.strictEqual(tier("ge")?.join(""), `${gloss}-PST-3SM`);
      assert.strictEqual(tier("mb")?.join(""), "செல்-ற்-ஆன்");
      assert.deepStrictEqual(tier("sn"), [sense, "*", "*"]);
      assert.deepStrictEqual(await window.warnings(), []);
      await takeScreenshot("fwmd-pickers-picked", { theme: "both", settleMs: 1000 });
      // A morpheme pick writes the lexeme form (#642), not the allomorph. Replace செல்- with சென்- first so the
      // assertion proves the pick actually writes the morpheme back to செல்-.
      const toAllomorph = new vscode.WorkspaceEdit();
      const mbAt = glossed.getText().indexOf("செல்-");
      assert.ok(mbAt >= 0, "the \\mb line has செல்-");
      toAllomorph.replace(
        note,
        new vscode.Range(glossed.positionAt(mbAt), glossed.positionAt(mbAt + "செல்-".length)),
        "சென்-",
      );
      assert.ok(await vscode.workspace.applyEdit(toAllomorph));
      await until(() => tier("mb")?.[0] === "சென்-", "the allomorph on \\mb");
      await sleep(1000);
      await openPicker(".fwmd-flex-mb");
      await until(async () => {
        await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
        await sleep(500);
        return tier("mb")?.[0] === "செல்-";
      }, "the morpheme of the pick");
      assert.strictEqual(tier("mb")?.join(""), "செல்-ற்-ஆன்");
      assert.strictEqual(tier("ge")?.join(""), `${gloss}-PST-3SM`);
      assert.deepStrictEqual(tier("sn"), [sense, "*", "*"]);
      // #617: the sense `\sn` records is the row the list opens on, also when it is not the first.
      const focused = () => window.labels("window", ".quick-input-widget .monaco-list-row.focused");
      await openPicker(".fwmd-flex-ge");
      const first = await until(
        async () => {
          if ((await rows()).length <= 1) return undefined;
          const row = (await focused())[0];
          return row?.startsWith("செல்") && row.includes("go") ? row : undefined;
        },
        "the rows, on the recorded sense",
        30_000,
      );
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
      const second = await until(async () => {
        const row = (await focused())[0];
        return row && row !== first ? row : undefined;
      }, "the second row");
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await until(() => {
        const sn = tier("sn")?.[0];
        return sn !== sense && sn !== "*";
      }, "the second row's sense in \\sn");
      await openPicker(".fwmd-flex-ge");
      await until(
        async () => (await focused())[0] === second,
        "the list to open on the recorded sense, its second row",
        30_000,
      );
      await takeScreenshot("fwmd-pickers-recorded", { theme: "both", settleMs: 1000 });
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      // #604: a line in a language no open project has. The row that says so has a button that opens Pick
      // FieldWorks Project. A gloss pick on it names the example's language, not the gloss's `en` (#617).
      const edit = new vscode.WorkspaceEdit();
      const at = glossed.getText().indexOf("\\mb-ta");
      edit.replace(
        note,
        new vscode.Range(glossed.positionAt(at), glossed.positionAt(at + "\\mb-ta".length)),
        "\\mb-sw",
      );
      assert.ok(await vscode.workspace.applyEdit(edit));
      await sleep(2000);
      await openPicker(".fwmd-flex-ge");
      await until(
        async () =>
          (await rows()).some((r) => r.startsWith('No open project has the language "sw"')),
        "the row that offers a project",
      );
      await takeScreenshot("fwmd-pickers-no-language", { theme: "both", settleMs: 1000 });
      // A CI machine has no FieldWorks projects folder, so the list is given one; it only reads the file names.
      const folder = mkdtempSync(join(tmpdir(), "vern-projects-"));
      writeFileSync(join(folder, "other-language.fwdata"), "");
      await setSetting("projectsFolder", folder);
      try {
        await window.click(
          await window.find(
            "window",
            ".quick-input-widget .quick-input-list-entry-action-bar .action-label",
            "",
          ),
        );
        await until(
          async () => (await rows()).some((r) => r.includes("other-language")),
          "the list of projects",
          30_000,
        );
        await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      } finally {
        await setSetting("projectsFolder", undefined);
        rmSync(folder, { recursive: true, force: true });
      }
    } finally {
      window.close();
      await vscode.commands.executeCommand("workbench.action.files.revert");
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      rmSync(note.fsPath, { force: true });
    }
  });

  test("each of Vern's quick fixes runs from the Rich editor's menu", async () => {
    const window = await RichWindow.connect(cdpPort);
    const items = ".fwmd-quickfix-item";
    // The menu shows what has been answered when it opens, so it is opened again until Vern's entries are there.
    const open = async () => {
      await window.key("Escape", 27);
      // A click puts the caret in the first marked paragraph and gives the Rich editor the focus.
      // In FWMD v0.10.0+, clicking a marked word also opens its quick-fix menu, which closes and suppresses the hover
      // tooltip while open; dismiss it before resting the pointer so the hover shows first.
      const first = await window.word(UNKNOWN);
      await window.watchPointer();
      await window.click(first);
      await until(
        () => window.shown(".fwmd-quickfix-popover"),
        "the click quick-fix menu",
        1_000,
      ).catch(() => {});
      await window.key("Escape", 27);
      await window.move({ x: first.x + 1, y: first.y });
      await window.move(first);
      // The pointer rests on the marked word until its hover shows: the menu must still be on top (FWMD#81). A pointer
      // event can miss the webview, and nothing starts a hover without another, so it is given again (vern#774).
      let tried = Date.now();
      await until(
        async () => {
          if (await window.shown(".fwmd-tooltip")) return true;
          if (Date.now() - tried < 4000) return false;
          console.log(
            `[integration] hover retry; in the webview since the first click: ${await window.pointerSeen()}`,
          );
          if (await window.shown(".fwmd-quickfix-popover")) await window.key("Escape", 27);
          const at = await window.word(UNKNOWN);
          await window.move({ x: at.x + 1, y: at.y });
          await window.move(at);
          tried = Date.now();
          return false;
        },
        "the hover of the marked word",
        20_000,
      );
      let seen: string[] = [];
      return until(async () => {
        await window.key("Escape", 27);
        await window.key(".", 190, 2);
        await sleep(1500);
        seen = await window.labels("editor", items);
        return seen.some((l) => l.startsWith("This word is fine")) ? seen : undefined;
      }, "Vern's quick fixes in the menu").catch((e) => {
        console.log(`[integration] the Rich editor's quick fixes were ${JSON.stringify(seen)}`);
        throw e;
      });
    };
    const run = async (label: string) => {
      const at = await window.find("editor", items, label);
      const top = await window.topAt(at);
      assert.ok(top.startsWith("fwmd-quickfix-item"), `${label} is covered by ${top}`);
      await window.click(at);
    };
    try {
      let labels = await open();
      // Suggestions that come later are behind "Still looking".
      console.log(`[integration] Rich editor quick fixes: ${JSON.stringify(labels)}`);
      await takeScreenshot("fwmd-rich-quickfix", { theme: "both", settleMs: 1000 });
      labels = await window.labels("editor", items);

      // The first entry, where the hover used to be drawn.
      labels = await until(async () => {
        const seen = await window.labels("editor", items);
        return seen[0]?.startsWith("Change to") ? seen : await open().then(() => undefined);
      }, "a suggestion as the first entry");
      const before = doc.getText();
      await run(labels[0] as string);
      await until(() => doc.getText() !== before, "the first entry's replacement", 20_000);

      // A picker: the word classes, then the gloss.
      labels = await open();
      const other = labels.find((l) => l.includes("with details"));
      assert.ok(other, `no add-word picker in ${JSON.stringify(labels)}`);
      await run(other);
      await sleep(3000);
      await takeScreenshot("fwmd-rich-quickfix-picker", { settleMs: 500 });
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");

      await open();
      const show = labels.find((l) => l.includes("grammar's reading"));
      assert.ok(show, `no details entry in ${JSON.stringify(labels)}`);
      await run(show);
      await until(() => api.lastAnalysis()?.word === UNKNOWN, "the details of the word", 30_000);

      labels = await open();
      const fine = labels.find((l) => l.startsWith("This word is fine"));
      assert.ok(fine, `no accept entry in ${JSON.stringify(labels)}`);
      await run(fine);
      await until(() => !flagged(UNKNOWN), "the accepted word's marks to go", 60_000).catch((e) => {
        const list = join(dirname(uri.fsPath), ".pangloss", "word-lists.ta.toml");
        console.log(
          `[integration] after ${JSON.stringify(fine)}: word list ${existsSync(list) ? JSON.stringify(readFileSync(list, "utf8")) : "not written"}; ${source().filter((d) => textOf(d) === UNKNOWN).length} marks of the word left; spell item ${api.spellStatusText()}`,
        );
        throw e;
      });
      const ran = process.env.VERN_INTEGRATION_FWMD_LIVE_RAN;
      if (ran) writeFileSync(ran, "passed\n");
    } finally {
      window.close();
    }
  });
});
