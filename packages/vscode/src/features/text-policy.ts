import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type Equivalence,
  type ListDeltas,
  type ListEdit,
  type NonWordRuleKey,
  type PanGlossEngine,
  type PolicyListField,
  parseListDeltas,
  parseTextPolicyDelta,
  TextPolicyError,
  type TextPolicyOutcome,
  type TextPolicyRequest,
  textPolicyPath,
} from "@vern/engine";
import * as vscode from "vscode";
import { samePath } from "../spell-ignore.ts";
import {
  createPolicySync,
  type PolicyEngineRef,
  type Refusal,
  restorePolicyFile,
  writeNonWordRule,
  writePolicyList,
} from "../text-policy-sync.ts";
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
  listRowDescription,
  listRows,
  ORIGIN_TEXT,
  type RuleRow,
  ruleRows,
  summaryLine,
} from "../text-policy-view.ts";

/** A value put in a list by the command's argument, as the picker's prompt does. */
type ListAdd = { list: PolicyListField; value: string } | { rule: Equivalence };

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
}

/**
 * **Vern: Text Policy** (vern#523): shows the text policy PanGloss holds (`textPolicy`), where each switch comes from, and
 * turns the `[non_word_rules]` switches on or off by writing only that key to `.pangloss/text-policy.<language>.toml`.
 * The folder's files are watched: a change on disk (this picker, a hand edit, a pull) is sent to every engine that is up,
 * and the new `inputsStamp` rechecks what was checked. A serve that starts later reads the files itself; they are sent to
 * it again once it is up, because what it refused while loading is only in the log.
 */
