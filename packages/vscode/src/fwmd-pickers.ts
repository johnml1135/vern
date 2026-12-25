// The gloss and morpheme pickers of FieldWorks Markdown's Rich editor (#549): a QuickPick over PanGloss's
// `lexiconSearch` in the open project that holds the request's language. The rows, their order and "did you mean"
// are PanGloss's; nothing is matched, ranked or filtered here (ADR 0002).
import {
  type CostTable,
  chooseGrammar,
  type LexiconSearchRow,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
import type { FwmdApi, PickerRequest, PickerResult } from "@vern/extract/fwmd-api";
import type { WsInfo } from "@vern/fieldworks/types";
import type * as vscode from "vscode";
import type { ProjectNames } from "./project-names.ts";

export interface PickerGrammar {
  project: string;
  name: string;
  ws: readonly Pick<WsInfo, "id" | "kind">[];
}

/** The open projects as the pickers offer them, each under the name the rest of the window gives it. */
export function pickerGrammars(
  catalog: readonly { project: string }[],
  grammarOf: (project: string) => { index: { ws(): PickerGrammar["ws"] } } | undefined,
  names: Pick<ProjectNames, "label">,
): PickerGrammar[] {
  return catalog.flatMap(({ project }) => {
    const g = grammarOf(project);
    return g ? [{ project, name: names.label(project), ws: g.index.ws() }] : [];
  });
}

export interface PickerItem extends vscode.QuickPickItem {
  row?: LexiconSearchRow;
  /** Picking this line searches for the term. */
  didYouMean?: string;
  /** Picking this line runs Add Another FieldWorks Project. */
  addProject?: true;
  /** Picking this line runs Pick FieldWorks Project. */
  pickProject?: true;
}

export interface PickerHost {
  createQuickPick(): vscode.QuickPick<PickerItem>;
  projectChosen(): boolean;
  /** Vern's "Pick FieldWorks Project". */
  pickProject(): void;
  /** Vern's "Add Another FieldWorks Project". */
  addProject(): void;
  /** The icon of the button that does. */
  addIcon: vscode.QuickInputButton["iconPath"];
  /** The open projects, the chosen one first. */
  grammars(): Promise<readonly PickerGrammar[]>;
  engine(project: string): Promise<Result<PanGlossEngine>>;
  /** The keyboard's typing costs, as Find a Morpheme sends them. */
  costTable(engine: PanGlossEngine, grammar: PickerGrammar): Promise<CostTable | undefined>;
}

const NO_PROJECT = "No FieldWorks project is chosen.";
/** As many rows as Find a Morpheme asks for. */
const LIMIT = 50;

const message = (label: string): PickerItem => ({ label, alwaysShow: true });
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The project the example's dictionary is in: the one whose vernacular writing systems hold the example's language
 * (`exampleLang`), whatever language the picked cell is in. Without one, the line's language decides: a gloss's is an
 * analysis language and a morpheme's a vernacular one, so that kind is tried first. The chosen project wins among
 * several, and when no language is named.
 */
export function grammarFor(
  request: Pick<PickerRequest, "kind" | "lang" | "exampleLang">,
  grammars: readonly PickerGrammar[],
): PickerGrammar | undefined {
  const lang = request.exampleLang ?? request.lang;
  const kinds = request.exampleLang
    ? (["vern"] as const)
    : request.kind === "gloss"
      ? (["analysis", "vern"] as const)
      : (["vern", "analysis"] as const);
  for (const kind of kinds) {
    const choice = chooseGrammar(
      lang ? [lang] : [],
      grammars.map((g) => ({
        project: g.project,
        vernacular: g.ws.filter((w) => w.kind === kind).map((w) => w.id),
      })),
      grammars[0]?.project,
    );
    if (choice) return grammars.find((g) => g.project === choice.project);
  }
  return undefined;
}

const rowItem = (row: LexiconSearchRow): PickerItem => ({
  label: row.form,
  // The headword beside another of the entry's forms, as Find a Morpheme shows it.
  description: [
    row.citationForm && row.citationForm !== row.form ? `(${row.citationForm})` : "",
    row.gloss,
    row.category,
  ]
    .filter(Boolean)
    .join(" · "),
  // VS Code would otherwise hide a row PanGloss matched by gloss, allomorph or a typo.
  alwaysShow: true,
  row,
});

/**
 * The interlinear line's morpheme separators (`-`, `=`; FWMD spec R-L2-4) on either side of a morpheme. They are the
 * line's markup, not part of the form, so they are not searched for and the picked text keeps them.
 */
function separated(morpheme: string): { before: string; form: string; after: string } {
  const [, before = "", form = "", after = ""] = /^([-=]*)(.*?)([-=]*)$/s.exec(morpheme) ?? [];
  return { before, form, after };
}

/**
 * A gloss pick (the gloss and word class cells) leaves the morpheme as written. FWMD writes `guid` to `\sn`, so a
 * sense with no gloss gives none: the line's gloss would not be that sense's.
 */
function resultOf(
  row: LexiconSearchRow,
  kind: PickerRequest["kind"],
  before: string,
  after: string,
): PickerResult {
  const keep = (v: string) => `${before}${v}${after}`;
  return {
    ...(kind !== "gloss" && { text: keep(row.form) }),
    ...(row.gloss !== undefined && { gloss: keep(row.gloss) }),
    ...(row.category !== undefined && { pos: keep(row.category) }),
    ...(row.gloss !== undefined && row.senseGuid !== undefined && { guid: row.senseGuid }),
  };
}

/**
 * Shows the picker at once and resolves with the pick, or null when it is closed without one, or `gone` is aborted.
 */
export function pickFromLexicon(
  request: PickerRequest,
  host: PickerHost,
  gone?: AbortSignal,
): Promise<PickerResult | null> {
  const qp = host.createQuickPick();
  const what = request.kind === "gloss" ? "gloss" : "morpheme";
  qp.title = `Pick a ${what}`;
  qp.placeholder = "Type a form or a gloss";
  const { before, form, after } = separated(request.morpheme ?? "");
  qp.value = form || request.word || request.query || "";
  // Proposed API that VS Code honours: without it the typed text reorders PanGloss's rows.
  (qp as { sortByLabel?: boolean }).sortByLabel = false;

  let search: ((query: string) => Promise<void>) | undefined;
  let latest = 0;
  let running: AbortController | undefined;
  let closed = false;

  const say = (text: string) => {
    qp.items = [message(text)];
    qp.busy = false;
  };

  const sayNoProject = () => {
    qp.items = [
      {
        ...message(NO_PROJECT),
        detail: "Press Enter to pick a FieldWorks project",
        pickProject: true,
        buttons: [{ iconPath: host.addIcon, tooltip: "Pick a FieldWorks Project" }],
      },
    ];
    qp.busy = false;
  };

  const connect = async (): Promise<void> => {
    if (!host.projectChosen()) return sayNoProject();
    const grammars = await host.grammars();
    if (closed) return;
    if (grammars.length === 0) return sayNoProject();
    const grammar = grammarFor(request, grammars);
    if (!grammar) {
      qp.items = [
        {
          ...message(`No open project has the language "${request.exampleLang ?? request.lang}"`),
          detail: "Press Enter to add another FieldWorks project that has it",
          addProject: true,
          buttons: [{ iconPath: host.addIcon, tooltip: "Add Another FieldWorks Project" }],
        },
      ];
      qp.busy = false;
      return;
    }
    qp.title = `Pick a ${what} from ${grammar.name}`;
    qp.items = [message(`Loading the grammar of ${grammar.name}...`)];
    const got = await host.engine(grammar.project);
    if (closed) return;
    if (!got.ok) return say(`The grammar could not be loaded: ${got.error.message}`);
    const engine = got.value;
    if (!engine.lexiconSearch) return say("This PanGloss cannot search the dictionary.");
    const costTable = await host.costTable(engine, grammar);
    if (closed) return;

    search = async (query) => {
      const mine = ++latest;
      running?.abort();
      running = new AbortController();
      qp.busy = true;
      const res = await engine.lexiconSearch?.(query, {
        limit: LIMIT,
        signal: running.signal,
        ...(costTable && { costTable }),
      });
      // An answer for text the person has since changed is dropped.
      if (closed || mine !== latest || !res) return;
      if (!res.ok) return say(`The dictionary could not be searched: ${res.error.message}`);
      const { rows, didYouMean, totalMatched, stopReason } = res.value;
      const items = rows.map(rowItem);
      if (didYouMean !== null)
        items.unshift({ ...message(`Did you mean ${didYouMean}?`), didYouMean });
      if (rows.length === 0) items.push(message(`Nothing in ${grammar.name} matches "${query}".`));
      if (totalMatched > rows.length)
        items.push(message(`The first ${rows.length} of ${totalMatched}: type more to narrow.`));
      if (stopReason !== undefined)
        items.push(message(`PanGloss stopped early (${stopReason}): there may be more.`));
      qp.items = items;
      const current = request.currentGuid?.toLowerCase();
      const active = current
        ? items.find((i) => i.row?.senseGuid?.toLowerCase() === current)
        : undefined;
      if (active) qp.activeItems = [active];
      qp.busy = false;
    };
    await search(qp.value);
  };

  const failed = (e: unknown) => {
    if (!closed) say(`The dictionary could not be searched: ${reason(e)}`);
  };

  return new Promise((resolve) => {
    let picked: PickerResult | null = null;
    qp.onDidChangeValue((value) => void search?.(value).catch(failed));
    const close = () => qp.hide();
    const addProject = () => {
      qp.hide();
      host.addProject();
    };
    const pickProject = () => {
      qp.hide();
      host.pickProject();
    };
    qp.onDidTriggerItemButton(({ item }) => {
      if (item.addProject) addProject();
      if (item.pickProject) pickProject();
    });
    qp.onDidAccept(() => {
      // The rows shown are for older text until the running search answers.
      if (qp.busy) return;
      const item = qp.selectedItems[0] ?? qp.activeItems[0];
      if (item?.addProject) return addProject();
      if (item?.pickProject) return pickProject();
      if (item?.didYouMean !== undefined) {
        qp.value = item.didYouMean;
        void search?.(item.didYouMean).catch(failed);
      }
      if (!item?.row) return;
      picked = resultOf(item.row, request.kind, before, after);
      qp.hide();
    });
    qp.onDidHide(() => {
      closed = true;
      running?.abort();
      gone?.removeEventListener("abort", close);
      qp.dispose();
      resolve(picked);
    });
    qp.busy = true;
    qp.items = [message("Looking for the grammar...")];
    qp.show();
    gone?.addEventListener("abort", close, { once: true });
    void connect().catch(failed);
  });
}

/** Fills FieldWorks Markdown's gloss and morpheme pickers until disposed, which closes an open one. */
export function registerPickers(api: unknown, host: PickerHost): { dispose(): void } | undefined {
  const fwmd = api as Partial<FwmdApi> | undefined;
  if (typeof fwmd?.registerPicker !== "function") return undefined;
  const gone = new AbortController();
  const registered = (["gloss", "morpheme"] as const).map((kind) =>
    fwmd.registerPicker?.(kind, (request) => pickFromLexicon(request, host, gone.signal)),
  );
  return {
    dispose() {
      gone.abort();
      for (const r of registered) r?.dispose();
    },
  };
}
