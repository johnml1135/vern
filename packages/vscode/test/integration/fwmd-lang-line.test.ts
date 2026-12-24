import * as assert from "node:assert";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { quietWindow } from "../suite/settings.ts";
import { RichWindow } from "./cdp.ts";

// Typing in FieldWorks Markdown's Rich editor beside a `{lang=fr}` line must not damage the file (FWMD#85): vern's
// users keep the language of a block on such a line, and vern reads the file FWMD writes.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const cdpPort = Number(process.env.VERN_INTEGRATION_CDP_PORT ?? 0);

interface FwmdApi {
  revealRange(uri: vscode.Uri, range: vscode.Range): Promise<boolean>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(
  get: () => T | Promise<T>,
  what: string,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await get();
    if (value) return value as NonNullable<T>;
    assert.ok(Date.now() < deadline, `timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

suite("a {lang=fr} line", () => {
  suiteSetup(quietWindow);

  test("typing above and below a {lang=fr} block changes only the typed letter (FWMD#85)", async () => {
    assert.ok(manifestPath && cdpPort, "run `npm run test:integration` at the repo root");
    const extension = vscode.extensions.getExtension("johnml1135.fwmd");
    assert.ok(extension, "FieldWorks Markdown is loaded");
    const fwmd = (await extension.activate()) as FwmdApi;
    const uri = vscode.Uri.file(join(dirname(manifestPath), "lang-note.fw.md"));
    const block = (name: string, body: string[]) => [
      `Above the ${name}.`,
      "",
      "{lang=fr}",
      ...body,
      "",
      `Below the ${name}.`,
      "",
    ];
    // A private-use letter on a line that is typed on: the editor saves it as it is (#701).
    const pua = "a\ue000b";
    const text = [
      "# Title",
      "",
      ...block("heading", ["## Titre"]),
      ...block("list", ["- un", "- deux"]),
      ...block("table", ["| a | b |", "|---|---|", "| c | d |"]),
    ]
      .join("\n")
      .replace("Below the heading.", `Below ${pua} heading.`);
    writeFileSync(uri.fsPath, text);
    await vscode.commands.executeCommand("vscode.openWith", uri, "fwmd.liveEditor");
    const doc = await vscode.workspace.openTextDocument(uri);
    const window = await until(
      () => RichWindow.connect(cdpPort).catch(() => undefined),
      "the Rich editor",
    );
    const drawn = (word: string) =>
      window.word(word).then(
        (at) => at,
        () => undefined,
      );
    let expected = text;
    try {
      await window.click(await until(() => drawn("Title"), "the note to be drawn"));
      // One letter after another into the open note, as a person types: each may change only itself.
      for (const line of [
        "Above the heading.",
        `Below ${pua} heading.`,
        "Above the list.",
        "Below the list.",
        "Above the table.",
        "Below the table.",
      ]) {
        await window.click(await window.word("Title"));
        const at = expected.split("\n").indexOf(line);
        const col = line.indexOf(" ");
        assert.ok(await fwmd.revealRange(uri, new vscode.Range(at, col, at, col)));
        // The pauses are fixed because nothing the test can read says that the Rich editor is ready for a key.
        await sleep(500);
        await window.type("x");
        // Longer than the editor takes to send an edit, and any second write.
        await sleep(2000);
        expected = expected.replace(line, line.replace(" ", "x "));
        assert.strictEqual(doc.getText(), expected, `after typing on "${line}"`);
      }
      const ran = process.env.VERN_INTEGRATION_FWMD_LANG_RAN;
      if (ran) writeFileSync(ran, "passed\n");
    } finally {
      window.close();
      await vscode.commands.executeCommand("workbench.action.files.revert");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(uri.fsPath, { force: true });
    }
  });
});