export function register(context: vscode.ExtensionContext, deps: TextPolicyDeps): void {
  /** What each grammar's files said when they were last read for a send, by its tags. */
  const lastSent = new Map<string, string>();
  const keyOf = (tags: readonly string[], def: string | undefined) => `${tags.join(",")}|${def}`;
  const syncAll = createPolicySync({
    engines: () => deps.loadedEngines(),
    requestsFor: (tags, defaultTag) => {
      const requests = deps.requestsFor(tags, defaultTag);
      lastSent.set(keyOf(tags, defaultTag), JSON.stringify(requests));
      return requests;
    },
    log: (line) => deps.log(line),
  });

  /**
   * The files with a change that some grammar has not answered yet, by path: the text from before the oldest such
   * change, the text Vern wrote last, and how many changes lie between. A grammar still loading may refuse a change
   * after later ones were made on top of it, so a refusal goes back to `before`, not to the change before the last.
   */
  const unanswered = new Map<
    string,
    {
      tag: string;
      root: string;
      before: string | undefined;
      wrote: string | undefined;
      changes: number;
    }
  >();
  /**
   * Documents whose refusal says nothing any more: one already dealt with (the same refusal reaches every choice that
   * waited for that grammar), or one Vern has since written over before every grammar answered. It speaks again while
   * a file holds it: put back by hand, by a pull or by undo.
   */
  const undone = new Set<string>();
  /**
   * Refused documents already warned about, with the tag of their file, so that one refusal gives one warning however
   * many file events, grammars and restarts report it. A text no file holds any more is forgotten: put back, it is news
   * again.
   */
  const told = new Map<string, string | undefined>();
  /** One write at a time: a second one waits, so neither reads the file the other is changing. */
  let queue: Promise<void> = Promise.resolve();

  async function settle(answers: readonly Refusal[]): Promise<void> {
    // Another language's file waiting for its own session is not a change PanGloss turned down: it is kept (#673).
    const refused = answers.filter((r) => !r.otherLanguage);
    for (const [path, file] of unanswered) {
      const own = refused.filter((r) => r.document !== undefined && r.document === file.wrote);
      if (own.length === 0) continue;
      unanswered.delete(path);
      undone.add(file.wrote as string);
      const put = await restorePolicyFile(file.root, file.tag, file.before, file.wrote);
      if (put) await syncAll();
      const name = `.pangloss/text-policy.${file.tag}.toml`;
      const [what, how] =
        file.changes === 1
          ? ["that change", `The file is unchanged (${name}).`]
          : ["the text policy", `Vern undid your last ${file.changes} changes to ${name}.`];
      void vscode.window.showWarningMessage(
        `Vern: PanGloss did not take ${what}: ${own.map((r) => r.message).join(" ")} ${
          put ? how : `${name} changed meanwhile, so Vern left it as it is.`
        }`,
      );
    }
    if (refused.length === 0 && told.size === 0) return;
    // The text each file holds now, with the tag in its name.
    const inForce = new Map<string | undefined, string>();
    for (const e of deps.loadedEngines())
      for (const tag of new Set([...e.vernacular, ...(e.defaultTag ? [e.defaultTag] : [])]))
        for (const r of deps.requestsFor([tag], tag))
          inForce.set((r as { document?: string }).document, tag);
    // Read by the file's own tag, not from the grammars that are up: with PanGloss stopped, the file still holds it.
    for (const [document, tag] of told) {
      const held = tag
        ? deps
            .requestsFor([tag], tag)
            .some((r) => (r as { document?: string }).document === document)
        : inForce.has(document);
      if (!held) told.delete(document);
    }
    const others = new Map<string | undefined, string>();
    for (const { document, message } of refused) {
      if (document !== undefined) {
        if (told.has(document) || (undone.has(document) && !inForce.has(document))) continue;
      }
      const tag = inForce.get(document);
      const file = tag ? `.pangloss/text-policy.${tag}.toml` : "a text policy file";
      others.set(document, `${file}: ${message}`);
    }
    for (const document of others.keys())
      if (document !== undefined) told.set(document, inForce.get(document));
    if (others.size > 0)
      void vscode.window.showWarningMessage(
        `Vern: PanGloss did not take ${[...others.values()].join(" ")}`,
      );
  }

  /** What the watcher's send is refused is said too: a hand edit, a pull or an undo has nobody else to say it. */
  async function send(): Promise<void> {
    const hear = (refused: Refusal[]): void => {
      // Behind the writes already queued, so the picker's own refusal is dealt with by the picker's rules first.
      queue = queue.then(async () => {
        try {
          await settle(refused);
        } catch (e) {
          deps.log(`Vern text policy: ${(e as Error).message}`);
        }
      });
    };
    hear(await syncAll(hear));
  }

  const sendIfIn = (parent: string): void => {
    const root = deps.workspaceFolder();
    // A folder other than the first is not what PanGloss holds.
    if (!root || samePath(parent) !== samePath(root)) return;
    void send();
  };
  const changed = (uri: vscode.Uri): void => sendIfIn(dirname(dirname(uri.fsPath)));
  const watcher = vscode.workspace.createFileSystemWatcher("**/.pangloss/text-policy.*.toml");
  // The folder itself too: VS Code can report nothing for a file that arrives with a new folder (a first pull), and
  // reports only the folder when the folder goes (#682). PanGloss answers `changed: false` for what it holds.
  const folder = vscode.workspace.createFileSystemWatcher("**/.pangloss");
  const moved = (uri: vscode.Uri): void => sendIfIn(dirname(uri.fsPath));
  /**
   * A folder put in the place of another reports only that `.pangloss` changed. Anything written in it may report the
   * same, Vern's own files included, so this sends only when the policy files are not as last sent.
   */
  const replaced = (uri: vscode.Uri): void => {
    const changedFiles = deps
      .loadedEngines()
      .some(
        (e) =>
          JSON.stringify(deps.requestsFor(e.vernacular, e.defaultTag)) !==
          lastSent.get(keyOf(e.vernacular, e.defaultTag)),
      );
    if (changedFiles) moved(uri);
  };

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

  /** What the file says about the switches and the lists; `problem` when it cannot be read. */
  interface FileState {
    rules: Partial<Record<NonWordRuleKey, boolean>>;
    deltas: ListDeltas;
    problem?: string;
    has: boolean;
  }
  async function readFileState(root: string, tag: string): Promise<FileState> {
    let text: string | undefined;
    try {
      text = await readFile(textPolicyPath(root, tag), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        return {
          rules: {},
          deltas: parseListDeltas(undefined),
          problem: `${(e as Error).message}: fix .pangloss/text-policy.${tag}.toml`,
          has: true,
        };
    }
    try {
      return {
        rules: text === undefined ? {} : parseTextPolicyDelta(text).nonWordRules,
        deltas: parseListDeltas(text),
        has: text !== undefined,
      };
    } catch (e) {
      return {
        rules: {},
        deltas: parseListDeltas(undefined),
        problem: `${(e as Error).message}: fix .pangloss/text-policy.${tag}.toml`,
        has: true,
      };
    }
  }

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

  /** Which language's file: the default one without a question when the project has one vernacular language. */
  async function chooseTag(defaultTag: string): Promise<string | undefined> {
    const all = [...new Set([defaultTag, ...(deps.vernaculars?.() ?? [])])].filter(
      // `default` is the file name for no language: no session holds it.
      (t) => t !== "" && t !== "default",
    );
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
    add?: ListAdd | ListAdd[];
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
      outcome = await get(engine);
      if (!outcome) return;
    }

    const pick = vscode.window.createQuickPick<Item>();
    pick.title = "Vern: Text Policy";
    pick.matchOnDescription = true;

    /** The picker is on the settings, on one list's menu, or asking for a value. */
    type View =
      | { kind: "main" }
      | { kind: "list"; id: ListId }
      | { kind: "ask"; id: ListId; text: string; optional: boolean; then(value: string): void };
    let view: View = { kind: "main" };
    let file = await readFileState(root, tag);

    const render = async (): Promise<void> => {
      file = await readFileState(root, tag);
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
        pick.placeholder = `${LIST_TEXT[id].label} for ${tag}: pick a value to take it out, or add one`;
        const effective =
          outcome === undefined
            ? undefined
            : id === "joiners"
              ? (outcome.policy.segmentation.joiners ?? [])
              : id === "contactLanguages"
                ? (outcome.policy.contactLanguages.ordered ?? [])
                : [];
        pick.items = listMenu(
          id,
          file.deltas[id],
          id === "equivalences" ? (outcome ? [] : undefined) : effective,
          outcome ? effectiveEquivalences(outcome) : undefined,
        ).map((m) => ({
          label: m.label,
          ...(m.description ? { description: m.description } : {}),
          menu: m,
        }));
        return;
      }
      pick.title = `Vern: Text Policy · ${LIST_TEXT[view.id].label}`;
      pick.placeholder = view.text;
      pick.items = askItems(pick.value);
    };

    const askItems = (typed: string): Item[] => {
      const back: Item = { label: "$(arrow-left) Back", back: true };
      if (view.kind !== "ask") return [back];
      if (typed !== "")
        return [{ label: `$(check) Use ${typed}`, use: true, alwaysShow: true }, back];
      return view.optional
        ? [{ label: "$(check) Leave this empty", use: true, alwaysShow: true }, back]
        : [back];
    };

    /** Takes the next typed answer from the picker's own text box: a second input box would close the picker. */
    const ask = (
      id: ListId,
      text: string,
      optional: boolean,
      then: (value: string) => void,
    ): void => {
      view = { kind: "ask", id, text, optional, then };
      pick.value = "";
      void render();
    };

    await render();
    // Opened from a Words row: the switch of the rule that decided the word is the highlighted row.
    const first = arg?.key ? pick.items.find((i) => i.key === arg.key) : undefined;
    if (first) pick.activeItems = [first];

    let closed = false;
    /** Runs a write, hands the files to every engine that is up, and shows what PanGloss now holds. */
    const apply = (
      write: () => Promise<{ before: string | undefined; after: string | undefined }>,
    ): Promise<void> => {
      const show = async (): Promise<void> => {
        // Not once the picker is closed: asking could start an idle serve again for nothing.
        if (closed) return;
        if (engine) outcome = (await get(engine)) ?? outcome;
        await render();
      };
      const run = async (): Promise<void> => {
        pick.busy = true;
        try {
          const { before, after } = await write();
          const path = textPolicyPath(root, tag);
          if (before !== after) {
            const held = unanswered.get(path);
            // A text Vern did not write lies between (a hand edit, a pull): that is not Vern's to undo.
            const earlier = held?.wrote === before ? held : undefined;
            // Written over either way, so its refusal is no longer news.
            if (held?.wrote !== undefined) undone.add(held.wrote);
            unanswered.set(path, {
              tag,
              root,
              before: earlier ? earlier.before : before,
              wrote: after,
              changes: (earlier?.changes ?? 0) + 1,
            });
            if (after !== undefined) undone.delete(after);
          }
          const answered = () => {
            if (unanswered.get(path)?.wrote === after) unanswered.delete(path);
          };
          const loading = deps.loadedEngines().some((e) => e.engine.state.kind === "loading");
          const refused = await syncAll((late, last) => {
            // Behind the writes already queued, this one included.
            queue = queue.then(async () => {
              try {
                await settle(late);
                if (last) answered();
                await show();
              } catch (e) {
                deps.log(`Vern text policy: ${(e as Error).message}`);
              }
            });
          });
          await settle(refused);
          if (!loading) answered();
          await show();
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
      queue = queue.then(run);
      return queue;
    };
    const applyRule = (key: NonWordRuleKey, value: boolean | undefined): Promise<void> =>
      apply(() => writeNonWordRule(root, tag, key, value));
    const applyList = (edit: ListEdit): Promise<void> =>
      apply(() => writePolicyList(root, tag, edit));

    /** The prompt for a value to put in (or take out of) a string list. */
    const askValue = (id: Exclude<ListId, "equivalences">, op: "add" | "remove"): void =>
      ask(
        id,
        op === "add"
          ? LIST_TEXT[id].prompt
          : `Type the ${LIST_TEXT[id].one} of the list from before to remove, then press Enter.`,
        false,
        (value) => {
          view = { kind: "list", id };
          void applyList({ list: id, op, value });
        },
      );

    /** The four answers of a rule, one after the other; the note may be empty. */
    const askRule = (): void =>
      ask(
        "equivalences",
        "A short name for the rule, such as saltillo, then press Enter.",
        false,
        (id) =>
          ask("equivalences", "The spelling to replace, then press Enter.", false, (from) =>
            ask("equivalences", "What to read it as instead, then press Enter.", false, (to) =>
              ask(
                "equivalences",
                "A note for the next person (optional), then press Enter.",
                true,
                (note) => {
                  view = { kind: "list", id: "equivalences" };
                  void applyList({
                    list: "equivalences",
                    op: "add",
                    rule: { id, from, to, ...(note !== "" ? { note } : {}) },
                  });
                },
              ),
            ),
          ),
      );

    if (arg?.add) {
      const adds = Array.isArray(arg.add) ? arg.add : [arg.add];
      for (const a of adds)
        await applyList(
          "rule" in a
            ? { list: "equivalences", op: "add", rule: a.rule }
            : { list: a.list, op: "add", value: a.value },
        );
      // Show the list just added to, with the rows next to it: the pictures show the feature, not the top of the list.
      const last = adds[adds.length - 1];
      const at = pick.items.find(
        (i) => i.list === (last && "rule" in last ? "equivalences" : last?.list),
      );
      if (at) pick.activeItems = [at];
    }

    await new Promise<void>((done) => {
      pick.onDidChangeValue(() => {
        if (view.kind === "ask") pick.items = askItems(pick.value);
      });
      pick.onDidAccept(() => {
        const item = pick.selectedItems[0];
        if (!item) return;
        if (view.kind === "ask") {
          if (item.use) view.then(pick.value);
          else if (item.back) {
            view = { kind: "list", id: view.id };
            pick.value = "";
            void render();
          }
          return;
        }
        if (view.kind === "list") {
          const m = item.menu;
          const id = view.id;
          if (!m || m.action === "info") return;
          if (m.action === "back") {
            view = { kind: "main" };
            void render();
          } else if (m.action === "add") {
            if (id === "equivalences") askRule();
            else askValue(id, "add");
          } else if (m.action === "drop") {
            if (id === "equivalences")
              ask(
                id,
                "Type the name of the rule from before to remove, then press Enter.",
                false,
                (name) => {
                  view = { kind: "list", id };
                  void applyList({ list: "equivalences", op: "remove", id: name });
                },
              );
            else askValue(id, "remove");
          } else if (m.edit) void applyList(m.edit);
          return;
        }
        if (item.key) void applyRule(item.key, !item.on);
        else if (item.list) {
          const rows = file.deltas[item.list];
          if (rows.byHand) {
            void vscode.window.showInformationMessage(
              `Vern: ${LIST_TEXT[item.list].label} is written by hand in .pangloss/text-policy.${tag}.toml; change it there.`,
            );
            return;
          }
          view = { kind: "list", id: item.list };
          void render();
        } else if (item.open) void openFile(root, tag);
      });
      pick.onDidTriggerItemButton((e) => {
        if (e.item.key) void applyRule(e.item.key, undefined);
      });
      pick.onDidHide(() => {
        closed = true;
        pick.dispose();
        done();
      });
      pick.show();
    });
  }

  /** A file already wrong when a grammar starts is refused during the load, so it is asked about again (#674). */
  const started = (): void => {
    const some = deps
      .loadedEngines()
      .some((e) => deps.requestsFor(e.vernacular, e.defaultTag).length > 0);
    if (some) void send();
  };

  context.subscriptions.push(
    deps.engineReady(started),
    vscode.commands.registerCommand(TEXT_POLICY_COMMAND, edit),
    watcher,
    watcher.onDidChange(changed),
    watcher.onDidCreate(changed),
    watcher.onDidDelete(changed),
    folder,
    folder.onDidCreate(moved),
    folder.onDidChange(replaced),
    folder.onDidDelete(moved),
  );
}
