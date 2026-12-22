import type { WsInfo } from "@vern/fieldworks/types";
import * as vscode from "vscode";
import { FwmdWritingSystems } from "../fwmd-writing-systems.ts";
import type { Editors } from "./editors.ts";

const FWMD_EXTENSION = "johnml1135.fwmd";

/**
 * Gives FieldWorks Markdown the chosen project's writing systems (#548) and follows its Rich editors (#569). FWMD is
 * optional: it is looked up at run time, not named in `extensionDependencies`.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: {
    projectChosen(): boolean;
    writingSystems(): readonly WsInfo[];
    editors: Editors;
    onProjectChanged: vscode.Event<void>;
    /** The last project being opened again at start-up, which fires no project change. */
    restored: PromiseLike<unknown>;
    log(line: string): void;
  },
): void {
  const link = new FwmdWritingSystems({
    extension: () => vscode.extensions.getExtension(FWMD_EXTENSION),
    markdownOpen: () => vscode.workspace.textDocuments.some((d) => d.languageId === "markdown"),
    projectChosen: deps.projectChosen,
    writingSystems: deps.writingSystems,
    log: deps.log,
    connected: (api) => deps.editors.attach(api),
    removed: () => deps.editors.detach(),
  });
  const update = () => void link.update();
  context.subscriptions.push(
    link,
    deps.onProjectChanged(update),
    vscode.workspace.onDidOpenTextDocument((d) => {
      if (d.languageId === "markdown") update();
    }),
    vscode.extensions.onDidChange(update),
  );
  void deps.restored.then(update);
}
