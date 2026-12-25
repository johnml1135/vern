import type { Morph, WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { useEffect, useId, useState } from "react";
import "./primitives/theme.css";
import "./AnalysisPanel.css";
import { EntryCard, silfwLink } from "./EntryCard.tsx";
import { type InterlinearCell, type InterlinearModel, interlinearModels } from "./interlinear.ts";
import { Button, Chip, TabPanel, Tabs } from "./primitives/index.tsx";
import type { PanelState, SelectionState } from "./protocol.ts";
import { type StatusView, statusView } from "./status.ts";
import { defaultVern, WsText, wsOf } from "./ws-text.tsx";

export interface AnalysisPanelProps {
  state: PanelState;
  /** Reads an entry for a clicked morph; the host answers from the project index. */
  loadEntry: (id: string) => Promise<Entry | undefined>;
  /** Shows one word of the selection in full. */
  onShowWord?: (word: string, project?: string) => void;
  onCopyLink?: (link: string) => void | Promise<void>;
  /** Opens the file of the added words. */
  onEditStems?: () => void;
  /** Opens the stem form pre-populated for one added stem. */
  onUpdateStem?: (id: string) => void;
  /** Removes one added stem from the roots file. */
  onRemoveStem?: (id: string) => void;
}

function StatusChip({ view }: { view: StatusView }) {
  return (
    <Chip tone={view.tone} title={view.tooltip}>
      {view.label}
    </Chip>
  );
}

/** Interlinear table of one analysis, laid out like FLEx's: row labels at the start, one column per morph. */
function Block({
  model,
  ws,
  picked,
  onPick,
  morphs,
}: {
  model: InterlinearModel;
  ws: readonly WsInfo[];
  /** Index of the picked morph (column) in this analysis. */
  picked: number | undefined;
  onPick: (m: Morph, i: number) => void;
  morphs: readonly Morph[];
}) {
  // The table flows in the direction of its first morph's writing system.
  const first = wsOf(ws, model.rows.find((r) => r.key === "morphemes")?.cells[0]?.ws ?? "");
  const dir = first?.rtl ? "rtl" : "ltr";
  const cell = (c: InterlinearCell) =>
    c.isNull ? (
      <span className="vern-il-null">{c.text}</span>
    ) : c.ws ? (
      <WsText ws={wsOf(ws, c.ws)} id={c.ws}>
        {c.text}
      </WsText>
    ) : (
      c.text
    );
  return (
    <table className="vern-il" dir={dir} aria-label={`Analysis ${model.index + 1}`}>
      <tbody>
        {model.rows.map((row) => (
          <tr key={row.key} className={`vern-il-row vern-il-${row.key}`}>
            <th scope="row" className="vern-il-label" dir="ltr">
              {row.label}
            </th>
            {row.span ? (
              <td colSpan={Math.max(model.columns, 1)}>
                {row.cells[0] ? cell(row.cells[0]) : null}
              </td>
            ) : (
              row.cells.map((c, i) => (
                <td
                  // biome-ignore lint/suspicious/noArrayIndexKey: a form can repeat within a word
                  key={i}
                  className="vern-il-col"
                  title={c.title}
                  data-guessed={model.guessedColumns[i] === true}
                  data-picked={picked === i}
                >
                  {row.key === "morphemes" ? (
                    <button
                      type="button"
                      aria-pressed={picked === i}
                      onClick={() => {
                        const m = morphs[i];
                        if (m) onPick(m, i);
                      }}
                    >
                      {cell(c)}
                    </button>
                  ) : (
                    cell(c)
                  )}
                </td>
              ))
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function selectionHeading(s: SelectionState): string {
  if (s.scope === "document") return "Document words (plain parse)";
  return s.mode === "full" ? "Selected words" : "Selected words (status only)";
}

/** Full detail lists each reading's surface; a plain parse has only the status and signature. */
function readings(a: WordAnalysis, label: string): string {
  if (a.detail === "full" && a.analyses.length > 0)
    return a.analyses.map((r) => r.surface).join(" | ");
  return a.signature && a.signature !== "-" ? `${label}: ${a.signature}` : label;
}

function Selection({
  selection,
  ws,
  onShowWord,
}: {
  selection: SelectionState;
  /** The panel's writing systems: what an item's project does not supply. */
  ws: readonly WsInfo[];
  onShowWord?: ((word: string, project?: string) => void) | undefined;
}) {
  const running = selection.done < selection.total;
  // A project label only helps when the list mixes projects.
  const several = new Set(selection.items.map((it) => it.project ?? "")).size > 1;
  return (
    <section className="vern-sel" aria-label="Selection">
      <div>
        {selectionHeading(selection)}{" "}
        {running ? (
          <progress value={selection.done} max={selection.total}>
            {selection.done}/{selection.total}
          </progress>
        ) : (
          <span className="vern-panel-note">{selection.total}</span>
        )}
      </div>
      {selection.stemsChanged ? (
        <p className="vern-panel-note">This list was analyzed before the added stems changed.</p>
      ) : null}
      {(selection.skippedNoLanguage ?? 0) > 0 ? (
        <p className="vern-panel-note">
          {(selection.skippedNoLanguage ?? 0).toLocaleString("en")}{" "}
          {selection.skippedNoLanguage === 1 ? "word" : "words"} with no language marked{" "}
          {selection.skippedNoLanguage === 1 ? "was" : "were"} skipped.
        </p>
      ) : null}
      <ul className="vern-sel-list" data-scope={selection.scope ?? "selection"}>
        {selection.items.map((it) => {
          const v = statusView(it.analysis);
          const info = selection.projects?.[it.project ?? ""];
          const vern = defaultVern(info?.ws ?? ws);
          return (
            <li key={`${it.project ?? ""}\u0000${it.word}`}>
              <button
                type="button"
                className="vern-sel-item"
                title={v.tooltip}
                onClick={() =>
                  it.project ? onShowWord?.(it.word, it.project) : onShowWord?.(it.word)
                }
              >
                <span className="vern-dot" data-tone={v.tone} />
                <WsText ws={vern} id={vern?.id ?? ""}>
                  {it.word}
                </WsText>
              </button>
              {info && (several || info.closed) ? (
                <span className="vern-sel-project">
                  {info.closed ? `${info.name} (closed)` : info.name}
                </span>
              ) : null}
              <span className="vern-sel-readings">{readings(it.analysis, v.label)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `pg1:<semantic>:<ws>:<build>` as the semantic prefix and the build, for example `8f3a0c5e 0.39.21+55253ad82f7b`. */
export function shortGrammarId(id: string): string {
  const parts = id.split(":");
  const semantic = parts[1];
  const build = parts[3];
  return semantic && build ? `${semantic.slice(0, 8)} ${build}` : id;
}

/** The card of an Added stem, which has no FieldWorks entry to show: what the roots file says of it. */
function StemCard({
  morph,
  state,
  onEditStems,
  onUpdateStem,
  onRemoveStem,
}: {
  morph: Morph;
  state: PanelState;
  onEditStems?: (() => void) | undefined;
  onUpdateStem?: ((id: string) => void) | undefined;
  onRemoveStem?: ((id: string) => void) | undefined;
}) {
  const id = morph.suppliedEntry ?? "";
  const stem = state.addedStems?.[id];
  const vern = defaultVern(state.ws);
  const overridden = state.headwords?.[morph.entryId];
  const openFile = onEditStems ? (
    <Button variant="secondary" icon="go-to-file" onClick={onEditStems}>
      Edit the words added (for linguists)
    </Button>
  ) : null;
  const actions =
    onUpdateStem || onRemoveStem || onEditStems ? (
      <div className="vern-stem-actions">
        {onUpdateStem && id ? (
          <Button variant="secondary" icon="edit" onClick={() => onUpdateStem(id)}>
            Edit
          </Button>
        ) : null}
        {onRemoveStem && id ? (
          <Button variant="secondary" icon="trash" onClick={() => onRemoveStem(id)}>
            Remove
          </Button>
        ) : null}
        {openFile}
      </div>
    ) : null;
  return (
    <section className="vern-entry" aria-label="Added stem">
      {stem ? (
        <>
          <div className="vern-entry-head">
            <h3 className="vern-entry-headword">
              <WsText ws={vern} id={vern?.id ?? ""}>
                {stem.stem}
              </WsText>
            </h3>
            <Chip>Added stem</Chip>
          </div>
          <dl className="vern-stem-facts">
            <dt>Gloss</dt>
            <dd>{stem.gloss || "none"}</dd>
            <dt>Word class</dt>
            <dd>{stem.classes.join(", ") || "none"}</dd>
            <dt>File</dt>
            <dd>{stem.file}</dd>
          </dl>
          {morph.entryId ? (
            <p className="vern-panel-note">
              Used instead of the FieldWorks entry{overridden ? ` ${overridden}` : ""}.
            </p>
          ) : null}
          {actions}
        </>
      ) : (
        <>
          <p className="vern-panel-note">
            {state.addedStemsUnreadable
              ? `The file of added words, ${state.addedStemsUnreadable}, cannot be read.`
              : "This added stem is no longer among the words added to the grammar."}
          </p>
          {state.addedStemsUnreadable ? openFile : null}
        </>
      )}
    </section>
  );
}

function Detail({
  analysis,
  state,
  loadEntry,
  onCopyLink,
  onEditStems,
  onUpdateStem,
  onRemoveStem,
}: {
  analysis: WordAnalysis;
  state: PanelState;
  loadEntry: AnalysisPanelProps["loadEntry"];
  onCopyLink?: ((link: string) => void | Promise<void>) | undefined;
  onEditStems?: (() => void) | undefined;
  onUpdateStem?: ((id: string) => void) | undefined;
  onRemoveStem?: ((id: string) => void) | undefined;
}) {
  const tabs = useId();
  const [tab, setTab] = useState(0);
  const [pickedAt, setPickedAt] = useState<number | undefined>();
  const [entry, setEntry] = useState<
    { id: string; value: Entry | undefined; failed?: boolean } | undefined
  >();
  const word = analysis.word;
  // A new word starts at its first analysis with no card open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the word on purpose
  useEffect(() => {
    setTab(0);
    setPickedAt(undefined);
    setEntry(undefined);
  }, [word]);

  const pick = (m: Morph, i: number) => {
    setPickedAt(i);
    setEntry(undefined);
    const id = m.entryId;
    // An Added stem has its own card, also where it overrides an entry.
    if (!id || m.suppliedEntry !== undefined) return;
    loadEntry(id).then(
      (value) => setEntry({ id, value }),
      () => setEntry({ id, value: undefined, failed: true }),
    );
  };

  const view = statusView(analysis);
  const vern = defaultVern(state.ws);
  const firstMorph = analysis.analyses[0]?.morphs[0];
  const headWs = wsOf(state.ws, firstMorph?.formWs ?? "") ?? vern;
  const models = interlinearModels(analysis, state.ws, state.headwords);
  // A refresh of the same word can bring fewer analyses than the selected tab.
  const at = Math.min(tab, Math.max(models.length - 1, 0));
  const shown = analysis.analyses[at];
  const shownModel = models[at];
  // By position, not identity: every refresh brings fresh morph objects.
  const picked = pickedAt === undefined ? undefined : shown?.morphs[pickedAt];
  const added = picked?.suppliedEntry !== undefined ? picked : undefined;
  const loaded = picked && entry?.id === picked.entryId ? entry.value : undefined;
  const failed = picked && entry?.id === picked.entryId && entry.failed;
  const missing = picked && entry?.id === picked.entryId && !entry.value && !entry.failed;

  return (
    <article className="vern-panel-word-card" aria-label={`Analysis of ${word}`}>
      <header className="vern-panel-head">
        <h2 className="vern-panel-word">
          <WsText ws={headWs} id={headWs?.id ?? ""}>
            {word}
          </WsText>
        </h2>
        <StatusChip view={view} />
      </header>
      {analysis.analyses.length === 0 ? (
        <p className="vern-panel-note">
          {analysis.detail === "light" ? "Select the word to see its analyses." : "No analysis."}
        </p>
      ) : (
        <>
          <Tabs
            label="Analyses"
            idPrefix={tabs}
            selected={String(at)}
            onSelect={(id) => {
              setTab(Number(id));
              setPickedAt(undefined);
            }}
            tabs={models.map((m, i) => ({
              id: String(i),
              label: `${m.tab}${m.guessed ? " (guessed)" : ""}`,
            }))}
          />
          {shownModel && shown ? (
            <TabPanel idPrefix={tabs} id={String(at)} className="vern-il-card">
              <Block
                model={shownModel}
                ws={state.ws}
                picked={pickedAt}
                onPick={pick}
                morphs={shown.morphs}
              />
            </TabPanel>
          ) : null}
        </>
      )}
      {loaded && picked ? (
        <EntryCard
          entry={loaded}
          ws={state.ws}
          match={{
            msaId: picked.msaId,
            formId: picked.formId,
            ...(picked.senseId ? { senseId: picked.senseId } : {}),
          }}
          {...(state.project ? { link: silfwLink(state.project, picked.entryId) } : {})}
          {...(onCopyLink ? { onCopyLink } : {})}
        />
      ) : null}
      {added ? (
        <StemCard
          morph={added}
          state={state}
          onEditStems={onEditStems}
          onUpdateStem={onUpdateStem}
          onRemoveStem={onRemoveStem}
        />
      ) : null}
      {failed ? <p role="alert">Could not load this entry.</p> : null}
      {missing ? <p className="vern-panel-note">This entry is not in the project.</p> : null}
      {analysis.grammarId ? (
        <footer className="vern-panel-grammar" title={analysis.grammarId}>
          {shortGrammarId(analysis.grammarId)}
        </footer>
      ) : null}
    </article>
  );
}

/** The analysis view (#9) with the entry card (#10): follows the cursor word or a selection. */
export function AnalysisPanel({
  state,
  loadEntry,
  onShowWord,
  onCopyLink,
  onEditStems,
  onUpdateStem,
  onRemoveStem,
}: AnalysisPanelProps) {
  return (
    <div className="vern-panel">
      {state.message ? <p role="alert">{state.message}</p> : null}
      {state.analysis ? (
        <Detail
          analysis={state.analysis}
          state={state}
          loadEntry={loadEntry}
          onCopyLink={onCopyLink}
          onEditStems={onEditStems}
          onUpdateStem={onUpdateStem}
          onRemoveStem={onRemoveStem}
        />
      ) : !state.message ? (
        <p className="vern-panel-note">
          {state.busy ? "Analyzing..." : "Put the cursor in a word."}
        </p>
      ) : null}
      {state.busy && state.analysis ? <p className="vern-panel-note">Analyzing...</p> : null}
      {state.selection ? (
        <Selection selection={state.selection} ws={state.ws} onShowWord={onShowWord} />
      ) : null}
    </div>
  );
}
