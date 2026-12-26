import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildInterlinearLines, type RawToken, splitGlossTokens } from "./interlinear-doc.ts";
import { Codicon } from "./primitives/index.tsx";
import type {
  InterlinearDocPayload,
  InterlinearMode,
  InterlinearSpan,
  InterlinearStatusPayload,
  InterlinearWordState,
} from "./protocol.ts";
import "./primitives/theme.css";
import "./InterlinearView.css";

export interface InterlinearViewProps {
  doc: InterlinearDocPayload;
  glosses: Readonly<Record<string, InterlinearWordState>>;
  status: InterlinearStatusPayload;
  onSetMode: (mode: InterlinearMode) => void;
  onClose: () => void;
  onEdit: (edit: { version: number; start: number; end: number; text: string }) => void;
  onVisibleLines?: (startLine: number, endLine: number) => void;
  onWordClick?: (span: InterlinearSpan) => void;
}

const MODE_OPTIONS: readonly { mode: InterlinearMode; label: string }[] = [
  { mode: "glosses", label: "Glosses" },
  { mode: "morphemes", label: "Morphemes" },
  { mode: "both", label: "Both" },
];

const SCROLL_DEBOUNCE_MS = 100;

type ActiveEdit =
  | { kind: "word"; start: number; end: number; version: number; original: string; draft: string }
  | {
      kind: "line";
      line: number;
      start: number;
      end: number;
      version: number;
      original: string;
      draft: string;
    };

function rawClassName(kind: RawToken["kind"]): string | undefined {
  switch (kind) {
    case "marker":
      return "vern-il-usfm-marker";
    case "number":
      return "vern-il-usfm-number";
    case "footnote":
      return "vern-il-usfm-footnote";
    default:
      return undefined;
  }
}

