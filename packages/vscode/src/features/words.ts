import {
  type Acceptor,
  type CatalogProject,
  type CheckVerdict,
  classifyOwnWords,
  compileWordPattern,
  type Occurrence,
  type PanGlossEngine,
  type Result,
  type SourceFile,
  type SpellEngine,
  scriptsOfTags,
  type WordClass,
  type WorkspaceWords,
  workspaceWordforms,
} from "@vern/engine";
import * as vscode from "vscode";
import type { LanguageHost } from "../language-host.ts";
import { inScope, type ReportScope, scopedScan } from "../word-report.ts";
import {
  type GroupView,
  type LanguageView,
  ScanInvalidator,
  SharedScan,
  type WordGroupKey,
  type WordRow,
  WordsController,
  type WordsDeps as WordsControllerDeps,
} from "../words-controller.ts";
import type { SearchFeature } from "./search.ts";

export const WORDS_VIEW = "vern.words";

export interface WordsDeps {
  search: SearchFeature;
  languages: LanguageHost;
  /** What a span can be routed to, as last synced. */
  catalog(): Promise<CatalogProject[]>;
  defaultProject(): string | undefined;
  /** A project's engine, loaded on first use (reading a language's words needs its segmenter). */
  engineFor(project: string): Promise<Result<PanGlossEngine>>;
  /** An engine that is ready now; nothing is started. Other languages are asked only through these. */
  loadedEngine(project: string): PanGlossEngine | undefined;
  nameOf(project: string): string;
  /** The spell engine of a project on the squiggles' shared cache, and the ignore lists. */
  spell: {
    spellEngine(project: string): Promise<SpellEngine | undefined>;
    ignoredWords(root: string, lang: string | undefined): Promise<ReadonlySet<string>>;
    onIgnoreChanged: vscode.Event<string>;
  };
  /** Languages with an installed Hunspell pack, and whether the loaded PanGloss takes them. */
  dictionaryTags(): string[];
  dictionaryFlag(): boolean | Promise<boolean>;
  onProjectChanged: vscode.Event<void>;
  log(line: string): void;
}

export interface WordsFeature {
  controller: WordsController;
  /**
   * Another controller over the same reading (workspace scan, verdicts, other languages, ignore lists) with its
   * own filter, for views that count words their own way (the Root finder). `changed` is called as it moves.
   */
  createController(changed: () => void): WordsController;
  /**
   * A controller for the word report: the same reading, narrowed to a scope. It reuses the scan the Words view or
   * the Root finder already made and reads the workspace once only when there is none; nothing is scanned twice.
   */
  reportController(scope: ReportScope, changed: () => void): WordsController;
  /**
   * The source files of a scope, for the report's morpheme search only (the scan keeps wordforms, not text):
   * a morpheme asks PanGloss about each word's parse, which needs the files' own spans.
   */
  filesIn(scope: ReportScope, signal: AbortSignal): Promise<ScopedFiles | undefined>;
  /** When the scan the views and the report share finished reading; undefined when none is in hand. */
  scannedAt(): Date | undefined;
  /** A saved, renamed, deleted or new file made the shared scan stale and it was dropped. */
  onScanInvalidated: vscode.Event<void>;
}

export interface ScopedFiles {
  files: SourceFile[];
  uris: ReadonlyMap<string, vscode.Uri>;
}

type Node =
  | { kind: "language"; view: LanguageView }
  | { kind: "group"; project: string | undefined; group: GroupView }
  | { kind: "word"; project: string | undefined; group: WordGroupKey; row: WordRow };

