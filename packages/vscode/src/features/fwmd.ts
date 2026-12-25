import type { WsInfo } from "@vern/fieldworks/types";
import * as vscode from "vscode";
import { type PickerHost, type PickerItem, registerPickers } from "../fwmd-pickers.ts";
import { FwmdWritingSystems } from "../fwmd-writing-systems.ts";
import type { Editors } from "./editors.ts";

const FWMD_EXTENSION = "johnml1135.fwmd";

/**
 * Gives FieldWorks Markdown the open projects' writing systems, the chosen one's first (#548, #567), fills its gloss and morpheme pickers (#549)
 * and follows its Rich editors (#569). FWMD is
 * optional: it is looked up at run time, not named in `extensionDependencies`.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: {
    projectChosen(): boolean;
    writingSystems(): readonly WsInfo[];
    otherWritingSystems(): readonly (readonly WsInfo[])[];
    /** The chosen project's name, then the others' in the same order. */
    projectNames(): readonly (string | undefined)[];
    /** A grammar project was added or removed. */
    onGrammarsChanged: vscode.Event<void>;
    editors: Editors;
    pickers: Omit<
      PickerHost,
      "createQuickPick" | "projectChosen" | "pickProject" | "addProject" | "addIcon" | "info"
    >;
    onProjectChanged: vscode.Event<void>;
    /** The last project being opened again at start-up, which fires no project change. */
    restored: PromiseLike<unknown>;
    log(line: string): void;
  },
): void {
  let pickers: { dispose(): void } | undefined;
  const dropPickers = () => {
    pickers?.dispose();
    pickers = undefined;
  };
  const pickerHost: PickerHost = {
    ...deps.pickers,
    projectChosen: deps.projectChosen,
    createQuickPick: () => vscode.window.createQuickPick<PickerItem>(),
    pickProject: () => void vscode.commands.executeCommand("vern.pickProject"),
    addProject: () => void vscode.commands.executeCommand("vern.addProject"),
    addIcon: new vscode.ThemeIcon("add"),
    info: (text) => void vscode.window.showInformationMessage(text),
  };
  const link = new FwmdWritingSystems({
    extension: () => vscode.extensions.getExtension(FWMD_EXTENSION),
    markdownOpen: () => vscode.workspace.textDocuments.some((d) => d.languageId === "markdown"),
    projectChosen: deps.projectChosen,
    writingSystems: deps.writingSystems,
    otherWritingSystems: deps.otherWritingSystems,
    projectNames: deps.projectNames,
    log: deps.log,
    connected: (api) => {
      deps.editors.attach(api);
      dropPickers();
      pickers = registerPickers(api, pickerHost);
    },
    removed: () => {
      deps.editors.detach();
      dropPickers();
    },
  });
  const update = () => void link.update();
  context.subscriptions.push(
    link,
    { dispose: dropPickers },
    deps.onProjectChanged(update),
    deps.onGrammarsChanged(update),
    vscode.workspace.onDidOpenTextDocument((d) => {
      if (d.languageId === "markdown") update();
    }),
    vscode.extensions.onDidChange(update),
  );
  void deps.restored.then(update);
}
