import * as vscode from "vscode";
import { isVernData } from "../scan-paths.ts";
import { type SpellStatusFacts, spellStatusView, statusReasonOf } from "../spell-status.ts";
import type { AnalysisFeature } from "./analysis.ts";
import type { Editors } from "./editors.ts";
import type { SpellFeature } from "./spellcheck.ts";

const CLICK = "vern.spell.statusClick";

/**
 * The per-document spell status item (#225): "Spell: on", "Spell: off: <reason>",
 * for the document in the active editor. The reason logic is in `spell-status.ts`; the other status items (engine
 * state, language share) say nothing about whether this document is checked, and stay as they are.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: {
    spell: SpellFeature;
    editors: Editors;
    analysis(): AnalysisFeature | undefined;
    hasProject(): boolean;
  },
): { item: vscode.StatusBarItem; update(): void } {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 47);
  item.name = "Vern spell check";
  item.command = CLICK;

  const facts = (doc: vscode.TextDocument): SpellStatusFacts => {
    const c = vscode.workspace.getConfiguration("vern.spell");
    return {
      scheme: doc.uri.scheme,
      languageId: doc.languageId,
      vernData: isVernData(doc.uri.fsPath),
      enabled: c.get<boolean>("enabled") !== false,
      hasProject: deps.hasProject(),
      vernDocument: deps.analysis()?.isVernDocument(doc) === true,
      outcome: deps.spell.outcomeOf(doc.uri),
      progress: deps.spell.progressOf(doc.uri),
      window: { found: deps.spell.findings(doc.uri).length, marked: deps.spell.markedOf(doc.uri) },
      unrouted: deps.spell.unroutedOf(doc),
      readFailed: deps.spell.readFailed(doc),
      visibleOnly: deps.spell.isVisibleOnly(doc),
    };
  };

  let explained = "";
  let setting: { kind: string; id?: string } = { kind: "explain" };
  function update(): void {
    const doc = deps.editors.active()?.document;
    // With no project chosen Vern shows nothing (#482).
    const reason = doc && deps.hasProject() ? statusReasonOf(facts(doc)) : undefined;
    if (!reason) {
      item.hide();
      return;
    }
    const v = spellStatusView(reason);
    item.text = v.text;
    item.tooltip = v.tooltip;
    explained = v.tooltip;
    setting = v.action;
    item.show();
  }

  context.subscriptions.push(
    item,
    vscode.commands.registerCommand(CLICK, async () => {
      if (setting.kind === "setting" && setting.id)
        return vscode.commands.executeCommand("workbench.action.openSettings", setting.id);
      if (setting.kind === "command" && setting.id)
        return vscode.commands.executeCommand(setting.id);
      await vscode.window.showInformationMessage(explained);
    }),
    deps.spell.onOutcome(() => update()),
    deps.editors.onDidChangeActive(() => update()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern")) update();
    }),
    deps.spell.onAccepted(() => update()),
  );
  update();
  return { item, update };
}
