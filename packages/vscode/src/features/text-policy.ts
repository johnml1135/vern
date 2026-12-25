import {
  type ListEdit,
  type NonWordRuleKey,
  type PanGlossEngine,
  type TextPolicyOutcome,
  type TextPolicyRequest,
  textPolicyPath,
} from "@vern/engine";
import * as vscode from "vscode";
import { openRefusedFile } from "../open-place.ts";
import { watchPangloss } from "../pangloss-folder.ts";
import type { RefusalLocation } from "../refusal-location.ts";
import {
  type AskPromptItem,
  policyTagChoices,
  TextPolicyController,
  type TextPolicyListAdd,
} from "../text-policy-controller.ts";
import type { PolicyEngineRef } from "../text-policy-sync.ts";
import {
  effectiveEquivalences,
  fileListRows,
  fileRuleRows,
  fileSummaryLine,
  infoRows,
  LIST_TEXT,
  type ListId,
  type ListMenuItem,
  type ListRow,
  listMenu,
  listPlaceholder,
  listRowDescription,
  listRows,
  ORIGIN_TEXT,
  type RuleRow,
  ruleRows,
  summaryLine,
} from "../text-policy-view.ts";
import type { WorkspaceInputs } from "../workspace-inputs.ts";

export const TEXT_POLICY_COMMAND = "vern.textPolicy.edit";

export interface TextPolicyDeps {
  /** The first workspace folder, where `.pangloss/text-policy.<language>.toml` lives (PanGloss holds one policy per session). */
  workspaceFolder(): string | undefined;
  /** The open project's default vernacular language: the file the picker edits. */
  defaultVernacular(): string | undefined;
  /** The open project's vernacular language tags (the default one included): the picker asks which when there are two or more. */
  vernaculars?(): readonly string[];
  /** The engines up or starting now, each with its own project's vernacular tags and default tag. Never starts one. */
  loadedEngines(): readonly PolicyEngineRef[];
  /** The open project's engine, started if it is not up; a failure is shown by the host. */
  engine(): Promise<PanGlossEngine | undefined>;
  /** Fires when a grammar comes up, after a start or a restart. */
  engineReady: vscode.Event<void>;
  /** The `set` requests for the folder's files for these tags, read fresh from disk (the same read a serve gets at start). */
  requestsFor(vernacular: readonly string[], defaultTag: string | undefined): TextPolicyRequest[];
  log(line: string): void;
  /** Shared workspace inputs coordinator (owned by `extension.ts`). */
  inputs?: WorkspaceInputs | undefined;
}

/**
 * **Vern: Text Policy** (vern#523): thin VS Code QuickPick/command/watcher adapter over `TextPolicyController`.
 */
