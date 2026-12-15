import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { takeScreenshot } from "../suite/screenshot.ts";

// #390: the pictures for docs/walkthroughs/live-guide-large.md. A gloss, a table, a query card and a claim card in
// the live editor, drawn as plain DOM from the element description the Guide preview shares. Public text only.
const guide = [
  "---",
  "fwmd: 1",
  'vernacular: "qaa"',
  'analysis: "en"',
  "---",
  "",
  "A gloss, a table, a query and a claim, as cards:",
  "",
  "```{.gloss #g1}",
  "\\tx-qaa  ndapalita wa",
  "\\mb-qaa  nda-pal-it-a wa",
  "\\ge-en   1SG-go-PST-FV of",
  "\\ft-en   I went",
  "```",
  "",
  "| Form | Gloss |",
  "|---|---|",
  "| nda- | 1SG |",
  "| -it- | PST |",
  "",
  "```motif-query",
  "title: Past forms",
  "run: parse --all",
  "```",
  "",
  "```motif-claim",
  "id: past-it",
  "say: -it- marks the past",
  "```",
  "",
].join("\n");

suite("vern live editor cards", () => {
  test("a table, query and claim card are drawn in the live editor", async function () {
    this.timeout(120_000);
    const uri = vscode.Uri.file(join(mkdtempSync(join(tmpdir(), "vern-cards-")), "cards.fw.md"));
    writeFileSync(uri.fsPath, guide);
    await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
    await new Promise((r) => setTimeout(r, 3500));
    await takeScreenshot("live-cards", { theme: "both", settleMs: 1500 });
  });
});
