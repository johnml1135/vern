// The gloss, morpheme and dictionary link pickers of FieldWorks Markdown's Rich editor (#549): a QuickPick over PanGloss's
// `lexiconSearch` in the open project that holds the request's language. The rows, their order and "did you mean"
// are PanGloss's; nothing is matched, ranked or filtered here (ADR 0002).

import type { FwmdApi, PickerRequest, PickerResult } from "@fwmd/editor/vscode-api";
import {
  type CostTable,
  canLexiconEntry,
  chooseGrammar,
  type LexiconEntryItem,
  type LexiconSearchRow,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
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
  /** Shows a non-blocking hint (e.g. when a picked gloss belongs to another entry than the written morpheme). */
  info?(text: string): void;
}

const NO_PROJECT = "No FieldWorks project is chosen.";
/** As many rows as Find a Morpheme asks for. */
const LIMIT = 50;

const message = (label: string): PickerItem => ({ label, alwaysShow: true });
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The project the example's dictionary is in: the one whose vernacular writing systems hold the example's language
 * (`exampleLang`), whatever language the picked cell is in. Without one, the line's language decides: a gloss's is an
 * analysis language and a morpheme's or link's a vernacular one, so that kind is tried first. The chosen project wins
 * among several, and when no language is named. A dictionary link falls back to the chosen project when no open
 * project holds `request.lang`, because links can be inserted from prose in any writing system.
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
  return request.kind === "link" ? grammars[0] : undefined;
}

/**
 * Resolves the gloss text and writing system to display/write for a row. Matches `requestedGlossWs` case-insensitively
 * against `row.glosses` keys (skipping empty strings) to match BCP 47 and PanGloss semantics; otherwise uses `row.gloss`
 * and flags fallback when `row.glossWs` differs.
 */
function glossOf(
  row: LexiconSearchRow,
  requestedGlossWs?: string,
): { text: string | undefined; ws: string | undefined; fallback: boolean } {
  if (requestedGlossWs !== undefined && row.glosses !== undefined) {
    const want = requestedGlossWs.toLowerCase();
    for (const [k, v] of Object.entries(row.glosses)) {
      if (k.toLowerCase() === want && v !== "") {
        return { text: v, ws: k, fallback: false };
      }
    }
  }
  const text = row.gloss;
  const ws = row.glossWs;
  const fallback =
    text !== undefined &&
    requestedGlossWs !== undefined &&
    ws !== undefined &&
    ws.toLowerCase() !== requestedGlossWs.toLowerCase();
  return { text, ws, fallback };
}

function headOf(row: LexiconSearchRow): string {
  return row.headword || row.lexemeForm || row.citationForm || row.form;
}

/**
 * The entry's display label: PanGloss's headword (citation form or lexeme form), with plain homograph digits appended
 * when above zero (without doubling if the headword already ends with them).
 */
function labelOf(row: LexiconSearchRow): string {
  const head = headOf(row);
  if (row.homograph !== undefined && row.homograph > 0 && !head.endsWith(String(row.homograph))) {
    return `${head}${row.homograph}`;
  }
  return head;
}

const rowItem = (row: LexiconSearchRow, requestedGlossWs?: string): PickerItem => {
  const head = headOf(row);
  const gloss = glossOf(row, requestedGlossWs);
  const glossText =
    gloss.text !== undefined
      ? gloss.fallback && gloss.ws !== undefined
        ? `${gloss.text} [${gloss.ws}]`
        : gloss.text
      : "";
  return {
    label: labelOf(row),
    // Show the matched form beside the headword when they differ (e.g. an allomorph or affixed form).
    description: [row.form && row.form !== head ? `(${row.form})` : "", glossText, row.category]
      .filter(Boolean)
      .join(" · "),
    // VS Code would otherwise hide a row PanGloss matched by gloss, allomorph or a typo.
    alwaysShow: true,
    row,
  };
};

/** Exact entry GUIDs matched on a form-bearing field (never gloss or feature), as PanGloss reports them. */
function exactEntryGuidsOf(rows: readonly LexiconSearchRow[]): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (
      r.matchKind === "exact" &&
      r.matchedField !== "gloss" &&
      r.matchedField !== "feature" &&
      r.entryGuid
    ) {
      out.add(r.entryGuid.toLowerCase());
    }
  }
  return out;
}

