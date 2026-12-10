import type { Analysis, Morph, WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { useEffect, useId, useState } from "react";
import "./primitives/theme.css";
import "./AnalysisPanel.css";
import { EntryCard, silfwLink } from "./EntryCard.tsx";
import { Chip, TabPanel, Tabs } from "./primitives/index.tsx";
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
}

const NULL_MARK = "∅";

function StatusChip({ view }: { view: StatusView }) {
  return <Chip tone={view.tone}>{view.label}</Chip>;
}

function slotTitle(m: Morph): string {
  if (!m.slot) return m.kind;
  return `${m.kind}, slot ${m.slot.name}${m.slot.optional ? " (optional)" : ""}`;
}

/** Interlinear block of one analysis: form, gloss, category, one column per morph. */
function Block({
  analysis,
  ws,
  picked,
  onPick,
}: {
  analysis: Analysis;
  ws: readonly WsInfo[];
  /** Index of the picked morph in this analysis. */
  picked: number | undefined;
  onPick: (m: Morph, i: number) => void;
}) {
  const hasGloss = analysis.morphs.some((m) => m.gloss !== "");
  const hasCat = analysis.morphs.some((m) => m.category);
  // The block flows in the direction of its first morph's writing system.
  const first = wsOf(ws, analysis.morphs[0]?.formWs ?? "");
  return (
    <div className="vern-il-block" dir={first?.rtl ? "rtl" : "ltr"}>
      {hasGloss || hasCat ? (
        <div className="vern-il-labels" aria-hidden="true">
          <span className="vern-il-form">&nbsp;</span>
          {hasGloss ? <span>Gloss</span> : null}
          {hasCat ? <span>Category</span> : null}
        </div>
      ) : null}
      <ol
        className="vern-il"
        aria-label={`Analysis ${analysis.index + 1}`}
        dir={first?.rtl ? "rtl" : "ltr"}
      >
        {analysis.morphs.map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a form can repeat within a word
          <li key={i}>
            <button
              type="button"
              className="vern-il-col"
              title={slotTitle(m)}
              data-guessed={m.guessed}
              aria-pressed={picked === i}
              onClick={() => onPick(m, i)}
            >
              <span className="vern-il-form">
                {m.form === "" ? (
                  <span className="vern-il-null">{NULL_MARK}</span>
                ) : (
                  <WsText ws={wsOf(ws, m.formWs)} id={m.formWs}>
                    {m.form}
                  </WsText>
                )}
              </span>
              {hasGloss ? (
                <span className="vern-il-gloss">
                  {m.gloss === "" ? (
                    <span className="vern-il-null">{NULL_MARK}</span>
                  ) : (
                    <WsText ws={wsOf(ws, m.glossWs)} id={m.glossWs}>
                      {m.gloss}
                    </WsText>
                  )}
                </span>
              ) : null}
              {hasCat ? <span className="vern-il-cat">{m.category?.abbr ?? ""}</span> : null}
            </button>
          </li>
        ))}
      </ol>
    </div>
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
                title={v.label}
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

function Detail({
  analysis,
  state,
  loadEntry,
  onCopyLink,
}: {
  analysis: WordAnalysis;
  state: PanelState;
  loadEntry: AnalysisPanelProps["loadEntry"];
  onCopyLink?: ((link: string) => void | Promise<void>) | undefined;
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
    if (!id) return;
    loadEntry(id).then(
      (value) => setEntry({ id, value }),
      () => setEntry({ id, value: undefined, failed: true }),
    );
  };

  const view = statusView(analysis);
  const vern = defaultVern(state.ws);
  const firstMorph = analysis.analyses[0]?.morphs[0];
  const headWs = wsOf(state.ws, firstMorph?.formWs ?? "") ?? vern;
  const shown = analysis.analyses[tab] ?? analysis.analyses[0];
  // By position, not identity: every refresh brings fresh morph objects.
  const picked = pickedAt === undefined ? undefined : shown?.morphs[pickedAt];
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
          {analysis.analyses.length > 1 ? (
            <Tabs
              label="Analyses"
              idPrefix={tabs}
              selected={String(tab)}
              onSelect={(id) => {
                setTab(Number(id));
                setPickedAt(undefined);
              }}
              tabs={analysis.analyses.map((a, i) => ({
                id: String(i),
                label: `${a.index + 1}${a.guessed ? " (guessed)" : ""}`,
              }))}
            />
          ) : null}
          {shown && analysis.analyses.length > 1 ? (
            <TabPanel idPrefix={tabs} id={String(tab)} className="vern-il-card">
              <Block analysis={shown} ws={state.ws} picked={pickedAt} onPick={pick} />
            </TabPanel>
          ) : shown ? (
            <div className="vern-il-card">
              <Block analysis={shown} ws={state.ws} picked={pickedAt} onPick={pick} />
            </div>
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
export function AnalysisPanel({ state, loadEntry, onShowWord, onCopyLink }: AnalysisPanelProps) {
  return (
    <div className="vern-panel">
      {state.message ? <p role="alert">{state.message}</p> : null}
      {state.analysis ? (
        <Detail
          analysis={state.analysis}
          state={state}
          loadEntry={loadEntry}
          onCopyLink={onCopyLink}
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