export function InterlinearView({
  doc,
  glosses,
  status,
  onSetMode,
  onClose,
  onEdit,
  onVisibleLines,
  onWordClick,
}: InterlinearViewProps) {
  const [activeLine, setActiveLine] = useState<number>(0);
  const [edit, setEdit] = useState<ActiveEdit | undefined>();
  const [readingIndex, setReadingIndex] = useState<Readonly<Record<string, number>>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastReportedRef = useRef<string>("");
  const editDoneRef = useRef(false);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const lines = useMemo(() => buildInterlinearLines(doc.text, doc.spans), [doc.text, doc.spans]);

  // Drop active draft if an external edit changed the underlying document version.
  useEffect(() => {
    setEdit((cur) => (cur && cur.version !== doc.version ? undefined : cur));
  }, [doc.version]);

  const editKey = edit ? `${edit.kind}:${edit.start}:${edit.end}` : "";
  useEffect(() => {
    if (editKey) {
      inputRef.current?.focus();
    }
  }, [editKey]);

  const flushVisibleLines = useCallback(() => {
    if (!onVisibleLines) return;
    const el = scrollRef.current;
    const total = lines.length;
    if (total === 0) return;
    const containerRect = el?.getBoundingClientRect();
    if (!el || !containerRect || containerRect.height === 0) {
      const startLine = 0;
      const endLine = Math.min(total - 1, 120);
      const key = `${startLine}:${endLine}`;
      if (key !== lastReportedRef.current) {
        lastReportedRef.current = key;
        onVisibleLines(startLine, endLine);
      }
      return;
    }
    const lineEls = el.querySelectorAll<HTMLElement>("[data-line]");
    let startLine = -1;
    let endLine = -1;
    for (const lineEl of lineEls) {
      const rect = lineEl.getBoundingClientRect();
      if (rect.bottom < containerRect.top) continue;
      if (rect.top > containerRect.bottom) break;
      const lineNum = Number(lineEl.dataset.line);
      if (Number.isNaN(lineNum)) continue;
      if (startLine === -1) startLine = lineNum;
      endLine = lineNum;
    }
    if (startLine === -1) {
      startLine = 0;
      endLine = Math.min(total - 1, 120);
    }
    const key = `${startLine}:${endLine}`;
    if (key !== lastReportedRef.current) {
      lastReportedRef.current = key;
      onVisibleLines(startLine, endLine);
    }
  }, [lines.length, onVisibleLines]);

  const scheduleVisibleLines = useCallback(() => {
    if (!onVisibleLines) return;
    if (scrollTimerRef.current !== undefined) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = undefined;
      flushVisibleLines();
    }, SCROLL_DEBOUNCE_MS);
  }, [flushVisibleLines, onVisibleLines]);

  useEffect(() => {
    flushVisibleLines();
    return () => {
      if (scrollTimerRef.current !== undefined) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = undefined;
      }
    };
  }, [flushVisibleLines]);

  const commitEdit = useCallback(
    (target: ActiveEdit, nextText = target.draft) => {
      if (editDoneRef.current) return;
      editDoneRef.current = true;
      setEdit(undefined);
      if (nextText !== target.original) {
        onEdit({
          version: target.version,
          start: target.start,
          end: target.end,
          text: nextText,
        });
      }
    },
    [onEdit],
  );

  const cancelEdit = useCallback(() => {
    if (editDoneRef.current) return;
    editDoneRef.current = true;
    setEdit(undefined);
  }, []);

  const cycleReading = useCallback((key: string, count: number) => {
    if (count < 2) return;
    setReadingIndex((prev) => ({
      ...prev,
      [key]: ((prev[key] ?? 0) + 1) % count,
    }));
  }, []);

  const showMorph = doc.hasProject && (doc.mode === "morphemes" || doc.mode === "both");
  const showGloss = doc.hasProject && (doc.mode === "glosses" || doc.mode === "both");

  const startWordEdit = (lineNum: number, span: InterlinearSpan) => {
    editDoneRef.current = false;
    setActiveLine(lineNum);
    onWordClick?.(span);
    setEdit({
      kind: "word",
      start: span.start,
      end: span.end,
      version: doc.version,
      original: span.text,
      draft: span.text,
    });
  };

  const startLineEdit = (lineNum: number, start: number, end: number, text: string) => {
    editDoneRef.current = false;
    setActiveLine(lineNum);
    setEdit({
      kind: "line",
      line: lineNum,
      start,
      end,
      version: doc.version,
      original: text,
      draft: text,
    });
  };

  const handleWordKeyDown = (e: KeyboardEvent<HTMLInputElement>, target: ActiveEdit) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      commitEdit(target);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
    }
  };

  const handleWordChange = (target: ActiveEdit, value: string) => {
    // Committing on space splits words cleanly in the backing TextDocument.
    if (target.kind === "word" && value.includes(" ")) {
      commitEdit(target, value);
      return;
    }
    setEdit({ ...target, draft: value });
  };

  return (
    <div className="vern-il" data-mode={doc.mode}>
      <div className="vern-il-bar" role="toolbar" aria-label="Interlinear editor controls">
        <button
          type="button"
          className="vern-il-toggle"
          aria-pressed="true"
          data-testid="interlinear-toggle-off"
          onClick={onClose}
          title="Switch back to plain-text editor"
        >
          <Codicon name="list-flat" />
          <span>Interlinear: ON</span>
        </button>

        <fieldset className="vern-il-modes" aria-label="Interlinear display mode">
          {MODE_OPTIONS.map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              className="vern-il-mode-btn"
              aria-pressed={doc.mode === mode}
              data-testid={`interlinear-mode-${mode}`}
              onClick={() => onSetMode(mode)}
            >
              {label}
            </button>
          ))}
        </fieldset>

        <div className="vern-il-meta">
          {!doc.hasProject ? (
            <span className="vern-il-notice" role="status">
              Open a FieldWorks project to see glosses
            </span>
          ) : status.busy ? (
            <span role="status">
              Analyzing… {status.glossed} / {status.total} glossed
            </span>
          ) : status.total > 0 ? (
            <span role="status">
              {status.glossed} / {status.total} glossed
            </span>
          ) : null}
          {status.message && doc.hasProject ? (
            <span className="vern-il-notice" role="status">
              {status.message}
            </span>
          ) : null}
          {doc.project ? <span className="vern-il-project">{doc.project}</span> : null}
        </div>
      </div>

      <section
        ref={scrollRef}
        className="vern-il-editor"
        onScroll={scheduleVisibleLines}
        aria-label="Interlinear document"
      >
        {lines.map((line) => {
          const isLineEditing = edit?.kind === "line" && edit.line === line.line;
          const isActive = activeLine === line.line;
          return (
            <div
              key={line.line}
              className={`vern-il-line${isActive ? " is-active" : ""}`}
              data-line={line.line}
            >
              <button
                type="button"
                className="vern-il-gutter"
                title={`Edit line ${line.line + 1} raw text`}
                aria-label={`Edit line ${line.line + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  startLineEdit(line.line, line.start, line.end, line.text);
                }}
              >
                {line.line + 1}
              </button>

              <div className="vern-il-content">
                {isLineEditing && edit ? (
                  <input
                    ref={inputRef}
                    type="text"
                    className="vern-il-line-input"
                    aria-label={`Raw text for line ${line.line + 1}`}
                    value={edit.draft}
                    onChange={(e) => setEdit({ ...edit, draft: e.target.value })}
                    onBlur={() => commitEdit(edit)}
                    onKeyDown={(e) => handleWordKeyDown(e, edit)}
                  />
                ) : line.tokens.length === 0 ? (
                  <span className="vern-il-raw">{"\u00a0"}</span>
                ) : (
                  line.tokens.map((tok) => {
                    if (tok.kind === "raw") {
                      return (
                        <button
                          key={`r-${tok.start}-${tok.end}`}
                          type="button"
                          className="vern-il-raw vern-il-raw-btn"
                          title={`Edit line ${line.line + 1} raw text`}
                          onClick={(e) => {
                            e.stopPropagation();
                            startLineEdit(line.line, line.start, line.end, line.text);
                          }}
                        >
                          {tok.tokens.map((sub) => {
                            const cls = rawClassName(sub.kind);
                            return cls ? (
                              <span key={sub.start} className={cls}>
                                {sub.text}
                              </span>
                            ) : (
                              sub.text
                            );
                          })}
                        </button>
                      );
                    }

                    const { span } = tok;
                    const isWordEditing =
                      edit?.kind === "word" && edit.start === span.start && edit.end === span.end;
                    const entry = glosses[span.key];
                    const readings = entry?.readings ?? [];
                    const idx =
                      readings.length > 0 ? (readingIndex[span.key] ?? 0) % readings.length : 0;
                    const active = readings[idx];
                    const isError = doc.hasProject && entry?.state === "error";
                    const isUnknown = doc.hasProject && entry?.state === "unknown";
                    const isLoading = doc.hasProject && (!entry || entry.state === "loading");

                    return (
                      <span
                        key={`w-${span.start}`}
                        className="vern-il-word"
                        data-word={span.text}
                        data-start={span.start}
                        data-end={span.end}
                      >
                        {isWordEditing && edit ? (
                          <input
                            ref={inputRef}
                            type="text"
                            className="vern-il-input"
                            aria-label={`Edit word ${span.text}`}
                            size={Math.max(2, edit.draft.length + 1)}
                            value={edit.draft}
                            onChange={(e) => handleWordChange(edit, e.target.value)}
                            onBlur={() => commitEdit(edit)}
                            onKeyDown={(e) => handleWordKeyDown(e, edit)}
                          />
                        ) : (
                          <button
                            type="button"
                            className={`vern-il-surface${isUnknown ? " is-unknown" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              startWordEdit(line.line, span);
                            }}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return;
                              if (e.key === "F2") {
                                e.preventDefault();
                                startLineEdit(line.line, line.start, line.end, line.text);
                              }
                            }}
                          >
                            {span.text}
                          </button>
                        )}

                        {showMorph ? (
                          <span
                            className={`vern-il-sub vern-il-morph${active?.guessed ? " is-guessed" : ""}`}
                          >
                            {isError ? (
                              <span
                                className="vern-il-error"
                                title={entry?.error ?? "Analysis error"}
                              >
                                !
                              </span>
                            ) : isUnknown ? (
                              <span className="vern-il-unknown" title="Unparsed word">
                                ?
                              </span>
                            ) : isLoading ? (
                              <span className="vern-il-loading">…</span>
                            ) : (
                              <>
                                <span>{active?.morph}</span>
                                {!showGloss && readings.length > 1 ? (
                                  <button
                                    type="button"
                                    className="vern-il-alt"
                                    title={`Reading ${idx + 1} of ${readings.length} — click to cycle`}
                                    aria-label={`${readings.length} readings for ${span.text}, showing ${idx + 1}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      cycleReading(span.key, readings.length);
                                    }}
                                  >
                                    {readings.length}
                                  </button>
                                ) : null}
                              </>
                            )}
                          </span>
                        ) : null}

                        {showGloss ? (
                          <span
                            className={`vern-il-sub vern-il-gloss${active?.guessed ? " is-guessed" : ""}`}
                          >
                            {isError ? (
                              <span
                                className="vern-il-error"
                                title={entry?.error ?? "Analysis error"}
                              >
                                !
                              </span>
                            ) : isUnknown ? (
                              <span className="vern-il-unknown" title="Unparsed word">
                                ?
                              </span>
                            ) : isLoading ? (
                              <span className="vern-il-loading">…</span>
                            ) : (
                              <>
                                <span>
                                  {(() => {
                                    let offset = 0;
                                    return splitGlossTokens(active?.gloss ?? "").map((gt) => {
                                      const k = `${offset}-${gt.kind}`;
                                      offset += gt.text.length;
                                      return (
                                        <span key={k} className={`vern-il-${gt.kind}`}>
                                          {gt.text}
                                        </span>
                                      );
                                    });
                                  })()}
                                </span>
                                {readings.length > 1 ? (
                                  <button
                                    type="button"
                                    className="vern-il-alt"
                                    title={`Reading ${idx + 1} of ${readings.length} — click to cycle`}
                                    aria-label={`${readings.length} readings for ${span.text}, showing ${idx + 1}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      cycleReading(span.key, readings.length);
                                    }}
                                  >
                                    {readings.length}
                                  </button>
                                ) : null}
                              </>
                            )}
                          </span>
                        ) : null}
                      </span>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
