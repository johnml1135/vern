import * as assert from "node:assert";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { quietWindow, setSetting } from "../suite/settings.ts";

// #548 with the real pair: vern and the pinned FieldWorks Markdown commit (fwmd.pin.json), on a copy of the public tam
// sample. The preview is VS Code's own, rendered with FWMD's plugin. The sample declares Noto Sans Tamil and Charis,
// while FWMD's own defaults are Noto Serif Tamil and Charis SIL, so the font names say whose answer is shown.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;

/** The note a reader of the walkthrough types: its first fenced block, so the written steps are what is tested. */
function walkthroughNote(vernPath: string): string {
  const page = readFileSync(join(vernPath, "../../docs/walkthroughs/fwmd-writing-systems.md"));
  const block = String(page).match(/```markdown\r?\n([\s\S]*?)```/)?.[1];
  assert.ok(block, "the walkthrough has no markdown block");
  return block;
}

suite("FieldWorks Markdown gets the project's writing systems", () => {
  let copy: string;
  let note: vscode.Uri;

  const render = async () =>
    String(
      await vscode.commands.executeCommand(
        "markdown.api.render",
        await vscode.workspace.openTextDocument(note),
      ),
    );

  /** Waits until the rendered span of this language names this font, or (`named` false) no longer does. */
  async function fontBecomes(font: string, lang = "ta", named = true): Promise<string> {
    const deadline = Date.now() + 60_000;
    let html = "";
    for (;;) {
      html = await render();
      const span = html.match(new RegExp(`<span[^>]*lang="${lang}"[^>]*>`))?.[0] ?? "";
      if (span && span.includes(`'${font}'`) === named) return html;
      assert.ok(
        Date.now() < deadline,
        `the ${lang} span ${named ? "never used" : "kept"} ${font}: ${html}`,
      );
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  suiteSetup(async () => {
    assert.ok(manifestPath && bin, "run `npm run test:integration` at the repo root");
    const { project } = JSON.parse(readFileSync(manifestPath, "utf8")) as { project: string };
    const dir = mkdtempSync(join(tmpdir(), "vern-fwmd-"));
    cpSync(dirname(project), join(dir, "tam"), { recursive: true });
    copy = join(dir, "tam", "tam.fwdata");
    note = vscode.Uri.file(join(dir, "note.md"));
    const vern = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(vern && vscode.extensions.getExtension("johnml1135.fwmd"), "both extensions loaded");
    writeFileSync(note.fsPath, walkthroughNote(vern.extensionPath));
    await vern.activate();
    await quietWindow();
    await setSetting("pangloss.path", bin);
    // The suite before this one shares the profile: start with no project.
    await vscode.commands.executeCommand("vern.closeProject");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(note));
  });

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("vern.closeProject");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await setSetting("pangloss.path", undefined);
  });

  test("choosing, reloading and closing the project changes what FWMD shows", async () => {
    await fontBecomes("Noto Serif Tamil");

    await vscode.commands.executeCommand("vern.pickProject", { path: copy });
    const html = await fontBecomes("Noto Sans Tamil");
    assert.match(html, /<span[^>]*lang="ta"[^>]*dir="ltr"/);
    assert.match(html, /<span[^>]*lang="en"[^>]*'Charis'/);

    await vscode.commands.executeCommand("markdown.showPreview", note);
    await takeScreenshot("fwmd-preview", { theme: "both", settleMs: 3000 });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("vscode.openWith", note, "fwmd.liveEditorMarkdown");
    await takeScreenshot("fwmd-rich-editor", { theme: "both", settleMs: 3000 });

    const ldml = join(dirname(copy), "WritingSystemStore", "ta.ldml");
    const before = readFileSync(ldml, "utf8");
    // Tamil is not written right to left: the copy declares it so, because FWMD infers "ltr" for Tamil by itself and
    // only a direction vern sends can turn the span to "rtl".
    const after = before
      .replace(
        'name="Noto Sans Tamil" types="default"',
        'name="ThiruValluvar Test" types="default"',
      )
      .replace(">left-to-right</characterOrder>", ">right-to-left</characterOrder>");
    assert.ok(after.includes("ThiruValluvar Test") && after.includes(">right-to-left<"));
    writeFileSync(ldml, after);
    await vscode.commands.executeCommand("vern.reloadProject");
    assert.match(await fontBecomes("ThiruValluvar Test"), /<span[^>]*lang="ta"[^>]*dir="rtl"/);

    // #567: another grammar project's writing systems are merged after the chosen one's. A second copy of the sample
    // declares one tag more, and another font for Tamil.
    const second = join(dirname(dirname(copy)), "second");
    cpSync(dirname(copy), second, { recursive: true });
    const other = join(second, "tam.fwdata");
    const declared = readFileSync(other, "utf8").replace(
      /(<(?:Cur)?VernWss>\s*<Uni>ta)(<\/Uni>)/g,
      "$1 qaa-x-two$2",
    );
    assert.strictEqual(declared.split("ta qaa-x-two<").length, 3);
    writeFileSync(other, declared);
    const font = (name: string) => before.replace(/name="Noto Sans Tamil" types="default"/, name);
    const store = join(second, "WritingSystemStore");
    writeFileSync(join(store, "qaa-x-two.ldml"), font('name="Second Font" types="default"'));
    writeFileSync(join(store, "ta.ldml"), font('name="Unused Font" types="default"'));
    writeFileSync(note.fsPath, `${readFileSync(note.fsPath, "utf8")}\n[two]{lang=qaa-x-two}\n`);
    await setSetting("grammarProjects", [other]);
    await fontBecomes("Second Font", "qaa-x-two");
    await fontBecomes("ThiruValluvar Test");
    await setSetting("grammarProjects", undefined);
    await fontBecomes("Second Font", "qaa-x-two", false);

    await vscode.commands.executeCommand("vern.closeProject");
    await fontBecomes("Noto Serif Tamil");
    const ran = process.env.VERN_INTEGRATION_FWMD_RAN;
    if (ran) writeFileSync(ran, "passed\n");
  });
});
