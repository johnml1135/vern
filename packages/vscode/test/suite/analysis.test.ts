import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

// The ids are the ones the recorded Indonesian transcript names for `membaca` = meN- + baca.
const ID = {
  meEntry: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
  meForm: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
  meSense: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
  meMsa: "ed253a2a-103c-4871-b479-383909ce16bb",
  bacaEntry: "22821834-bee9-4902-a6bc-8507ab88dfc4",
  bacaForm: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
  bacaSense: "0548de14-5540-4c07-b478-5e3847427b52",
  bacaMsa: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
};

const PREFIX = "d7f713db-e8cf-11d3-9764-00c04f186933";
const STEM = "d7f713e8-e8cf-11d3-9764-00c04f186933";

const fwdata = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="00000000-0000-0000-0000-000000000001">
<AnalysisWss><Uni>en</Uni></AnalysisWss><CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
<CurVernWss><Uni>id</Uni></CurVernWss><VernWss><Uni>id</Uni></VernWss>
</rt>
<rt class="MoMorphType" guid="${PREFIX}" ownerguid="00000000-0000-0000-0000-0000000000aa">
<Name><AUni ws="en">prefix</AUni></Name><Postfix><Uni>-</Uni></Postfix>
</rt>
<rt class="MoMorphType" guid="${STEM}" ownerguid="00000000-0000-0000-0000-0000000000aa">
<Name><AUni ws="en">stem</AUni></Name>
</rt>
<rt class="PartOfSpeech" guid="10000000-0000-0000-0000-000000000002" ownerguid="00000000-0000-0000-0000-0000000000bb">
<Abbreviation><AUni ws="en">v</AUni></Abbreviation><Name><AUni ws="en">Verb</AUni></Name>
</rt>
<rt class="LexEntry" guid="${ID.meEntry}"><HomographNumber val="0" />
<LexemeForm><objsur guid="${ID.meForm}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${ID.meMsa}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${ID.meSense}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${ID.meForm}" ownerguid="${ID.meEntry}"><Form><AUni ws="id">meN</AUni></Form>
<MorphType><objsur guid="${PREFIX}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${ID.meMsa}" ownerguid="${ID.meEntry}"><PartOfSpeech><objsur guid="10000000-0000-0000-0000-000000000002" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${ID.meSense}" ownerguid="${ID.meEntry}"><Gloss><AUni ws="en">AV</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${ID.meMsa}" t="r" /></MorphoSyntaxAnalysis></rt>
<rt class="LexEntry" guid="${ID.bacaEntry}"><HomographNumber val="0" />
<LexemeForm><objsur guid="${ID.bacaForm}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${ID.bacaMsa}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${ID.bacaSense}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${ID.bacaForm}" ownerguid="${ID.bacaEntry}"><Form><AUni ws="id">baca</AUni></Form>
<MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${ID.bacaMsa}" ownerguid="${ID.bacaEntry}"><PartOfSpeech><objsur guid="10000000-0000-0000-0000-000000000002" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${ID.bacaSense}" ownerguid="${ID.bacaEntry}"><Gloss><AUni ws="en">read</AUni></Gloss>
<Definition><AStr ws="en"><Run ws="en">to read</Run></AStr></Definition>
<MorphoSyntaxAnalysis><objsur guid="${ID.bacaMsa}" t="r" /></MorphoSyntaxAnalysis></rt>
</languageproject>`;

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

function hoverText(hovers: vscode.Hover[]): string {
  return hovers
    .flatMap((h) => h.contents)
    .map((c) => (typeof c === "string" ? c : c.value))
    .join("\n");
}

suite("vern analysis", () => {
  test("hover shows morphs and the panel gets the cursor word's analysis through RPC", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-an-"));
    mkdirSync(join(dir, "Indo"));
    const path = join(dir, "Indo", "Indo.fwdata");
    writeFileSync(path, fwdata);
    const bin = join(dir, "pangloss");
    writeFileSync(bin, `#!/bin/sh\nexec node "${fakePangloss}" "${transcript}"\n`);
    chmodSync(bin, 0o755);
    await vscode.workspace
      .getConfiguration("vern")
      .update("pangloss.path", bin, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("vern.pickProject", { path });
    assert.strictEqual(api.getIndex()?.counts().entries, 2);

    const doc = await vscode.workspace.openTextDocument({ content: "membaca waefrathi" });
    const editor = await vscode.window.showTextDocument(doc);

    // Hover: morphs, glosses, the headword with its marker, and the way into the panel.
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 3),
    );
    const text = hoverText(hovers);
    assert.match(text, /membaca/);
    assert.match(text, /parsed \(1\)/);
    assert.match(text, /`meⁿ`/);
    assert.match(text, /`baca`/);
    assert.match(text, /\*AV\*/);
    assert.match(text, /\*\*meN\\-\*\*/, "headword with the prefix marker");
    assert.match(text, /\(v\)/);
    assert.match(text, /\[Open in panel\]\(command:vern\.showAnalysis/);

    const none = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 12),
    );
    assert.match(hoverText(none), /unparsed/);

    // The panel asks for its state over RPC and follows the cursor to the next word.
    await vscode.commands.executeCommand("vern.showAnalysis", { word: "membaca" });
    await until(() => api.rpcCalls.includes("analysis.current"), "the panel to ask for its state");
    assert.strictEqual(api.lastAnalysis()?.word, "membaca");
    assert.deepStrictEqual(
      api.lastAnalysis()?.analyses[0]?.morphs.map((m) => m.senseId),
      [ID.meSense, ID.bacaSense],
    );

    const back = await vscode.window.showTextDocument(doc, { viewColumn: editor.viewColumn });
    back.selection = new vscode.Selection(0, 12, 0, 12);
    await until(() => api.lastAnalysis()?.word === "waefrathi", "the panel to follow the cursor");
    assert.strictEqual(api.lastAnalysis()?.status, "no-parse");

    // A selection lists every word; the whole-document command does the same with a plain parse.
    const multi = await vscode.workspace.openTextDocument({
      content: "membaca waefrathi\nmembaca",
    });
    const ed = await vscode.window.showTextDocument(multi, { viewColumn: editor.viewColumn });
    ed.selection = new vscode.Selection(0, 0, 0, 17);
    await vscode.commands.executeCommand("vern.showAnalysis");
    await until(() => api.lastSelection()?.mode === "full", "the selection list");
    assert.deepStrictEqual(
      api.lastSelection()?.items.map((i) => i.word),
      ["membaca", "waefrathi"],
    );

    ed.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand("vern.showDocumentAnalysis");
    await until(
      () => api.lastSelection()?.scope === "document" && api.lastSelection()?.done === 2,
      "the document list",
    );
    assert.strictEqual(api.lastSelection()?.mode, "light");
    assert.deepStrictEqual(
      api.lastSelection()?.items.map((i) => i.word),
      ["membaca", "waefrathi"],
    );
  });
});