/**
 * The interlinear line's morpheme separators (`-`, `=`; FWMD spec R-L2-4) on either side of a morpheme. They are the
 * line's markup, not part of the form, so they are not searched for and the picked text keeps them.
 */
function separated(morpheme: string): { before: string; form: string; after: string } {
  const [, before = "", form = "", after = ""] = /^([-=]*)(.*?)([-=]*)$/s.exec(morpheme) ?? [];
  return { before, form, after };
}

/**
 * Chooses the form written by Pick Morpheme: prefers `lexemeForm` (avoiding allomorph or circumfix display forms),
 * and preserves PanGloss's leading/trailing affix marker when picking into an unhyphenated cell.
 */
function writableForm(row: LexiconSearchRow, before: string, after: string): string {
  const base = row.lexemeForm || row.form;
  if (before === "" && after === "" && row.form !== base && !base.includes("...")) {
    const lead = !/^[-=]/.test(base) ? (/^([-=])/.exec(row.form)?.[1] ?? "") : "";
    const trail = !/[-=]$/.test(base) ? (/([-=])$/.exec(row.form)?.[1] ?? "") : "";
    return `${lead}${base}${trail}`;
  }
  return base;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: FWMD R-L3-1 requires percent-encoding ASCII control chars in lexicon href segments.
const LINK_HREF_UNSAFE = /[\x00-\x1f\x7f "%#()/<>?\\]/g;

/**
 * Builds a FieldWorks Markdown dictionary link href (`/lexicon/<headword>` with optional `(<homograph>)`, FWMD spec
 * R-L3-1). Keeps Unicode letters literal and percent-encodes only URL/path-breaking ASCII characters and embedded
 * parentheses so they cannot collide with the homograph suffix.
 */
export function lexiconLinkHref(headword: string, homograph?: number): string {
  const encoded = headword.replace(
    LINK_HREF_UNSAFE,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
  const suffix = homograph !== undefined && homograph > 0 ? `(${homograph})` : "";
  return `/lexicon/${encoded}${suffix}`;
}

/**
 * Dictionary links target entries rather than senses, so keep only the first (highest-ranked) row per `entryGuid`
 * while preserving rows that carry no `entryGuid`.
 */
function dedupeByEntry(rows: readonly LexiconSearchRow[]): LexiconSearchRow[] {
  const seen = new Set<string>();
  const out: LexiconSearchRow[] = [];
  for (const r of rows) {
    if (r.entryGuid) {
      const key = r.entryGuid.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(r);
  }
  return out;
}

function pickWsValue(
  map: Readonly<Record<string, string>> | undefined,
  preferred: readonly string[],
): { ws: string; text: string } | undefined {
  if (!map) return undefined;
  for (const want of preferred) {
    const lower = want.toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (k.toLowerCase() === lower && v !== "") return { ws: k, text: v };
    }
  }
  for (const [k, v] of Object.entries(map)) {
    if (v !== "") return { ws: k, text: v };
  }
  return undefined;
}

function rowFromLexiconEntry(
  item: LexiconEntryItem,
  grammar: PickerGrammar,
): LexiconSearchRow | undefined {
  const vernWs = grammar.ws.filter((w) => w.kind === "vern").map((w) => w.id);
  const analysisWs = grammar.ws.filter((w) => w.kind === "analysis").map((w) => w.id);
  const head = pickWsValue(item.headword, vernWs)?.text;
  const lexeme = pickWsValue(item.lexemeForm, vernWs)?.text;
  const citation = pickWsValue(item.citationForm, vernWs)?.text;
  const form = head ?? lexeme ?? citation ?? "";
  if (!form) return undefined;
  const sense = item.senses[0];
  const gloss = pickWsValue(sense?.gloss, analysisWs);
  const category = pickWsValue(sense?.posAbbr, analysisWs)?.text;
  return {
    entryGuid: item.id,
    ...(sense?.id !== undefined && { senseGuid: sense.id }),
    kind: "root",
    form,
    ...(lexeme !== undefined && { lexemeForm: lexeme }),
    ...(head !== undefined && { headword: head }),
    ...(citation !== undefined && { citationForm: citation }),
    ...(item.homograph !== undefined && { homograph: item.homograph }),
    ...(gloss !== undefined && { gloss: gloss.text, glossWs: gloss.ws }),
    ...(sense?.gloss !== undefined && { glosses: sense.gloss }),
    ...(category !== undefined && { category }),
    matchedField: "form",
    matchedSpans: [],
    score: 0,
  };
}

/**
 * A gloss pick (the gloss and word class cells) leaves the morpheme as written. A morpheme pick writes the lexeme form
 * when PanGloss supplies it (avoiding allomorph or circumfix display forms). FWMD writes `guid` to `\sn`, so a sense
 * with no gloss gives none: the line's gloss would not be that sense's. A link pick returns `{ href, text, guid, title }`
 * for the entry itself (no `gloss`/`pos`).
 */
function resultOf(
  row: LexiconSearchRow,
  kind: PickerRequest["kind"],
  before: string,
  after: string,
  requestedGlossWs?: string,
): PickerResult {
  if (kind === "link") {
    const head = headOf(row);
    const title = glossOf(row).text;
    return {
      href: lexiconLinkHref(head, row.homograph),
      text: head,
      ...(row.entryGuid !== undefined && row.entryGuid !== "" && { guid: row.entryGuid }),
      ...(title !== undefined && title !== "" && { title }),
    };
  }
  const keep = (v: string) => `${before}${v}${after}`;
  const gloss = glossOf(row, requestedGlossWs).text;
  return {
    ...(kind !== "gloss" && { text: keep(writableForm(row, before, after)) }),
    ...(gloss !== undefined && { gloss: keep(gloss) }),
    ...(row.category !== undefined && { pos: keep(row.category) }),
    ...(gloss !== undefined && row.senseGuid !== undefined && { guid: row.senseGuid }),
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
  const isLink = request.kind === "link";
  const what = isLink ? "dictionary entry" : request.kind === "gloss" ? "gloss" : "morpheme";
  qp.title = `Pick a ${what}`;
  qp.placeholder = "Type a form or a gloss";
  const { before, form, after } = isLink
    ? { before: "", form: "", after: "" }
    : separated(request.morpheme ?? "");
  const initialQuery = isLink ? (request.query ?? "") : form || request.word || request.query || "";
  // For gloss picks, `request.lang` is the gloss line's analysis WS; for morpheme picks it is vernacular.
  // PanGloss rejects empty/whitespace `glossWs` with `bad_request`.
  const trimmedLang = request.lang?.trim();
  const requestedGlossWs = request.kind === "gloss" && trimmedLang ? trimmedLang : undefined;
  qp.value = initialQuery;
  // Proposed API that VS Code honours: without it the typed text reorders PanGloss's rows.
  (qp as { sortByLabel?: boolean }).sortByLabel = false;

  let search: ((query: string) => Promise<void>) | undefined;
  let activeEngine: PanGlossEngine | undefined;
  let writtenFormExact: { guids: Set<string>; complete: boolean } | undefined;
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
    activeEngine = engine;
    const costTable = await host.costTable(engine, grammar);
    if (closed) return;

    search = async (query) => {
      const mine = ++latest;
      running?.abort();
      running = new AbortController();
      const signal = running.signal;
      qp.busy = true;
      const res = await engine.lexiconSearch?.(query, {
        limit: LIMIT,
        signal,
        ...(requestedGlossWs !== undefined && { glossWs: requestedGlossWs }),
        ...(costTable && { costTable }),
      });
      // An answer for text the person has since changed is dropped.
      if (closed || mine !== latest || !res) return;
      if (!res.ok) return say(`The dictionary could not be searched: ${res.error.message}`);
      const { rows, didYouMean, totalMatched, stopReason } = res.value;
      if (!isLink && form && query === form && writtenFormExact === undefined) {
        writtenFormExact = {
          guids: exactEntryGuidsOf(rows),
          complete: totalMatched <= rows.length,
        };
      }
      const visibleRows = isLink ? dedupeByEntry(rows) : rows;
      const items = visibleRows.map((r) => rowItem(r, requestedGlossWs));
      const currentGuid = request.currentGuid?.trim();
      const current = currentGuid ? currentGuid.toLowerCase() : undefined;
      let active = current
        ? items.find((i) =>
            isLink
              ? i.row?.entryGuid?.toLowerCase() === current
              : i.row?.senseGuid?.toLowerCase() === current,
          )
        : undefined;
      let pinnedItem: PickerItem | undefined;
      if (current && !active && currentGuid && query === initialQuery) {
        if (isLink) {
          // Hydrate a recorded entry outside the first LIMIT rows via lexiconEntry (#549).
          if (canLexiconEntry(engine)) {
            const pinnedRes = await engine.lexiconEntry({ entryIds: [currentGuid], signal });
            if (closed || mine !== latest) return;
            const entry = pinnedRes.ok
              ? pinnedRes.value.entries.find((e) => e.id.toLowerCase() === current)
              : undefined;
            const pinnedRow = entry ? rowFromLexiconEntry(entry, grammar) : undefined;
            if (pinnedRow) {
              pinnedItem = rowItem(pinnedRow);
              active = pinnedItem;
            }
          }
        } else {
          // When the recorded sense falls outside the first LIMIT rows, fetch it by GUID rather than guessing (#643).
          const pinnedRes = await engine.lexiconSearch?.("", {
            senseGuids: [currentGuid],
            limit: 1,
            signal,
            ...(requestedGlossWs !== undefined && { glossWs: requestedGlossWs }),
          });
          if (closed || mine !== latest) return;
          const pinnedRow = pinnedRes?.ok ? pinnedRes.value.rows[0] : undefined;
          if (pinnedRow) {
            pinnedItem = rowItem(pinnedRow, requestedGlossWs);
            active = pinnedItem;
          }
        }
      }
      if (didYouMean !== null)
        items.unshift({ ...message(`Did you mean ${didYouMean}?`), didYouMean });
      if (pinnedItem) items.unshift(pinnedItem);
      if (rows.length === 0 && !pinnedItem)
        items.push(message(`Nothing in ${grammar.name} matches "${query}".`));
      if (totalMatched > rows.length)
        items.push(message(`The first ${rows.length} of ${totalMatched}: type more to narrow.`));
      if (stopReason !== undefined)
        items.push(message(`PanGloss stopped early (${stopReason}): there may be more.`));
      qp.items = items;
      if (active) qp.activeItems = [active];
      qp.busy = false;
    };
    await search(qp.value);
  };

  /**
   * Non-blocking hint when Pick Gloss selects a sense whose entry differs from the exact match(es) PanGloss gives
   * for the written morpheme (#604). Never blocks or rejects the pick.
   */
  const checkEntryMismatch = async (pickedRow: LexiconSearchRow): Promise<void> => {
    if (request.kind !== "gloss" || !form || !pickedRow.entryGuid || !activeEngine?.lexiconSearch)
      return;
    const pickedEntry = pickedRow.entryGuid.toLowerCase();
    let exact = writtenFormExact;
    if (!exact) {
      const res = await activeEngine.lexiconSearch(form, {
        limit: LIMIT,
        ...(gone && { signal: gone }),
      });
      if (!res.ok) return;
      exact = {
        guids: exactEntryGuidsOf(res.value.rows),
        complete: res.value.totalMatched <= res.value.rows.length,
      };
    }
    if (exact.guids.has(pickedEntry) || exact.guids.size === 0) return;
    if (!exact.complete) {
      const check = await activeEngine.lexiconSearch(form, {
        entryGuids: [pickedRow.entryGuid],
        limit: 10,
        ...(gone && { signal: gone }),
      });
      if (!check.ok || exactEntryGuidsOf(check.value.rows).has(pickedEntry)) return;
    }
    if (gone?.aborted) return;
    host.info?.(
      `Picked sense is from "${labelOf(pickedRow)}", which does not match the written morpheme "${form}".`,
    );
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
      picked = resultOf(item.row, request.kind, before, after, requestedGlossWs);
      void checkEntryMismatch(item.row).catch(() => {});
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

/** Fills FieldWorks Markdown's gloss, morpheme and link pickers until disposed, which closes an open one. */
export function registerPickers(api: unknown, host: PickerHost): { dispose(): void } | undefined {
  const fwmd = api as Partial<FwmdApi> | undefined;
  if (typeof fwmd?.registerPicker !== "function") return undefined;
  const gone = new AbortController();
  const registered = (["gloss", "morpheme", "link"] as const).map((kind) =>
    fwmd.registerPicker?.(kind, (request) => pickFromLexicon(request, host, gone.signal)),
  );
  return {
    dispose() {
      gone.abort();
      for (const r of registered) r?.dispose();
    },
  };
}