const GROUP_LABEL: Record<WordGroupKey, string> = {
  unknown: "Unknown",
  accepted: "Accepted",
  "other-language": "Other language",
  ignored: "Ignored",
  undecided: "Not decided",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The Words view (#135): workspace wordforms per language, grouped by where they stand, with a regex filter. */
export function register(context: vscode.ExtensionContext, deps: WordsDeps): WordsFeature {
  /** Where each file of the last scan was read from, so a click can open it. */
  let uris: ReadonlyMap<string, vscode.Uri> = new Map();
  const treeChanged = new vscode.EventEmitter<Node | undefined>();
  let ignoreCase = false;

  /** One scan for the tree and the Root finder: neither reads the workspace twice. */
  const shared = new SharedScan();
  const readWorkspace = async (signal: AbortSignal): Promise<Result<WorkspaceWords>> => {
    {
      const ws = await deps.search.workspace(signal);
      const sources = await deps.languages.sourcesResolver();
      const catalog = await deps.catalog();
      if (!ws || !sources || catalog.length === 0)
        return {
          ok: false,
          error: { code: "no_project", message: "pick a FieldWorks project first" },
        };
      uris = ws.uris;
      const defaultProject = deps.defaultProject();
      return workspaceWordforms(ws.files, {
        routing: {
          catalog,
          ...(defaultProject ? { defaultProject } : {}),
          sources: (file) =>
            sources({ path: ws.uris.get(file.path)?.fsPath ?? file.path, text: file.text }),
          segmenterOf: (project) => deps.engineFor(project),
        },
        code: ws.code,
        signal,
      });
    }
  };

  const reading: Pick<WordsControllerDeps, "scan" | "generation" | "classify" | "labelOf" | "log"> =
    {
      scan: (signal, fresh) => shared.get(readWorkspace, signal, fresh),
      generation: () => shared.generation,
      async classify(project, words, signal): Promise<Result<Map<string, WordClass>>> {
        if (project === undefined) {
          // No grammar covers these spans: another language, unless on the (default-language) ignore list.
          const ignored = await ignoredFor([]);
          return {
            ok: true,
            value: new Map(
              words.map((w) => [w, ignored.has(w.normalize("NFC")) ? "ignored" : "other-language"]),
            ),
          };
        }
        const spell = await deps.spell.spellEngine(project);
        if (!spell)
          return {
            ok: false,
            error: { code: "engine_unavailable", message: `no engine for ${deps.nameOf(project)}` },
          };
        const catalog = await deps.catalog();
        const tags = catalog.find((c) => c.project === project)?.vernacular ?? [];
        const ignored = await ignoredFor(tags);
        return classifyOwnWords(
          words,
          {
            verdicts: (w, s) => spell.verdicts(w, s),
            acceptors: await acceptorsFor(project, spell, catalog, tags),
            ignored,
            scripts: scriptsOfTags(tags),
          },
          signal,
        );
      },
      labelOf: (project) => (project ? deps.nameOf(project) : "No grammar for the span's language"),
      log: deps.log,
    };
  const controller = new WordsController({
    ...reading,
    changed: () => {
      render();
      treeChanged.fire(undefined);
    },
  });

  /** The ignore lists of every workspace folder for the default language and each of `tags`. */
  async function ignoredFor(tags: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const folder of vscode.workspace.workspaceFolders ?? [])
      for (const lang of [undefined, ...tags])
        for (const w of await deps.spell.ignoredWords(folder.uri.fsPath, lang)) out.add(w);
    return out;
  }

  /** Other loaded languages and installed dictionaries: asked only about words this grammar rejected. */
  async function acceptorsFor(
    project: string,
    spell: SpellEngine,
    catalog: readonly CatalogProject[],
    ownTags: readonly string[],
  ): Promise<Acceptor[]> {
    const out: Acceptor[] = [];
    const accepted = (m: Map<string, CheckVerdict>, source?: "dictionary") =>
      new Set(
        [...m]
          .filter(([, v]) => v.status === "accepted" && (!source || v.source === source))
          .map(([w]) => w),
      );
    for (const other of catalog) {
      // Loaded languages only: a view must not start a serve per language to answer "is it French".
      if (other.project === project || !deps.loadedEngine(other.project)) continue;
      const engine = await deps.spell.spellEngine(other.project);
      if (!engine) continue;
      out.push({
        label: deps.nameOf(other.project),
        async accepts(words, signal) {
          const r = await engine.verdicts(words, signal);
          return r.ok ? { ok: true, value: accepted(r.value) } : r;
        },
      });
    }
    if (await deps.dictionaryFlag()) {
      for (const tag of deps.dictionaryTags()) {
        if (ownTags.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
        out.push({
          label: `${tag} dictionary`,
          async accepts(words, signal) {
            if (!spell.dictionariesAvailable) return { ok: true, value: new Set() };
            const r = await spell.verdicts(words, signal, [tag]);
            return r.ok ? { ok: true, value: accepted(r.value, "dictionary") } : r;
          },
        });
      }
    }
    return out;
  }

  const tree: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: treeChanged.event,
    getChildren(n) {
      const v = controller.view();
      if (!n) return v.languages.map((view): Node => ({ kind: "language", view }));
      if (n.kind === "language")
        return n.view.groups.map(
          (group): Node => ({ kind: "group", project: n.view.project, group }),
        );
      if (n.kind === "group")
        return n.group.words.map(
          (row): Node => ({ kind: "word", project: n.project, group: n.group.key, row }),
        );
      return [];
    },
    getTreeItem(n) {
      if (n.kind === "language") {
        const item = new vscode.TreeItem(n.view.label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `lang:${n.view.project ?? ""}`;
        item.description = plural(
          n.view.groups.reduce((a, g) => a + g.words.length, 0),
          "word",
        );
        return item;
      }
      if (n.kind === "group") {
        const item = new vscode.TreeItem(
          GROUP_LABEL[n.group.key],
          n.group.words.length === 0
            ? vscode.TreeItemCollapsibleState.None
            : n.group.key === "unknown"
              ? vscode.TreeItemCollapsibleState.Expanded
              : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `group:${n.project ?? ""}:${n.group.key}`;
        item.description = `${plural(n.group.words.length, "word")}, ${plural(n.group.tokens, "token")}`;
        return item;
      }
      const item = new vscode.TreeItem(n.row.word, vscode.TreeItemCollapsibleState.None);
      item.id = `word:${n.project ?? ""}:${n.group}:${n.row.word}`;
      item.description = String(n.row.count);
      item.tooltip = `${n.row.word}: ${plural(n.row.count, "occurrence")}`;
      item.command = {
        command: "vern.words.open",
        title: "Show occurrences",
        arguments: [{ project: n.project, word: n.row.word }],
      };
      return item;
    },
  };

  const treeView = vscode.window.createTreeView<Node>(WORDS_VIEW, {
    treeDataProvider: tree,
    showCollapseAll: true,
  });

  /** The view's message line: progress, the filter, and any error; an invalid regex is shown here, never thrown. */
  function render(): void {
    const v = controller.view();
    const f =
      v.filter.pattern === ""
        ? undefined
        : `/${v.filter.pattern}/u${ignoreCase ? " (ignore case)" : ""}`;
    treeView.description = f;
    treeView.message = v.error
      ? `Error: ${v.error}`
      : v.status === "scanning"
        ? "Reading the workspace..."
        : v.status === "checking"
          ? "Checking words..."
          : v.status === "idle"
            ? "Not read yet."
            : v.truncated > 0
              ? `${plural(v.truncated, "distinct word")} left out (the wordform limit).`
              : v.languages.length === 0
                ? "No words found."
                : undefined;
    void vscode.commands.executeCommand("setContext", "vern.words.ignoreCase", ignoreCase);
    void vscode.commands.executeCommand(
      "setContext",
      "vern.words.filtered",
      v.filter.pattern !== "",
    );
  }

  const apply = () =>
    controller.setFilter({ pattern: controller.filter.pattern, caseInsensitive: ignoreCase });

  async function showOccurrences(arg: { project?: string; word: string }): Promise<void> {
    const found = controller.wordform(arg.project, arg.word);
    if (!found || found.occurrences.length === 0) return;
    const pick =
      found.occurrences.length === 1
        ? found.occurrences[0]
        : (
            await vscode.window.showQuickPick(
              found.occurrences.map((o) => ({
                label: `${o.path}:${o.line + 1}`,
                description: `column ${o.column + 1}`,
                o,
              })),
              {
                title: `${arg.word}: ${found.count} occurrences${found.count > found.occurrences.length ? ` (first ${found.occurrences.length} listed)` : ""}`,
              },
            )
          )?.o;
    if (pick) await open(pick);
  }

  async function open(o: Occurrence): Promise<void> {
    const uri = uris.get(o.path);
    if (!uri) return;
    await vscode.window.showTextDocument(uri, {
      selection: new vscode.Range(o.line, o.column, o.line, o.column + (o.end - o.start)),
      viewColumn: vscode.ViewColumn.One,
    });
  }

  let started = false;
  const ensureStarted = () => {
    if (started || controller.view().status !== "idle") return;
    started = true;
    void controller.refresh();
  };

  // Edits to the files the scan read make it stale: every view and the report read again at their next use.
  const invalidated = new vscode.EventEmitter<void>();
  const invalidator = new ScanInvalidator({
    known: () => [...uris.values()].map((u) => u.fsPath),
    invalidate() {
      shared.reset();
      invalidated.fire();
      if (started) void controller.refresh();
    },
  });

  context.subscriptions.push(
    treeView,
    treeChanged,
    invalidated,
    { dispose: () => invalidator.dispose() },
    vscode.workspace.onDidSaveTextDocument((d) => invalidator.touch([d.uri.fsPath])),
    vscode.workspace.onDidDeleteFiles((e) => invalidator.touch(e.files.map((u) => u.fsPath))),
    vscode.workspace.onDidRenameFiles((e) => {
      invalidator.touch(e.files.map((f) => f.oldUri.fsPath));
      invalidator.created();
    }),
    vscode.workspace.onDidCreateFiles(() => invalidator.created()),
    { dispose: () => controller.dispose() },
    // Nothing is read until the view is first shown: a scan reads every file and may start serves.
    treeView.onDidChangeVisibility((e) => e.visible && ensureStarted()),
    deps.onProjectChanged(() => {
      shared.reset();
      controller.invalidate();
      started = false;
      if (treeView.visible) ensureStarted();
    }),
    deps.spell.onIgnoreChanged((word) => {
      if (started) void controller.reclassify(word);
    }),
    vscode.commands.registerCommand("vern.words.refresh", () => {
      started = true;
      return controller.refresh();
    }),
    vscode.commands.registerCommand("vern.words.filter", async (arg?: { pattern?: string }) => {
      const pattern =
        arg?.pattern ??
        (await vscode.window.showInputBox({
          title: "Vern: Filter Words",
          prompt:
            "A JavaScript regular expression (Unicode mode) over each word, NFC normalised. Empty shows every word.",
          value: controller.filter.pattern,
          validateInput: (v) => {
            const t = compileWordPattern({ pattern: v });
            return t.ok ? undefined : t.error.message;
          },
        }));
      if (pattern === undefined) return;
      started = true;
      await controller.setFilter({ pattern, caseInsensitive: ignoreCase });
    }),
    vscode.commands.registerCommand("vern.words.clearFilter", () => {
      started = true;
      return controller.setFilter({ pattern: "", caseInsensitive: ignoreCase });
    }),
    vscode.commands.registerCommand("vern.words.ignoreCase", () => {
      ignoreCase = true;
      started = true;
      return apply();
    }),
    vscode.commands.registerCommand("vern.words.matchCase", () => {
      ignoreCase = false;
      started = true;
      return apply();
    }),
    vscode.commands.registerCommand("vern.words.open", showOccurrences),
  );
  render();
  return {
    controller,
    scannedAt: () => shared.scannedAt,
    onScanInvalidated: invalidated.event,
    createController: (changed) => new WordsController({ ...reading, changed }),
    reportController(scope, changed) {
      const keep =
        scope.kind === "workspace"
          ? undefined
          : (path: string) => {
              const uri = uris.get(path);
              return uri !== undefined && inScope(scope, uri.fsPath);
            };
      return new WordsController({
        ...reading,
        scan: scopedScan(shared, readWorkspace, keep),
        changed,
      });
    },
    async filesIn(scope, signal) {
      const ws = await deps.search.workspace(signal);
      if (!ws) return undefined;
      const files = ws.files.filter((f) => {
        const uri = ws.uris.get(f.path);
        return uri !== undefined && inScope(scope, uri.fsPath);
      });
      return { files, uris: ws.uris };
    },
  };
}