export function register(context: vscode.ExtensionContext, deps: TextPolicyDeps): void {
  const controller = new TextPolicyController({
    workspaceFolder: deps.workspaceFolder,
    loadedEngines: deps.loadedEngines,
    requestsFor: deps.requestsFor,
    patchPolicy: async (request) => {
      const engine = await deps.engine();
      if (!engine) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            message:
              "No PanGloss engine is available to edit the text policy. Open a project first.",
          },
        };
      }
      if (!engine.patchTextPolicy) {
        return {
          ok: false,
          error: {
            code: "unsupported_op",
            message: "This PanGloss cannot edit text policies; update PanGloss.",
          },
        };
      }
      return engine.patchTextPolicy(request);
    },
    warn: (message, target) => {
      if (!target) {
        void vscode.window.showWarningMessage(message);
        return;
      }
      const open = "Open File";
      void vscode.window.showWarningMessage(message, open).then(
        async (picked) => {
          if (picked !== open) return;
          try {
            await openRefusedFile(target.path, target.location);
          } catch (e) {
            deps.log(
              `Vern text policy: could not open ${target.path}: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        },
        (e: unknown) => {
          deps.log(
            `Vern text policy: warning action failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        },
      );
    },
    log: deps.log,
    inputs: deps.inputs,
  });

  type Item = vscode.QuickPickItem & {
    key?: NonWordRuleKey;
    on?: boolean;
    open?: boolean;
    list?: ListId;
    menu?: ListMenuItem;
    /** The row of a prompt that takes what was typed (or nothing, when an empty answer is allowed). */
    use?: true;
    back?: true;
  };

  const toAskItems = (items: AskPromptItem[]): Item[] =>
    items.map((i) => ({
      label: i.label,
      ...(i.kind === "use" ? { use: true as const } : { back: true as const }),
      ...(i.alwaysShow ? { alwaysShow: true } : {}),
    }));

  const listItems = (rows: ListRow[]): Item[] => [
    { label: "Lists (pick one to change it)", kind: vscode.QuickPickItemKind.Separator } as Item,
    ...rows.map(
      (r): Item => ({
        label: `$(list-unordered) ${r.label}`,
        description: listRowDescription(r),
        list: r.id,
      }),
    ),
  ];

  const itemsOf = (
    rows: RuleRow[],
    lists: ListRow[],
    o: TextPolicyOutcome | undefined,
    tag: string,
    problem?: string,
  ): Item[] => [
    ...(problem ? [{ label: `$(warning) ${problem}`, open: true } as Item] : []),
    ...rows.map(
      (r): Item => ({
        label: `$(${r.unset ? "dash" : r.on ? "check" : "circle-large-outline"}) ${r.label}`,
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
    ...(problem ? [] : listItems(lists)),
    ...(o
      ? [
          { label: "In the file only", kind: vscode.QuickPickItemKind.Separator } as Item,
          ...infoRows(o).map(
            (i): Item => ({
              label: i.label,
              description: `${i.value} · from ${ORIGIN_TEXT[i.origin]}`,
              open: true,
            }),
          ),
        ]
      : []),
    { label: "", kind: vscode.QuickPickItemKind.Separator },
    { label: `$(go-to-file) Open .pangloss/text-policy.${tag}.toml`, open: true },
  ];

  async function openFile(root: string, tag: string, location?: RefusalLocation): Promise<void> {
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
    await openRefusedFile(path, location);
  }

  /** Which language's file: the default one without a question when the project has one vernacular language. */
  async function chooseTag(defaultTag: string): Promise<string | undefined> {
    const all = policyTagChoices(defaultTag, deps.vernaculars?.());
    if (all.length < 2) return defaultTag;
    const picked = await vscode.window.showQuickPick<vscode.QuickPickItem>(
      all.map(
        (t): vscode.QuickPickItem => ({
          label: t,
          description: t === defaultTag ? "the project's default language" : "",
          detail: `.pangloss/text-policy.${t}.toml`,
        }),
      ),
      { title: "Vern: Text Policy", placeHolder: "Which language's text policy?" },
    );
    return picked?.label;
  }

  async function edit(arg?: {
    key?: NonWordRuleKey;
    /** Puts a value in a list as the picker's prompt does (for a keybinding or a test); the picker then shows the result. */
    add?: TextPolicyListAdd | TextPolicyListAdd[];
    /** Applies a list edit directly (reorder, update, add, remove, reset) through the same path as the picker. */
    edit?: ListEdit | ListEdit[];
  }): Promise<void> {
    const root = deps.workspaceFolder();
    if (!root) {
      void vscode.window.showWarningMessage(
        "Vern keeps the text policy in a folder. Open the folder that holds your project files (File > Open Folder), then try again.",
      );
      return;
    }
    const defaultTag = deps.defaultVernacular();
    if (!defaultTag) {
      void vscode.window.showWarningMessage("Vern: choose a FieldWorks project first.");
      return;
    }
    const tag = await chooseTag(defaultTag);
    if (!tag) return;
    // PanGloss holds the default language's policy in this session; another language's file is shown from the file
    // alone, and needs no engine.
    const held = tag === defaultTag;
    let engine: PanGlossEngine | undefined;
    let outcome: TextPolicyOutcome | undefined;
    if (held) {
      engine = await deps.engine();
      if (!engine) return;
      outcome = await controller.readPolicy(engine);
      if (!outcome) return;
    }

    const pick = vscode.window.createQuickPick<Item>();
    pick.title = "Vern: Text Policy";
    pick.matchOnDescription = true;

    let file = await controller.readFileState(root, tag);
    let closed = false;
    let renderedView: object | undefined;

    const render = async (): Promise<void> => {
      file = await controller.readFileState(root, tag);
      const view = picker.view;
      const changed = view !== renderedView;
      renderedView = view;
      if (view.kind === "main") {
        pick.title = "Vern: Text Policy";
        pick.placeholder = file.problem
          ? `Text policy for ${tag}: .pangloss/text-policy.${tag}.toml cannot be read`
          : outcome
            ? summaryLine(outcome, tag)
            : fileSummaryLine(tag, file.has);
        const lists = outcome ? listRows(outcome, file.deltas) : fileListRows(file.deltas);
        pick.items = outcome
          ? itemsOf(ruleRows(outcome), lists, outcome, tag)
          : itemsOf(
              file.problem ? [] : fileRuleRows(file.rules),
              lists,
              undefined,
              tag,
              file.problem,
            );
        return;
      }
      if (view.kind === "list") {
        const id = view.id;
        pick.title = `Vern: Text Policy · ${LIST_TEXT[id].label}`;
        if (changed) pick.value = "";
        const effective =
          outcome === undefined
            ? undefined
            : id === "joiners"
              ? (outcome.policy.segmentation.joiners ?? [])
              : id === "contactLanguages"
                ? (outcome.policy.contactLanguages.ordered ?? [])
                : [];
        pick.placeholder = listPlaceholder(id, tag, file.deltas[id], effective);
        pick.items = listMenu(
          id,
          file.deltas[id],
          id === "equivalences" ? (outcome ? [] : undefined) : effective,
          outcome ? effectiveEquivalences(outcome) : undefined,
        ).map((m) => ({
          label: m.label,
          ...(m.description ? { description: m.description } : {}),
          ...(m.buttons
            ? {
                buttons: m.buttons.map((b) => ({
                  iconPath: new vscode.ThemeIcon(b.icon),
                  tooltip: b.tooltip,
                })),
              }
            : {}),
          menu: m,
        }));
        return;
      }
      pick.title = `Vern: Text Policy · ${LIST_TEXT[view.id].label}`;
      pick.placeholder = view.text;
      if (changed) pick.value = view.initial ?? "";
      pick.items = toAskItems(picker.askItems(pick.value));
    };

    const hooks = {
      setBusy: (busy: boolean) => {
        pick.busy = busy;
      },
      show: async () => {
        // Not once the picker is closed: asking could start an idle serve again for nothing.
        if (closed) return;
        if (engine) outcome = (await controller.readPolicy(engine)) ?? outcome;
        await render();
      },
    };
    const picker = controller.createPicker(root, tag, hooks);

    await render();
    // Opened from a Words row: the switch of the rule that decided the word is the highlighted row.
    const first = arg?.key ? pick.items.find((i) => i.key === arg.key) : undefined;
    if (first) pick.activeItems = [first];

    if (arg?.add || arg?.edit) {
      const adds = arg.add ? (Array.isArray(arg.add) ? arg.add : [arg.add]) : [];
      const edits: ListEdit[] = [
        ...adds.map(
          (a): ListEdit =>
            "rule" in a
              ? { list: "equivalences", op: "add", rule: a.rule }
              : { list: a.list, op: "add", value: a.value },
        ),
        ...(arg.edit ? (Array.isArray(arg.edit) ? arg.edit : [arg.edit]) : []),
      ];
      for (const e of edits) await controller.applyList(root, tag, e, hooks);
      // Show the list just edited, with the rows next to it: the pictures show the feature, not the top of the list.
      const last = edits[edits.length - 1];
      const at = pick.items.find((i) => i.list === last?.list);
      if (at) pick.activeItems = [at];
    }

    await new Promise<void>((done) => {
      pick.onDidChangeValue(() => {
        if (picker.view.kind === "ask") pick.items = toAskItems(picker.askItems(pick.value));
      });
      pick.onDidAccept(() => {
        const item = pick.selectedItems[0];
        if (!item) return;
        if (picker.view.kind === "ask") {
          const kind = item.use ? "use" : item.back ? "back" : undefined;
          if (!kind) return;
          if (picker.acceptAsk(kind, pick.value)) {
            pick.value = "";
            void render();
          } else if (picker.view.kind === "ask") {
            void render();
          } else {
            pick.value = "";
          }
          return;
        }
        if (picker.view.kind === "list") {
          if (picker.acceptListMenu(item.menu) === "render") void render();
          return;
        }
        if (item.key) void controller.applyRule(root, tag, item.key, !item.on, hooks);
        else if (item.list) {
          if (picker.openList(item.list, file.deltas[item.list].byHand === true) === "byHand") {
            void vscode.window.showInformationMessage(
              `Vern: ${LIST_TEXT[item.list].label} is written by hand in .pangloss/text-policy.${tag}.toml; change it there.`,
            );
            return;
          }
          void render();
        } else if (item.open) void openFile(root, tag, file.problemLocation);
      });
      pick.onDidTriggerItemButton((e) => {
        if (e.item.key) void controller.applyRule(root, tag, e.item.key, undefined, hooks);
        else if (picker.view.kind === "list" && e.item.menu?.buttons && e.item.buttons) {
          const idx = e.item.buttons.indexOf(e.button);
          const btn = idx >= 0 ? e.item.menu.buttons[idx] : undefined;
          if (btn && picker.triggerListButton(btn) === "render") void render();
        }
      });
      pick.onDidHide(() => {
        closed = true;
        pick.dispose();
        done();
      });
      pick.show();
    });
  }

  context.subscriptions.push(
    deps.engineReady(() => controller.started()),
    vscode.commands.registerCommand(TEXT_POLICY_COMMAND, edit),
    watchPangloss(
      deps.workspaceFolder,
      "text-policy.*.toml",
      () => void controller.send(),
      controller.watchOptions(),
    ),
  );
}
