import { readFile } from "node:fs/promises";
import { type CostTable, KeyboardImportError } from "@vern/engine";
import * as vscode from "vscode";
import { SpellKeyboard } from "../spell-keyboard.ts";

export interface SpellKeyboardFeature {
  /** The cost table of a project's language; the engine sends it only to a PanGloss that advertises support. */
  costTable(project: string, lang: string | undefined): CostTable | undefined;
  /** Show the keyboard resolved for a language in the status bar (undefined hides it). */
  show(lang: string | undefined): void;
}

const IMPORT = "vern.spell.importKeyman";
const MAX_KMP_BYTES = 64 * 1024 * 1024;

/**
 * Keyboard-aware spell suggestions: status bar item for the resolved keyboard, and "Vern: Import Keyman keyboard"
 * (a .kmp the user picks; nothing is fetched from the network). `onChange` runs after an import or a change of
 * `vern.spell.keyboard`, so spelling refreshes.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { log(line: string): void; onChange(): void },
): SpellKeyboardFeature {
  const config = () => vscode.workspace.getConfiguration("vern.spell");
  const kb = new SpellKeyboard({
    storageDir: context.globalStorageUri.fsPath,
    setting: () => config().get<Record<string, string>>("keyboard"),
    log: deps.log,
  });
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 48);
  item.command = IMPORT;
  let shown: string | undefined;

  const show = (lang: string | undefined) => {
    shown = lang;
    if (lang === undefined) return item.hide();
    const l = kb.label(lang);
    item.text = l.text;
    item.tooltip = l.tooltip;
    item.show();
  };

  async function importKeyman(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { "Keyman package": ["kmp"] },
      title: "Import Keyman keyboard (.kmp)",
    });
    const file = picked?.[0];
    if (!file) return;
    try {
      const bytes = await readFile(file.fsPath);
      if (bytes.length > MAX_KMP_BYTES) throw new KeyboardImportError("the package is too large");
      const { id, name } = kb.importKmp(bytes);
      const lang = await vscode.window.showInputBox({
        prompt: `Use ${name} for which language? (BCP 47 tag)`,
        value: shown ?? "",
        ignoreFocusOut: true,
      });
      if (lang?.trim()) {
        const target = vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
        await config().update(
          "keyboard",
          { ...(config().get<object>("keyboard") ?? {}), [lang.trim()]: id },
          target,
        );
      }
      deps.onChange();
      show(lang?.trim() || shown);
    } catch (e) {
      if (!(e instanceof KeyboardImportError)) throw e;
      deps.log(`keyboard import refused: ${e.message}`);
      void vscode.window.showErrorMessage(`Keyman keyboard not imported: ${e.message}`);
    }
  }

  context.subscriptions.push(
    item,
    vscode.commands.registerCommand(IMPORT, importKeyman),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.spell.keyboard")) {
        show(shown);
        deps.onChange();
      }
    }),
  );
  return { costTable: (project, lang) => kb.costTable(project, lang), show };
}
