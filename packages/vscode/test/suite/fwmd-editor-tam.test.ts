import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { tracedHit } from "./search-traced.ts";
import { setSetting } from "./settings.ts";
import { openLive, WebviewDriver } from "./webview-driver.ts";

const bin = process.env.PANGLOSS_BIN;
const shots = process.env.VERN_FWMD_SHOTS;
// Pictures only: "light" or "dark" (the walkthrough's pictures are taken once of each).
const theme = process.env.VERN_FWMD_THEME === "light" ? "light" : "dark";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

suite("vern live Guide editor on the tam sample", () => {
  test("a real query result, a real hover analysis, and a squiggle with quick fixes, on the tam sample", async function () {
    if (!bin) return this.skip();
    this.timeout(480_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const installed = await ensureTamSample(mkdtempSync(join(tmpdir(), "vern-tam-live-")));
    await setSetting("pangloss.path", bin);
    if (shots) {
      await vscode.workspace
        .getConfiguration()
        .update(
          "workbench.colorTheme",
          theme === "light" ? "Default Light Modern" : "Default Dark Modern",
          vscode.ConfigurationTarget.Global,
        );
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      await vscode.commands.executeCommand("workbench.action.closePanel");
    }
    await vscode.commands.executeCommand("vern.pickProject", {
      path: installed.project,
    });
    const ix = api.getIndex();
    assert.ok(ix, "the tam project is indexed");
    const stems = ix
      .entryIds()
      .map((id) => [id, Object.values(ix.entry(id)?.lexemeForm ?? {})[0] ?? ""] as const)
      .filter(([, f]) => /^[஀-௿]+$/.test(f));
    console.log("STEMS", stems.length, JSON.stringify(stems.slice(0, 5)));
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath as string;
    const corpus = join(folder, "tam-live-corpus");
    mkdirSync(corpus, { recursive: true });
    try {
      const endings = ["கிறான்", "கிறார்கள்", "ான்", "ார்கள்", "த", "ினான்", "வான்", "ுகிறேன்", "ும்", "ாள்"];
      const words = stems.slice(0, 80).flatMap(([, s]) => endings.map((e) => s + e));
      writeFileSync(join(corpus, "words.txt"), `${words.join(" ")}\n`);
      await vscode.commands.executeCommand("vern.words.refresh");
      // The first entry whose words the corpus has and the grammar confirms (the pinned sample, so the same one each run).
      let entry:
        | { id: string; word: string; gloss: string; headword: string; form: string }
        | undefined;
      for (const [id] of stems.slice(0, 80)) {
        const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
          "vern.searchMorphemes",
          { query: `entry:${id}` },
        );
        const first = state?.outcome?.hits.find((h) => h.answer === "confirmed");
        const hit = first ? await tracedHit(api, first.wordform) : undefined;
        const morph = hit?.analyses[0]?.morphs[0];
        if (hit && morph) {
          entry = {
            id,
            word: hit.wordform,
            gloss: morph.gloss,
            headword: morph.headword,
            form: morph.form,
          };
          break;
        }
      }
      assert.ok(entry, "an entry with a confirmed word in the corpus");

      const nonWord = "ககககக";
      const guide = [
        "---",
        "fwmd: 1",
        'analysis: "en"',
        'vernacular: "ta"',
        "---",
        "",
        "# Live Guide on the tam sample",
        "",
        "## GA-1 A verb",
        "",
        `The form [${entry.word}]{.v} is a word of the grammar, and [${nonWord}]{.v} is not.`,
        "",
        "```motif-query",
        "id: verb-words",
        "title: Words that use the verb",
        `run: motif query words --where 'morph(entry:${entry.id})'`,
        "```",
        "",
      ].join("\n");
      const file = join(mkdtempSync(join(tmpdir(), "vern-tam-live-guide-")), "live.fw.md");
      writeFileSync(file, guide);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("notifications.clearAll");
      const driver = await WebviewDriver.connect();
      try {
        const live = await openLive(driver, vscode.Uri.file(file));
        const { frame } = live;

        // 1. The query card shows a REAL result: counts and a row, from the Guide's own runner.
        const card = frame.locator('.vern-guide-query[data-state="done"]');
        await card.waitFor({ timeout: 180_000 });
        const counts = await card.locator(".vern-guide-query-counts").innerText();
        assert.match(counts, /\b[1-9]\d* use it\b/, counts);
        const rows = await card.locator(".vern-guide-query-hits tbody tr").allInnerTexts();
        assert.ok(rows.length >= 1, "a hit row");
        assert.ok(
          rows.some((r) => r.includes(entry.word)),
          `a row for ${entry.word}: ${rows}`,
        );
        if (shots) {
          await card.scrollIntoViewIfNeeded();
          await sleep(600);
          await live.shot(join(shots, `tam-query-result-${theme}.png`));
        }

        // 2. Hover on a vernacular word shows the real analysis: the morph and its gloss, from the engine.
        await frame.locator(".cm-fw-v", { hasText: entry.word }).first().hover();
        const tip = frame.locator(".cm-fw-hover");
        await tip.first().waitFor({ timeout: 60_000 });
        const said = await tip.first().innerText();
        // The analysis table: the gloss is a whole cell of its own (not a substring of the prose), in a row that also
        // names the morph the gloss belongs to.
        const rowsText = await tip.first().locator("tr").allInnerTexts();
        const cells = (await tip.first().locator("td, th").allInnerTexts()).map((c) => c.trim());
        assert.ok(
          cells.includes(entry.gloss),
          `a table cell is exactly the gloss ${entry.gloss}: ${JSON.stringify(cells)}`,
        );
        // The table runs across: "Lex. Gloss" has the gloss in the same column as the morph in "Lex. Entries".
        const row = (label: string) =>
          rowsText.map((r) => r.split("\t").map((c) => c.trim())).find((r) => r[0] === label);
        const glossRow = row("Lex. Gloss");
        const entryRow = row("Lex. Entries");
        assert.ok(glossRow && entryRow, `Lex. Gloss and Lex. Entries rows: ${said}`);
        const column = glossRow.indexOf(entry.gloss);
        assert.ok(column > 0, `the gloss ${entry.gloss} is in a Lex. Gloss column: ${said}`);
        assert.strictEqual(
          entryRow[column]?.replace(/^-|-$/g, ""),
          entry.headword.replace(/^-|-$/g, ""),
          `the gloss sits under its own entry: ${said}`,
        );
        if (shots) {
          await sleep(400);
          await live.shot(join(shots, `tam-hover-${theme}.png`));
        }
        await driver.page.mouse.move(5, 5);

        // 3. A word the grammar rejects gets a squiggle, and its menu lists the quick fixes.
        const squiggle = frame.locator(".cm-lintRange").first();
        await squiggle.waitFor({ timeout: 120_000 });
        assert.ok((await frame.locator(".cm-lintRange").first().innerText()).includes(nonWord));
        await squiggle.hover();
        const lint = frame.locator(".cm-tooltip-lint");
        await lint.first().waitFor({ timeout: 30_000 });
        await lint.getByRole("button", { name: /Quick fixes/ }).click();
        const menu = frame.locator(".cm-fw-fixes button");
        await menu.first().waitFor({ timeout: 30_000 });
        const titles = await menu.allInnerTexts();
        console.log("FIXES", JSON.stringify(titles));
        // The menu for a word the grammar rejects, in order: add it as a stem in each class PanGloss v0.41.0 ranks for it (one
        // stem, up to three entries, best first, each named by PanGloss's class name and up to three of its roots, never
        // an id), accept it as a word, edit the added words, show its analysis, then the lightbulb's own "Modify".
        const adds = titles
          .map((t) => t.trim())
          .filter((t) => t.startsWith(`Add "${nonWord}" as a new word: `));
        assert.ok(adds.length >= 1 && adds.length <= 3, `one to three add-word entries: ${adds}`);
        for (const t of adds) {
          assert.match(t, /^Add ".*" as a new word: .+ \(e\.g\. [^()]+\) \(for linguists\)$/);
          assert.doesNotMatch(t, /sig_/);
        }
        assert.deepStrictEqual(
          titles.map((t) => t.trim()).filter((t) => !adds.includes(t)),
          [
            `This word is fine: stop marking "${nonWord}" (kept in .pangloss/words.ta.txt)`,
            `Add "${nonWord}" with details (for linguists)...`,
            "Edit the words added to the grammar (for linguists)...",
            `Show the grammar's reading of "${nonWord}" (for linguists)`,
            "Modify",
          ],
        );
        if (shots) {
          await sleep(400);
          await live.shot(join(shots, `tam-quick-fixes-${theme}.png`));
        }
        assert.deepStrictEqual(api.fwmdEditor.pageErrors(), []);
      } finally {
        await driver.close();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});
