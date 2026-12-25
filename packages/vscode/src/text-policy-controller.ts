import { readFile } from "node:fs/promises";
import {
  type Equivalence,
  type ListDeltas,
  type ListEdit,
  listEditToTextPolicyEdit,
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
import { type RefusalLocation, refusalLocation } from "./refusal-location.ts";
import {
  createPolicySync,
  type PolicyEngineRef,
  type PolicyPatcher,
  type Refusal,
  restorePolicyFile,
  writePolicyPatch,
} from "./text-policy-sync.ts";
import {
  LIST_TEXT,
  type ListId,
  type ListMenuButton,
  type ListMenuItem,
} from "./text-policy-view.ts";
import { type InputWatchOptions, RefusalDedupe, WorkspaceInputs } from "./workspace-inputs.ts";

/** A value put in a list by the command's argument, as the picker's prompt does. */
export type TextPolicyListAdd = { list: PolicyListField; value: string } | { rule: Equivalence };

/** What a policy file says about switches and lists; `problem` when it cannot be read. */
export interface PolicyFileState {
  rules: Partial<Record<NonWordRuleKey, boolean>>;
  deltas: ListDeltas;
  problem?: string;
  /** Structured 1-based line and Unicode scalar column of a refusal (`PanGloss #1586`). */
  problemLocation?: RefusalLocation;
  has: boolean;
}

/** The picker is on the settings, on one list's menu, or asking for a value. */
export type PolicyPickerView =
  | { kind: "main" }
  | { kind: "list"; id: ListId }
  | {
      kind: "ask";
      id: ListId;
      text: string;
      optional: boolean;
      initial?: string;
      then(value: string): void;
    };

export interface AskPromptItem {
  kind: "use" | "back";
  label: string;
  alwaysShow?: true;
}

export interface TextPolicyControllerDeps {
  /** The first workspace folder, where `.pangloss/text-policy.<language>.toml` lives (PanGloss holds one policy per session). */
  workspaceFolder(): string | undefined;
  /** The engines up or starting now, each with its own project's vernacular tags and default tag. Never starts one. */
  loadedEngines(): readonly PolicyEngineRef[];
  /** The `set` requests for the folder's files for these tags, read fresh from disk (the same read a serve gets at start). */
  requestsFor(vernacular: readonly string[], defaultTag: string | undefined): TextPolicyRequest[];
  /** Patches a `pangloss-text-policy/v1` document through PanGloss (`mode: "patch"`, `#1746`). */
  patchPolicy: PolicyPatcher;
  /** Shows a warning message to the person, optionally with a refused file target to open at its location. */
  warn(message: string, target?: { path: string; location?: RefusalLocation }): void;
  log(line: string): void;
  /** Shared workspace inputs coordinator; defaults to a private instance. */
  inputs?: WorkspaceInputs | undefined;
  /** Test seam for reading a policy file; defaults to `readFile`. */
  readFile?: ((path: string, encoding: "utf8") => Promise<string>) | undefined;
}

interface UnansweredWrite {
  tag: string;
  root: string;
  before: string | undefined;
  wrote: string | undefined;
  changes: number;
}

export interface PolicyApplyHooks {
  setBusy(busy: boolean): void;
  show(): Promise<void>;
}

/** Read the switches and list deltas of `.pangloss/text-policy.<tag>.toml`, turning read/parse failures into `problem`. */
export async function readPolicyFileState(
  root: string,
  tag: string,
  read: (path: string, encoding: "utf8") => Promise<string> = (p, enc) => readFile(p, enc),
): Promise<PolicyFileState> {
  let text: string | undefined;
  try {
    text = await read(textPolicyPath(root, tag), "utf8");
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

/** Language tags the picker should offer (deduped, omitting `""` and `"default"` which no session holds). */
export function policyTagChoices(
  defaultTag: string,
  vernaculars: readonly string[] = [],
): string[] {
  return [...new Set([defaultTag, ...vernaculars])].filter((t) => t !== "" && t !== "default");
}

const keyOf = (tags: readonly string[], def: string | undefined, project?: string) =>
  `${project ?? ""}|${tags.join(",")}|${def}`;

/**
 * Pure/vscode-free state machine for a single open Text Policy picker session (`main` / `list` / `ask`).
 */
export class TextPolicyPickerState {
  #view: PolicyPickerView = { kind: "main" };
  readonly #applyList: (edit: ListEdit) => Promise<void>;

  constructor(applyList: (edit: ListEdit) => Promise<void>) {
    this.#applyList = applyList;
  }

  get view(): PolicyPickerView {
    return this.#view;
  }

  openMain(): void {
    this.#view = { kind: "main" };
  }

  openList(id: ListId, byHand: boolean): "opened" | "byHand" {
    if (byHand) return "byHand";
    this.#view = { kind: "list", id };
    return "opened";
  }

  ask(
    id: ListId,
    text: string,
    optional: boolean,
    then: (value: string) => void,
    initial?: string,
  ): void {
    this.#view = {
      kind: "ask",
      id,
      text,
      optional,
      ...(initial !== undefined ? { initial } : {}),
      then,
    };
  }

  askItems(typed: string): AskPromptItem[] {
    const back: AskPromptItem = { kind: "back", label: "$(arrow-left) Back" };
    if (this.#view.kind !== "ask") return [back];
    if (typed !== "")
      return [{ kind: "use", label: `$(check) Use ${typed}`, alwaysShow: true }, back];
    return this.#view.optional
      ? [{ kind: "use", label: "$(check) Leave this empty", alwaysShow: true }, back]
      : [back];
  }

  acceptAsk(kind: "use" | "back", typed: string): boolean {
    if (this.#view.kind !== "ask") return false;
    if (kind === "use") {
      this.#view.then(typed);
      return false;
    }
    this.#view = { kind: "list", id: this.#view.id };
    return true;
  }

  askValue(id: Exclude<ListId, "equivalences">, op: "add" | "remove"): void {
    this.ask(
      id,
      op === "add"
        ? LIST_TEXT[id].prompt
        : `Type the ${LIST_TEXT[id].one} of the list from before to remove, then press Enter.`,
      false,
      (value) => {
        this.#view = { kind: "list", id };
        void this.#applyList({ list: id, op, value });
      },
    );
  }

  askRule(): void {
    this.ask(
      "equivalences",
      "A short name for the rule, such as saltillo, then press Enter.",
      false,
      (id) =>
        this.ask("equivalences", "The spelling to replace, then press Enter.", false, (from) =>
          this.ask("equivalences", "What to read it as instead, then press Enter.", false, (to) =>
            this.ask(
              "equivalences",
              "A note for the next person (optional), then press Enter.",
              true,
              (note) => {
                this.#view = { kind: "list", id: "equivalences" };
                void this.#applyList({
                  list: "equivalences",
                  op: "add",
                  rule: { id, from, to, ...(note !== "" ? { note } : {}) },
                });
              },
            ),
          ),
        ),
    );
  }

  askDropRule(): void {
    this.ask(
      "equivalences",
      "Type the name of the rule from before to remove, then press Enter.",
      false,
      (name) => {
        this.#view = { kind: "list", id: "equivalences" };
        void this.#applyList({ list: "equivalences", op: "remove", id: name });
      },
    );
  }

  askEditRule(rule: Equivalence): void {
    this.ask(
      "equivalences",
      `What to read "${rule.from}" as instead, then press Enter.`,
      false,
      (to) =>
        this.ask(
          "equivalences",
          "A note for the next person (optional), then press Enter.",
          true,
          (note) => {
            this.#view = { kind: "list", id: "equivalences" };
            void this.#applyList({
              list: "equivalences",
              op: "update",
              rule: {
                id: rule.id,
                from: rule.from,
                to,
                ...(note !== "" ? { note } : {}),
              },
            });
          },
          rule.note ?? "",
        ),
      rule.to,
    );
  }

  triggerListButton(button: ListMenuButton): "render" | "ignore" {
    if (this.#view.kind !== "list") return "ignore";
    if (button.action === "editRule" && button.rule) {
      this.askEditRule(button.rule);
      return "render";
    }
    if (button.action === "edit" && button.edit) {
      void this.#applyList(button.edit);
    }
    return "ignore";
  }

  acceptListMenu(menu: ListMenuItem | undefined): "render" | "ignore" {
    if (this.#view.kind !== "list" || !menu || menu.action === "info") return "ignore";
    const id = this.#view.id;
    if (menu.action === "back") {
      this.#view = { kind: "main" };
      return "render";
    }
    if (menu.action === "add") {
      if (id === "equivalences") this.askRule();
      else this.askValue(id, "add");
      return "render";
    }
    if (menu.action === "drop") {
      if (id === "equivalences") this.askDropRule();
      else this.askValue(id, "remove");
      return "render";
    }
    if (menu.edit) void this.#applyList(menu.edit);
    return "ignore";
  }
}

/**
 * vscode-free controller owning `.pangloss/text-policy.*.toml` syncing, refusal deduplication (`RefusalDedupe`),
 * serialized writes, and rollback/undo across ready and loading grammars (#601, #656, #660, #673, #674, #697).
 */
export class TextPolicyController {
  readonly #deps: TextPolicyControllerDeps;
  readonly #inputs: WorkspaceInputs;
  readonly #syncAll: (late?: (refused: Refusal[], last: boolean) => unknown) => Promise<Refusal[]>;
  /**
   * The files with a change that some grammar has not answered yet, by path: the text from before the oldest such
   * change, the text Vern wrote last, and how many changes lie between. A grammar still loading may refuse a change
   * after later ones were made on top of it, so a refusal goes back to `before`, not to the change before the last.
   */
  readonly #unanswered = new Map<string, UnansweredWrite>();
  /**
   * Refusal suppression shared across file events, restarts, and grammars:
   * - `undone`: documents rolled back or overwritten (silent while no file holds them; speak again if put back).
   * - `told`: refused documents already warned about, keyed with their file tag (forgotten once no file holds them).
   */
  readonly #dedupe = new RefusalDedupe();
  /** Latest structured refusal per language tag (`PanGloss #1586`), matched against the file text before jumping. */
  readonly #refusedByTag = new Map<
    string,
    { document: string; message: string; location?: RefusalLocation }
  >();
  /** One write at a time: a second one waits, so neither reads the file the other is changing. */
  #queue: Promise<void> = Promise.resolve();

  constructor(deps: TextPolicyControllerDeps) {
    this.#deps = deps;
    this.#inputs = deps.inputs ?? new WorkspaceInputs();
    this.#syncAll = createPolicySync({
      engines: () => deps.loadedEngines(),
      requestsFor: (tags, defaultTag) => deps.requestsFor(tags, defaultTag),
      onSent: (project, tags, defaultTag, requests) => {
        this.#inputs.noteSent(
          "text-policy",
          keyOf(tags, defaultTag, project),
          JSON.stringify(requests),
          { project, isPath: false },
        );
      },
      log: (line) => deps.log(line),
    });
  }

  /** Options passed to `watchPangloss(..., "text-policy.*.toml", ...)`. */
  watchOptions(): InputWatchOptions {
    return this.#inputs.textPolicyWatchOptions({
      folder: () => this.#deps.workspaceFolder(),
      engines: () => this.#deps.loadedEngines(),
      keyOf,
      snapshotFor: (tags, defaultTag) => JSON.stringify(this.#deps.requestsFor(tags, defaultTag)),
    });
  }

  /** Reads one policy file's switches and list deltas, attaching any matching structured refusal location. */
  async readFileState(root: string, tag: string): Promise<PolicyFileState> {
    const state = await readPolicyFileState(root, tag, this.#deps.readFile);
    const held = this.#refusedByTag.get(tag);
    if (!held?.location || !state.has) return state;
    try {
      const read = this.#deps.readFile ?? ((p: string, enc: "utf8") => readFile(p, enc));
      const text = await read(textPolicyPath(root, tag), "utf8");
      if (text === held.document) return { ...state, problemLocation: held.location };
    } catch {
      // File changed or vanished; skip stale location.
    }
    return state;
  }

  /** Fetches the effective policy currently held by `engine`, warning on unsupported op or error. */
  async readPolicy(engine: PanGlossEngine): Promise<TextPolicyOutcome | undefined> {
    const r = await engine.textPolicy?.({});
    if (!r) {
      this.#deps.warn("Vern: this PanGloss cannot show a text policy; update Vern.");
      return undefined;
    }
    if (!r.ok) {
      this.#deps.warn(`Vern: ${r.error.message}`);
      return undefined;
    }
    return r.value;
  }

  /**
   * Settles refusals returned by ready or loading engines: rolls back unanswered writes whose document was refused,
   * prunes told documents that are no longer on disk, and warns once for every remaining refused document.
   */
  async settle(answers: readonly Refusal[]): Promise<void> {
    // Another language's file waiting for its own session is not a change PanGloss turned down: it is kept (#673).
    const refused = answers.filter((r) => !r.otherLanguage);
    for (const [path, file] of this.#unanswered) {
      const own = refused.filter((r) => r.document !== undefined && r.document === file.wrote);
      if (own.length === 0) continue;
      this.#unanswered.delete(path);
      this.#dedupe.markUndone(file.wrote as string);
      const put = await restorePolicyFile(file.root, file.tag, file.before, file.wrote);
      if (put) await this.#syncAll();
      const name = `.pangloss/text-policy.${file.tag}.toml`;
      const [what, how] =
        file.changes === 1
          ? ["that change", `The file is unchanged (${name}).`]
          : ["the text policy", `Vern undid your last ${file.changes} changes to ${name}.`];
      const firstLoc = own.map(refusalLocation).find((l): l is RefusalLocation => l !== undefined);
      this.#deps.warn(
        `Vern: PanGloss did not take ${what}: ${own.map((r) => r.message).join(" ")} ${
          put ? how : `${name} changed meanwhile, so Vern left it as it is.`
        }`,
        !put
          ? { path, ...(firstLoc ? { location: firstLoc } : {}) }
          : file.before !== undefined
            ? { path }
            : undefined,
      );
    }
    if (refused.length === 0 && this.#dedupe.toldCount === 0 && this.#refusedByTag.size === 0)
      return;
    // The text each file holds now, with the tag in its name.
    const inForce = new Map<string | undefined, string>();
    for (const e of this.#deps.loadedEngines())
      for (const tag of new Set([...e.vernacular, ...(e.defaultTag ? [e.defaultTag] : [])]))
        for (const r of this.#deps.requestsFor([tag], tag))
          inForce.set((r as { document?: string }).document, tag);
    // Keep only tag refusals whose document is still on disk.
    for (const [tag, entry] of this.#refusedByTag) {
      const still = this.#deps
        .requestsFor([tag], tag)
        .some((r) => (r as { document?: string }).document === entry.document);
      if (!still) this.#refusedByTag.delete(tag);
    }
    for (const r of refused) {
      const tag = inForce.get(r.document);
      if (!tag || r.document === undefined) continue;
      const prev = this.#refusedByTag.get(tag);
      const loc = refusalLocation(r) ?? (prev?.document === r.document ? prev.location : undefined);
      this.#refusedByTag.set(tag, {
        document: r.document,
        message: r.message,
        ...(loc ? { location: loc } : {}),
      });
    }
    // Read by the file's own tag, not from the grammars that are up: with PanGloss stopped, the file still holds it.
    this.#dedupe.prune((document, tag) =>
      tag
        ? this.#deps
            .requestsFor([tag], tag)
            .some((r) => (r as { document?: string }).document === document)
        : inForce.has(document),
    );
    const others = new Map<
      string | undefined,
      { text: string; tag?: string | undefined; location?: RefusalLocation | undefined }
    >();
    for (const r of refused) {
      const { document, message } = r;
      if (document !== undefined && this.#dedupe.isSuppressed(document, inForce.has(document)))
        continue;
      const tag = inForce.get(document);
      const file = tag ? `.pangloss/text-policy.${tag}.toml` : "a text policy file";
      const loc = refusalLocation(r);
      const existing = others.get(document);
      others.set(document, {
        text: `${file}: ${message}`,
        tag,
        location: existing?.location ?? loc,
      });
    }
    for (const document of others.keys())
      if (document !== undefined) this.#dedupe.markTold(document, inForce.get(document));
    if (others.size > 0) {
      const root = this.#deps.workspaceFolder();
      const only = others.size === 1 ? [...others.values()][0] : undefined;
      const target =
        root && only?.tag
          ? {
              path: textPolicyPath(root, only.tag),
              ...(only.location ? { location: only.location } : {}),
            }
          : undefined;
      this.#deps.warn(
        `Vern: PanGloss did not take ${[...others.values()].map((o) => o.text).join(" ")}`,
        target,
      );
    }
  }

  /** What the watcher's send is refused is said too: a hand edit, a pull or an undo has nobody else to say it. */
  async send(): Promise<void> {
    const hear = (refused: Refusal[]): void => {
      // Behind the writes already queued, so the picker's own refusal is dealt with by the picker's rules first.
      this.#queue = this.#queue.then(async () => {
        try {
          await this.settle(refused);
        } catch (e) {
          this.#deps.log(`Vern text policy: ${(e as Error).message}`);
        }
      });
    };
    hear(await this.#syncAll(hear));
  }

  /** A file already wrong when a grammar starts is refused during the load, so it is asked about again (#674). */
  started(): void {
    const some = this.#deps
      .loadedEngines()
      .some((e) => this.#deps.requestsFor(e.vernacular, e.defaultTag).length > 0);
    if (some) void this.send();
  }

  /** Runs a serialized write, syncs all engines, and settles refusals (including late refusals from loading engines). */
  apply(
    root: string,
    tag: string,
    write: () => Promise<{ before: string | undefined; after: string | undefined }>,
    hooks: PolicyApplyHooks,
  ): Promise<void> {
    const run = async (): Promise<void> => {
      hooks.setBusy(true);
      try {
        const { before, after } = await write();
        const path = textPolicyPath(root, tag);
        if (before !== after) {
          const held = this.#unanswered.get(path);
          // A text Vern did not write lies between (a hand edit, a pull): that is not Vern's to undo.
          const earlier = held?.wrote === before ? held : undefined;
          // Written over either way, so its refusal is no longer news.
          if (held?.wrote !== undefined) this.#dedupe.markUndone(held.wrote);
          this.#unanswered.set(path, {
            tag,
            root,
            before: earlier ? earlier.before : before,
            wrote: after,
            changes: (earlier?.changes ?? 0) + 1,
          });
          if (after !== undefined) this.#dedupe.rearm(after);
        }
        const answered = () => {
          if (this.#unanswered.get(path)?.wrote === after) this.#unanswered.delete(path);
        };
        const loading = this.#deps.loadedEngines().some((e) => e.engine.state.kind === "loading");
        const refused = await this.#syncAll((late, last) => {
          // Behind the writes already queued, this one included.
          this.#queue = this.#queue.then(async () => {
            try {
              await this.settle(late);
              if (last) answered();
              await hooks.show();
            } catch (e) {
              this.#deps.log(`Vern text policy: ${(e as Error).message}`);
            }
          });
        });
        await this.settle(refused);
        if (!loading) answered();
        await hooks.show();
      } catch (e) {
        this.#deps.log(`Vern text policy: ${(e as Error).message}`);
        const fix = `Fix .pangloss/text-policy.${tag}.toml, then try again.`;
        if (e instanceof TextPolicyError) {
          const location = refusalLocation(e);
          this.#deps.warn(`Vern: ${e.message}. ${fix}`, {
            path: textPolicyPath(root, tag),
            ...(location ? { location } : {}),
          });
        } else {
          this.#deps.warn(`Vern: could not write the text policy: ${(e as Error).message}`);
        }
      } finally {
        hooks.setBusy(false);
      }
    };
    this.#queue = this.#queue.then(run);
    return this.#queue;
  }

  applyRule(
    root: string,
    tag: string,
    key: NonWordRuleKey,
    value: boolean | undefined,
    hooks: PolicyApplyHooks,
  ): Promise<void> {
    return this.apply(
      root,
      tag,
      () =>
        writePolicyPatch(
          root,
          tag,
          [{ op: "setNonWordRule", key, value: value ?? null }],
          this.#deps.patchPolicy,
        ),
      hooks,
    );
  }

  applyList(root: string, tag: string, edit: ListEdit, hooks: PolicyApplyHooks): Promise<void> {
    return this.apply(
      root,
      tag,
      () => writePolicyPatch(root, tag, [listEditToTextPolicyEdit(edit)], this.#deps.patchPolicy),
      hooks,
    );
  }

  /** Creates a picker view-state session bound to `root`/`tag`. */
  createPicker(root: string, tag: string, hooks: PolicyApplyHooks): TextPolicyPickerState {
    return new TextPolicyPickerState((edit) => this.applyList(root, tag, edit, hooks));
  }

  /** Waits for any queued write/settle work to finish (useful in tests). */
  get idle(): Promise<void> {
    return this.#queue;
  }
}
