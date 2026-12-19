import { dirname } from "node:path";
import {
  type NonWordRuleKey,
  type PanGlossEngine,
  TextPolicyError,
  type TextPolicyOutcome,
  type TextPolicyRequest,
  textPolicyPath,
} from "@vern/engine";
import * as vscode from "vscode";
import { samePath } from "../spell-ignore.ts";
import { syncTextPolicy, writeNonWordRule } from "../text-policy-sync.ts";
import { infoRows, ORIGIN_TEXT, ruleRows, summaryLine } from "../text-policy-view.ts";

export const TEXT_POLICY_COMMAND = "vern.textPolicy.edit";

export interface TextPolicyDeps {
  /** The first workspace folder, where `.pangloss/text-policy.<language>.toml` lives (PanGloss holds one policy per session). */
  workspaceFolder(): string | undefined;
  /** The open project's default vernacular language: the file the picker edits. */
  defaultVernacular(): string | undefined;
  /** The engines running now with their projects' vernacular tags. Never starts one. */
  loadedEngines(): readonly {
    project: string;
    engine: PanGlossEngine;
    vernacular: readonly string[];
  }[];
  /** The open project's engine, started if it is not up; a failure is shown by the host. */
  engine(): Promise<PanGlossEngine | undefined>;
  /** The `set` requests for the folder's files for these tags, read fresh from disk (the same read a serve gets at start). */
  requestsFor(vernacular: readonly string[]): TextPolicyRequest[];
  log(line: string): void;
}

/**
 * **Vern: Text Policy** (vern#523): shows the text policy PanGloss holds (`textPolicy`), where each switch comes from, and
 * turns the `[non_word_rules]` switches on or off by writing only that key to `.pangloss/text-policy.<language>.toml`.
 * The folder's files are watched: a change on disk (this picker, a hand edit, a pull) is sent to every engine that is up,
 * and the new `inputsStamp` rechecks what was checked. A serve that starts later reads the files itself.
 */
export function register(context: vscode.ExtensionContext, deps: TextPolicyDeps): void {
  /** Every engine that is up and holds a language of the folder's files gets the files as they are on disk now. */
  async function syncAll(): Promise<void> {
    for (const { project, engine, vernacular } of deps.loadedEngines()) {
      try {
        await syncTextPolicy(engine, deps.requestsFor(vernacular), deps.log, project);
      } catch (e) {
        deps.log(
          `Vern text policy: could not send the text policy for ${project}: ${(e as Error).message}`,
        );
      }
    }
  }

  const changed = (uri: vscode.Uri): void => {
    const root = deps.workspaceFolder();
    // A folder other than the first is not what PanGloss holds.
    if (!root || samePath(dirname(dirname(uri.fsPath))) !== samePath(root)) return;
    void syncAll();
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/.pangloss/text-policy.*.toml");

  async function get(engine: PanGlossEngine): Promise<TextPolicyOutcome | undefined> {
    const r = await engine.textPolicy?.({});
    if (!r) {
      void vscode.window.showWarningMessage(
        "Vern: this PanGloss cannot show a text policy; update Vern.",
      );
      return undefined;
    }
    if (!r.ok) {
      void vscode.window.showWarningMessage(`Vern: ${r.error.message}`);
      return undefined;
    }
    return r.value;
  }

  type Item = vscode.QuickPickItem & { key?: NonWordRuleKey; on?: boolean; open?: boolean };
  const itemsOf = (o: TextPolicyOutcome, tag: string): Item[] => [
    ...ruleRows(o).map(
      (r): Item => ({
        label: `$(${r.on ? "check" : "circle-large-outline"}) ${r.label}`,
        description: r.description,
        detail: r.detail,
        key: r.key,
        on: r.on,
        buttons:
          r.origin === "workspace"
            ? [
                {
                  iconPath: new vscode.ThemeIcon("discard"),
                  tooltip: "Use the value from before (remove from this file)",
                },
              ]
            : [],
      }),
    ),
    { label: "In the file only", kind: vscode.QuickPickItemKind.Separator },
    ...infoRows(o).map(
      (i): Item => ({
        label: i.label,
        description: `${i.value} · from ${ORIGIN_TEXT[i.origin]}`,
        open: true,
      }),
    ),
    { label: "", kind: vscode.QuickPickItemKind.Separator },
    { label: `$(go-to-file) Open .pangloss/text-policy.${tag}.toml`, open: true },
  ];

  async function openFile(root: string, tag: string): Promise<void> {
    const path = textPolicyPath(root, tag);
    const uri = vscode.Uri.file(path);
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      void vscode.window.showInformationMessage(
        `Vern: there is no .pangloss/text-policy.${tag}.toml yet; turn a switch on to make it.`,
      );
      return;
    }
    await vscode.window.showTextDocument(uri);
  }

  async function edit(): Promise<void> {
    const root = deps.workspaceFolder();
    if (!root) {
      void vscode.window.showWarningMessage(
        "Vern keeps the text policy in a folder. Open the folder that holds your project files (File > Open Folder), then try again.",
      );
      return;
    }
    const tag = deps.defaultVernacular();
    if (!tag) {
      void vscode.window.showWarningMessage("Vern: choose a FieldWorks project first.");
      return;
    }
    const engine = await deps.engine();
    if (!engine) return;
    let outcome = await get(engine);
    if (!outcome) return;

    const pick = vscode.window.createQuickPick<Item>();
    pick.title = "Vern: Text Policy";
    pick.matchOnDescription = true;
    const show = (o: TextPolicyOutcome) => {
      pick.placeholder = summaryLine(o, tag);
      pick.items = itemsOf(o, tag);
    };
    show(outcome);

    /** Writes the key, hands the files to every engine that is up, and shows what PanGloss now holds. */
    const apply = async (key: NonWordRuleKey, value: boolean | undefined): Promise<void> => {
      pick.busy = true;
      try {
        await writeNonWordRule(root, tag, key, value);
        await syncAll();
        outcome = (await get(engine)) ?? outcome;
        if (outcome) show(outcome);
      } catch (e) {
        deps.log(`Vern text policy: ${(e as Error).message}`);
        const fix = `Fix .pangloss/text-policy.${tag}.toml, then try again.`;
        void vscode.window.showWarningMessage(
          e instanceof TextPolicyError
            ? `Vern: ${e.message}. ${fix}`
            : `Vern: could not write the text policy: ${(e as Error).message}`,
        );
      } finally {
        pick.busy = false;
      }
    };

    await new Promise<void>((done) => {
      pick.onDidAccept(() => {
        const item = pick.selectedItems[0];
        if (item?.key) void apply(item.key, !item.on);
        else if (item?.open) void openFile(root, tag);
      });
      pick.onDidTriggerItemButton((e) => {
        if (e.item.key) void apply(e.item.key, undefined);
      });
      pick.onDidHide(() => {
        pick.dispose();
        done();
      });
      pick.show();
    });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(TEXT_POLICY_COMMAND, edit),
    watcher,
    watcher.onDidChange(changed),
    watcher.onDidCreate(changed),
    watcher.onDidDelete(changed),
  );
}
