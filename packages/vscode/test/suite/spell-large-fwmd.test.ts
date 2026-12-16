import * as assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// A massive .fw.md file in a plain text editor is spell checked whole, to its last line, without the extension host
// stopping (#264). Before the Guide left vern this ran in the live Guide editor's tab; the text editor is what is left.
// Runs only in the `live` job (the pinned PanGloss on the MIT witness grammar, which is English).
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(50);
  assert.ok(cond(), `timed out waiting for ${what}`);
}

/** `sections` prose sections of marked vernacular words, `tada` (which the witness rejects) in every `every`th. */
function fwmdWithMisspelledWords(sections: number, every: number): string {
  const out = ['---\nfwmd: 1\nanalysis: "fr"\nvernacular: "en"\n---\n\n# A generated file\n'];
  for (let i = 1; i <= sections; i++) {
    out.push(
      `## Words ${i}\n`,
      `Section ${i} lists forms. The form [taga]{.v} is a word, and so is [ga]{.v}.`,
      i % every === 0
        ? "A person wrote [tada]{.v} here, and the grammar does not accept it."
        : "Nothing else is written in this section.",
      "",
      "Closing paragraph of the section, written in the analysis language, so no word of it is checked.",
      "",
      "- first point of the section",
      "- second point of the section",
      "- third point of the section",
      "- fourth point of the section",
      "- fifth point of the section",
      "",
    );
  }
  return out.join("\n");
}

suite("vern spell check of a massive .fw.md", () => {
  test("a 5 MB .fw.md in a text editor is spell checked to the last line, without the host stopping for 250 ms (#264), on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // 14,000 sections is about 5 MB; every fourth has the word the witness rejects, the last section included.
    const text = fwmdWithMisspelledWords(14_000, 4);
    assert.ok(text.length >= 4_500_000, `a 5 MB file, got ${text.length} bytes`);
    const file = join(mkdtempSync(join(tmpdir(), "vern-large-fwmd-")), "large.fw.md");
    writeFileSync(file, text);
    const uri = vscode.Uri.file(file);

    // A timer that fires late is the extension host being blocked. Opening a 5 MB document costs the workbench some of
    // that itself, so a control run with spell check off comes first and the real run may exceed it by 250 ms at most.
    const watch = () => {
      let beat = performance.now();
      let worst = 0;
      const gaps: string[] = [];
      const t0 = beat;
      const timer = setInterval(() => {
        const now = performance.now();
        const gap = now - beat - 50;
        if (gap > 150) gaps.push(`${Math.round(gap)}ms at ${Math.round((now - t0) / 1000)}s`);
        worst = Math.max(worst, gap);
        beat = now;
      }, 50);
      return {
        stop: () => {
          clearInterval(timer);
          return { worst, gaps };
        },
      };
    };
    await setSetting("vern.spell.enabled", false);
    const controlFile = join(
      mkdtempSync(join(tmpdir(), "vern-large-fwmd-control-")),
      "control.fw.md",
    );
    writeFileSync(controlFile, text);
    const control = watch();
    await vscode.window.showTextDocument(vscode.Uri.file(controlFile), { preview: false });
    await sleep(6000);
    const baseline = control.stop();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await setSetting("vern.spell.enabled", true);

    const run = watch();
    try {
      await vscode.window.showTextDocument(uri, { preview: false });
      const lastWord = text.lastIndexOf("[tada]{.v}") + 1;
      await until(
        () => api.spellFindings(uri).some((f) => f.start >= lastWord),
        "a spell finding on the last planted line",
        240_000,
      );
    } finally {
      run.stop();
    }
    const { worst: worstGap, gaps } = run.stop();
    console.log(`host gaps over 150 ms, spell off: ${baseline.gaps.join(", ") || "none"}`);
    console.log(`host gaps over 150 ms, spell on: ${gaps.join(", ") || "none"}`);
    console.log(
      `METRIC spell-5mb ${JSON.stringify({ bytes: text.length, hostBlockedMs: Math.round(worstGap), openOnlyMs: Math.round(baseline.worst) })}`,
    );
    assert.ok(
      worstGap < Math.max(baseline.worst, 0) + 250,
      `the extension host was blocked ${Math.round(worstGap)} ms (${Math.round(baseline.worst)} ms with spell check off)`,
    );
    // Marked words only: the unmarked analysis text is never flagged.
    for (const f of api.spellFindings(uri)) {
      assert.strictEqual(
        text.slice(f.start, f.start + 4),
        "tada",
        "only the marked misspelling is flagged",
      );
    }
  });
});
