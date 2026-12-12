import { scriptsOfTags } from "@vern/engine";
import * as vscode from "vscode";
import {
  CSPELL_EXTENSION,
  CSPELL_KEY,
  CSPELL_SECTION,
  offerCspellIgnore,
} from "../cspell-ignore.ts";

const COMMAND = "vern.cspell.ignoreVernacular";

/**
 * "Vern: Stop cSpell flagging vernacular words...": on a click, adds one regular expression for the open
 * project's vernacular scripts to the workspace's `cSpell.ignoreRegExpList`, after showing exactly what it will
 * write. Vern never touches another extension's settings on its own.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { vernacularLanguages(): readonly string[] },
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND, () =>
      offerCspellIgnore({
        scripts: () => scriptsOfTags(deps.vernacularLanguages()),
        installed: () => vscode.extensions.getExtension(CSPELL_EXTENSION) !== undefined,
        hasWorkspace: () => (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
        existing: () =>
          vscode.workspace.getConfiguration(CSPELL_SECTION).inspect<string[]>(CSPELL_KEY)
            ?.workspaceValue ?? [],
        // A read-only or malformed settings file is said, not left to a generic "command failed".
        write: async (list) => {
          try {
            await vscode.workspace
              .getConfiguration(CSPELL_SECTION)
              .update(CSPELL_KEY, list, vscode.ConfigurationTarget.Workspace);
          } catch (e) {
            void vscode.window.showErrorMessage(
              `Vern: could not write the cSpell setting: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        },
        ui: {
          confirm: async (message, detail, button) =>
            (await vscode.window.showInformationMessage(
              message,
              { modal: true, detail },
              button,
            )) === button,
          info: (message) => void vscode.window.showInformationMessage(message),
        },
      }),
    ),
  );
}
