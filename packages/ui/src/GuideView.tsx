import {
  analyseGloss,
  type Block,
  blockLinkGuids,
  type Cell,
  type FenceBlock,
  type FwmdDocument,
  findWritingSystem,
  type GlossBlock,
  type GuideChecks,
  type InterlinearCheck,
  numberExamples,
  type Run,
  safeHref,
  tierTag,
  type WritingSystem,
} from "@vern/fwmd";
import {
  type CSSProperties,
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useState,
} from "react";
import type { GuideQueryResult, GuideReference } from "./protocol.ts";
import { reasonText } from "./reasons.ts";
import "./primitives/theme.css";
import "./GuideView.css";

type Systems = Record<string, WritingSystem>;

/** The labels of the document's numbered examples by id (`2`, `2b`): a link written `(2)` to one shows its number (R-L2-8). */
const ExampleLabels = createContext<ReadonlyMap<string, string>>(new Map());

/** What a view paints for a tag: the language, the direction and the font the front matter gives it. */
interface SystemLook {
  lang?: string;
  dir?: "ltr" | "rtl";
  font: string;
}

/** An empty tag is text in no declared language (FWMD L1); an explicit `dir` beats the front matter (R-L1-9). */
function systemOf(systems: Systems, tag: string, dir?: "ltr" | "rtl"): SystemLook {
  const entry = findWritingSystem(systems, tag);
  const look: SystemLook = { font: entry?.font ?? "" };
  if (tag !== "") look.lang = tag;
  const direction = dir ?? entry?.direction;
  if (direction) look.dir = direction;
  return look;
}

function runStyle(ws: SystemLook, run: Run): CSSProperties {
  const style: CSSProperties = {};
  // A quote or backslash in a font name would end the CSS string early.
  const font = ws.font.replace(/["\\\p{Cc}]/gu, "");
  if (font) style.fontFamily = `"${font}", var(--vern-font)`;
  if (run.props?.bold === "on") style.fontWeight = "bold";
  if (run.props?.italic === "on") style.fontStyle = "italic";
  return style;
}

/** Splits text at hard line breaks (U+2028) into pieces and `<br>`s. */
function withBreaks(text: string): ReactNode {
  const parts = text.split(String.fromCharCode(0x2028));
  return parts.map((p, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text are positional
    <Fragment key={i}>
      {i > 0 ? <br /> : null}
      {p}
    </Fragment>
  ));
}

function RunView({ run, systems }: { run: Run; systems: Systems }) {
  const labels = useContext(ExampleLabels);
  const ws = systemOf(systems, run.ws, run.dir);
  let node: ReactNode = withBreaks(run.text);
  if (run.props?.superscript === "super") node = <sup>{node}</sup>;
  else if (run.props?.superscript === "sub") node = <sub>{node}</sub>;
  const span = (
    <span
      className="vern-guide-run"
      lang={ws.lang}
      dir={ws.dir}
      data-ws={run.ws}
      data-style={run.props?.s133}
      style={runStyle(ws, run)}
    >
      {node}
    </span>
  );
  const exampleId = run.objData?.startsWith("\u0004#") ? run.objData.slice(2) : undefined;
  const exampleLabel = exampleId !== undefined ? labels.get(exampleId) : undefined;
  if (exampleId !== undefined && exampleLabel !== undefined) {
    return (
      <a className="vern-guide-link vern-guide-example-ref" href={`#${exampleId}`}>
        ({exampleLabel})
      </a>
    );
  }
  if (run.link?.guid) {
    return (
      <a
        className="vern-guide-link"
        href={`#guid-${run.link.guid}`}
        data-guid={run.link.guid}
        data-tool={run.link.tool}
      >
        {span}
      </a>
    );
  }
  const href = run.objData?.startsWith("\u0004") ? safeHref(run.objData.slice(1)) : undefined;
  if (href) {
    return (
      <a className="vern-guide-link" href={href} rel="noreferrer noopener">
        {span}
      </a>
    );
  }
  return span;
}

function Runs({ runs, systems }: { runs: Run[]; systems: Systems }) {
  return (
    <>
      {runs.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity of their own
        <RunView key={i} run={r} systems={systems} />
      ))}
    </>
  );
}

function Paragraph({ runs, systems }: { runs: Run[]; systems: Systems }) {
  if (runs.length === 0) return <p className="vern-guide-empty" aria-hidden="true" />;
  return (
    <p>
      <Runs runs={runs} systems={systems} />
    </p>
  );
}

const STATUS_LABEL: Record<string, string> = {
  agrees: "agrees with the engine",
  "morphemes-differ": "no analysis uses these morphemes",
  "glosses-differ": "morphemes found, glosses differ",
  "not-parsing": "no analysis",
  unchecked: "not checked",
};
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s;

const TIERS_BELOW = ["lt", "ft", "nt"];

/**
 * One gloss (FWMD R-L2-6): a grid with one column per morpheme, the `tx` words spanning their morphemes, and the
 * translation tiers below. An invalid gloss is the text as written (R-L2-5).
 */
function Gloss({
  block,
  doc,
  systems,
  label,
  check,
}: {
  block: GlossBlock;
  doc: FwmdDocument;
  systems: Systems;
  /** The example's number, `(2)`, or its letter in a group. */
  label: string | undefined;
  check: InterlinearCheck | undefined;
}) {
  const { alignment } = analyseGloss(block, doc);
  const idProps = block.id ? { id: block.id } : {};
  if (!alignment) {
    return (
      <figure
        className="vern-guide-gloss"
        aria-label="Interlinear gloss"
        data-invalid="true"
        {...idProps}
      >
        <pre className="vern-guide-gloss-invalid">
          {block.lines
            .map((l) =>
              l.marker === ""
                ? l.text
                : `\\${l.marker}${l.tag !== undefined ? `-${l.tag}` : ""}  ${l.text}`,
            )
            .join("\n")}
        </pre>
      </figure>
    );
  }
  const defaults = { vernacular: doc.vernacular, analysis: doc.analysis };
  const tagOf = (l: GlossBlock["lines"][number]) => tierTag(l, defaults) ?? "";
  const line = (marker: string) => block.lines.find((l) => l.marker === marker);
  const rowMarkers = ["tx", "mb", "ge", "ps"].filter((m) => line(m) !== undefined);
  const width = Math.max(
    1,
    alignment.words.reduce((n, w) => n + Math.max(1, w.morphs.length), 0),
  );
  const starts: number[] = [];
  let at = 0;
  for (const w of alignment.words) {
    starts.push(at);
    at += Math.max(1, w.morphs.length);
  }
  const cell = (marker: string, text: string, col: number, span: number, key: string) => {
    const l = line(marker);
    return (
      <span
        key={key}
        className={`vern-guide-il-cell vern-guide-il-${marker}`}
        data-line={marker}
        style={{ gridRow: rowMarkers.indexOf(marker) + 1, gridColumn: `${col + 1} / span ${span}` }}
      >
        <RunView run={{ text, ws: l ? tagOf(l) : "" }} systems={systems} />
      </span>
    );
  };
  return (
    <figure className="vern-guide-gloss" aria-label="Interlinear gloss" {...idProps}>
      {label ? <span className="vern-guide-gloss-number">{label}</span> : null}
      <div
        className="vern-guide-interlinear-grid"
        style={{ gridTemplateColumns: `repeat(${width}, max-content)` }}
      >
        {alignment.words.flatMap((w, wi) => {
          const col = starts[wi] ?? 0;
          const out = [cell("tx", w.text, col, Math.max(1, w.morphs.length), `tx${wi}`)];
          w.morphs.forEach((m, mi) => {
            out.push(cell("mb", m.mb, col + mi, 1, `mb${wi}.${mi}`));
            out.push(cell("ge", m.ge, col + mi, 1, `ge${wi}.${mi}`));
            if (m.ps !== undefined) out.push(cell("ps", m.ps, col + mi, 1, `ps${wi}.${mi}`));
          });
          return out;
        })}
        {check?.columns.map((c) => (
          <span
            key={`check${c.index}`}
            className="vern-guide-il-check"
            data-line="check"
            data-status={c.status}
            style={{
              gridRow: rowMarkers.length + 1,
              gridColumn: `${(starts[c.index] ?? 0) + 1} / span ${Math.max(1, alignment.words[c.index]?.morphs.length ?? 1)}`,
            }}
            title={c.reason ?? statusLabel(c.status)}
            role="img"
            aria-label={statusLabel(c.status)}
          />
        ))}
      </div>
      {block.lines
        .filter((l) => TIERS_BELOW.includes(l.marker))
        .map((l, i) => (
          <figcaption
            // biome-ignore lint/suspicious/noArrayIndexKey: tier lines are positional
            key={i}
            className={`vern-guide-il-${l.marker}`}
            data-line={l.marker}
          >
            <RunView run={{ text: l.text, ws: tagOf(l) }} systems={systems} />
          </figcaption>
        ))}
    </figure>
  );
}

const joinMorphs = (r: { morphemes: string[]; glosses: string[] }) =>
  `${r.morphemes.join("-")} / ${r.glosses.join("-")}`;

/** The engine's verdict on one example. It is not part of the Guide: its own aside, labelled so. */
function EngineCheck({ check }: { check: InterlinearCheck }) {
  // Each example says for itself whether it was parsed: another example in the Guide may have been.
  const state = check.state;
  const total = check.columns.length;
  const agree = check.columns.filter((c) => c.status === "agrees").length;
  const differ = check.columns.filter((c) =>
    ["morphemes-differ", "glosses-differ", "not-parsing"].includes(c.status),
  ).length;
  const summary =
    state === "no-project"
      ? "Engine check: no project is open"
      : state === "engine-not-loaded"
        ? "Engine check: not run yet (the engine is not started; use Run checks in the editor)"
        : state === "no-grammar"
          ? "Engine check: no project has the example's language"
          : `Engine check: ${agree} of ${total} word(s) agree${differ ? `, ${differ} differ` : ""}`;
  const clean = state === "checked" && check.findings.length === 0 && differ === 0;
  return (
    <aside
      className="vern-guide-check"
      aria-label="Engine check"
      data-source="engine"
      data-clean={clean ? "true" : undefined}
    >
      <details open={!clean}>
        <summary>
          {summary}
          <span className="vern-guide-check-note"> (not Guide text; read only)</span>
        </summary>
        {check.findings.length === 0 ? null : (
          <ul className="vern-guide-check-findings">
            {check.findings.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: findings are positional
              <li key={i} data-source={f.source} data-severity={f.severity}>
                {f.source === "vern" ? (
                  <span
                    className="vern-guide-check-tag"
                    title="Vern's own live-parse check; Motif has no such check"
                  >
                    vern check
                  </span>
                ) : null}{" "}
                <code>{f.code}</code> {f.message}
              </li>
            ))}
          </ul>
        )}
        {check.columns
          .filter((c) => c.engine.length > 0 && c.status !== "agrees")
          .map((c) => (
            <div key={c.index} className="vern-guide-check-readings">
              <strong>{c.word}</strong> in the engine:
              <ul>
                {c.engine.map((r, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: readings are positional
                  <li key={i}>{joinMorphs(r)}</li>
                ))}
              </ul>
            </div>
          ))}
        {check.columns
          .filter((c) => c.status === "unchecked" && c.reason)
          .map((c) => (
            <p key={c.index} className="vern-guide-check-reason">
              {c.word || `word ${c.index + 1}`}: not checked ({c.reason})
            </p>
          ))}
      </details>
    </aside>
  );
}

const ANSWER_LABEL = {
  confirmed: "uses it",
  maybe: "maybe",
  undecided: "undecided",
  no: "no",
} as const;

const NOT_RUN: Record<Extract<GuideQueryResult, { state: "not-loaded" }>["reason"], string> = {
  "no-project": "No FieldWorks project is open.",
  "no-grammar": "No Vern project has this Guide's language.",
  "engine-not-loaded":
    "The project's engine is not started yet. Use Run checks at the top of the Guide in the editor to start it.",
};

/**
 * The live result of a `motif-query` block (#14): read only, drawn apart from the Guide text, with the counts of
 * every answer the search gave and the first few words. A query vern cannot run says why; nothing is hidden.
 */
function QueryResultView({ result }: { result: GuideQueryResult }) {
  return (
    <aside
      className="vern-guide-check vern-guide-query"
      aria-label="Query result"
      data-source="engine"
      data-state={result.state}
    >
      <strong>Live result</strong> (searched in the workspace files; read only, not Guide text)
      {result.ignored && result.ignored.length > 0 ? (
        <p className="vern-guide-check-note">Ignored in Vern: {result.ignored.join(", ")}</p>
      ) : null}
      {result.state === "done" ? (
        <>
          <p className="vern-guide-query-counts">
            {result.counts.confirmed} use it, {result.counts.maybe} maybe, {result.counts.undecided}{" "}
            undecided, {result.counts.no} no, in {result.wordforms} distinct words of {result.files}{" "}
            file(s).
            {result.truncated > 0
              ? ` ${result.truncated} words were not searched (word limit).`
              : ""}
            {result.readErrors > 0 ? ` ${result.readErrors} file(s) could not be read.` : ""}
          </p>
          {result.hits.length > 0 ? (
            <table className="vern-guide-query-hits">
              <thead>
                <tr>
                  <th>Word</th>
                  <th>Answer</th>
                  <th>Found</th>
                </tr>
              </thead>
              <tbody>
                {result.hits.map((h) => (
                  <tr key={h.wordform} data-answer={h.answer}>
                    <td>{h.wordform}</td>
                    <td>
                      {ANSWER_LABEL[h.answer]}
                      {h.reason ? ` (${reasonText(h.reason)})` : ""}
                    </td>
                    <td>
                      {h.occurrences}
                      {h.first ? ` (${h.first.path}:${h.first.line + 1})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No word matched.</p>
          )}
          {result.hitsOmitted > 0 ? <p>{result.hitsOmitted} more word(s) not listed.</p> : null}
        </>
      ) : result.state === "refused" ? (
        <p role="alert">
          <strong>Refused.</strong> {result.message}
        </p>
      ) : result.state === "error" ? (
        <p role="alert">
          <strong>Cannot run this query.</strong> {result.message}
        </p>
      ) : result.state === "not-loaded" ? (
        <p>
          <strong>Not run.</strong> {NOT_RUN[result.reason]}
        </p>
      ) : (
        <p>
          <strong>Not run.</strong> {result.message}
        </p>
      )}
    </aside>
  );
}

const FENCE_TITLE: Record<FenceBlock["fence"], string> = {
  "motif-query": "Query",
  "motif-claim": "Claim",
  "motif-show": "Show",
};

/** A read-only definition card: the block's own text, never run. */
function FenceCard({ block }: { block: FenceBlock }) {
  const name = block.entries.find(
    (e) => e.key === "title" || e.key === "id" || e.key === "query",
  )?.value;
  return (
    <section
      className="vern-guide-card"
      data-kind={block.fence}
      aria-label={`${FENCE_TITLE[block.fence]} definition`}
    >
      <header>
        <span className="vern-guide-card-kind">{FENCE_TITLE[block.fence]}</span>
        {name ? <span className="vern-guide-card-name">{name}</span> : null}
      </header>
      <dl>
        {block.entries.map((e, i) =>
          e.key === "" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat keys (expect) and keep their order
            <dd key={i} className="vern-guide-card-raw">
              {e.value}
            </dd>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat keys (expect) and keep their order
            <div key={i} className="vern-guide-card-entry" data-key={e.key}>
              <dt>{e.key}</dt>
              <dd>{e.key === "run" ? <code>{e.value}</code> : e.value}</dd>
            </div>
          ),
        )}
      </dl>
    </section>
  );
}

function Cells({ cells, systems, as: Tag }: { cells: Cell[]; systems: Systems; as: "th" | "td" }) {
  return (
    <>
      {cells.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
        <Tag key={i}>
          <Runs runs={c} systems={systems} />
        </Tag>
      ))}
    </>
  );
}

function BlockView({
  block,
  systems,
  index,
  checks,
  query,
  doc,
  numbering,
}: {
  block: Block;
  systems: Systems;
  index: number;
  doc: FwmdDocument;
  numbering: ReturnType<typeof numberExamples>;
  checks: GuideChecks | undefined;
  query: GuideQueryResult | undefined;
}) {
  switch (block.kind) {
    case "paragraph":
      return <Paragraph runs={block.runs} systems={systems} />;
    case "heading": {
      const Tag = `h${block.level}` as "h1" | "h2" | "h3";
      return (
        <Tag {...(block.guid ? { id: `guid-${block.guid}`, "data-guid": block.guid } : {})}>
          <Runs runs={block.runs} systems={systems} />
        </Tag>
      );
    }
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag>
          {block.items.map((it, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: items are positional
            <li key={i}>
              <Runs runs={it.runs} systems={systems} />
              {it.glosses?.map((g, k) => {
                const check = checks?.interlinears.find(
                  (x) => x.block === index && x.item?.item === i && x.item.gloss === k,
                );
                const n = numbering.inItems.get(g);
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: glosses are positional
                  <Fragment key={k}>
                    <Gloss
                      block={g}
                      doc={doc}
                      systems={systems}
                      label={n ? `(${n})` : undefined}
                      check={check}
                    />
                    {check && checks ? <EngineCheck check={check} /> : null}
                  </Fragment>
                );
              })}
            </li>
          ))}
        </Tag>
      );
    }
    case "quote":
      return (
        <blockquote>
          <Runs runs={block.runs} systems={systems} />
        </blockquote>
      );
    case "div":
      return (
        <div
          className="vern-guide-div"
          data-style={block.style}
          {...(block.lang !== undefined ? { lang: block.lang } : {})}
          {...(systemOf(systems, block.lang ?? "", block.dir).dir
            ? { dir: systemOf(systems, block.lang ?? "", block.dir).dir }
            : {})}
        >
          {block.paragraphs.map((p, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are positional
            <Paragraph key={i} runs={p.runs} systems={systems} />
          ))}
        </div>
      );
    case "table":
      return (
        <table className="vern-guide-table">
          <thead>
            <tr>
              <Cells cells={block.header} systems={systems} as="th" />
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
              <tr key={i}>
                <Cells cells={row} systems={systems} as="td" />
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "gloss": {
      const check = checks?.interlinears.find((c) => c.block === index && c.member === undefined);
      const n = numbering.blocks[index];
      return (
        <>
          <Gloss
            block={block}
            doc={doc}
            systems={systems}
            label={n ? `(${n})` : undefined}
            check={check}
          />
          {check && checks ? <EngineCheck check={check} /> : null}
        </>
      );
    }
    case "example": {
      const n = numbering.blocks[index];
      return (
        <div className="vern-guide-example" {...(block.id ? { id: block.id } : {})}>
          {n ? <span className="vern-guide-example-number">({n})</span> : null}
          {block.children.map((c, k) => {
            if (c.kind === "paragraph")
              // biome-ignore lint/suspicious/noArrayIndexKey: children are positional
              return <Paragraph key={k} runs={c.runs} systems={systems} />;
            const letter = numbering.members[index]?.[k];
            const check = checks?.interlinears.find((x) => x.block === index && x.member === k);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: children are positional
              <div className="vern-guide-example-member" key={k}>
                <Gloss
                  block={c}
                  doc={doc}
                  systems={systems}
                  label={letter ? `${letter}.` : undefined}
                  check={check}
                />
                {check && checks ? <EngineCheck check={check} /> : null}
              </div>
            );
          })}
        </div>
      );
    }
    case "fence": {
      const why = checks?.unsupported.find((u) => u.block === index);
      return (
        <>
          <FenceCard block={block} />
          {query ? <QueryResultView result={query} /> : null}
          {why ? (
            <aside className="vern-guide-check" aria-label="Not run in Vern" data-source="engine">
              <strong>Not run in Vern.</strong> {why.reason}
            </aside>
          ) : null}
        </>
      );
    }
  }
}

/** A FieldWorks text the Guide links to: its own aside, read only, with where it comes from. */
function ReferenceView({ reference, systems }: { reference: GuideReference; systems: Systems }) {
  return (
    <aside
      className="vern-guide-fw"
      aria-label="FieldWorks text"
      data-source="fieldworks"
      data-kind={reference.kind}
    >
      <header>
        <span className="vern-guide-fw-source">{reference.source}</span>
        <span className="vern-guide-fw-note">
          {" "}
          (FieldWorks text; read only. Changes go through Motif.)
        </span>
      </header>
      {reference.paragraphs.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are positional
        <p key={i}>
          {p.runs.map((r, j) => {
            const ws = systemOf(systems, r.ws);
            return (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
                key={j}
                data-ws={r.ws}
                lang={ws.lang}
                dir={ws.dir}
                style={runStyle(ws, { ...r })}
              >
                {withBreaks(r.text)}
              </span>
            );
          })}
        </p>
      ))}
      {reference.omitted > 0 ? (
        <p className="vern-guide-fw-more">{reference.omitted} more paragraph(s) not shown</p>
      ) : null}
    </aside>
  );
}

/**
 * A line above the Guide when the reader found errors or left part of an export out, so nothing it did not show goes
 * unsaid (#246). The wording holds for a working copy as well as an export.
 */
function UnreadNote({ findings }: { findings: FwmdDocument["findings"] }) {
  const unread = findings.filter((f) => f.severity === "error" || f.id.startsWith("fwmd.export."));
  const first = unread[0];
  if (!first) return null;
  return (
    <aside
      className="vern-guide-check"
      aria-label="Could not be read"
      data-source="reader"
      role="status"
    >
      <strong>
        {unread.length === 1
          ? "1 problem in this file."
          : `${unread.length} problems in this file.`}
      </strong>{" "}
      Text the reader could not keep may be missing below or shown as plain text. First:{" "}
      {first.message} (line {first.range.start.line + 1}). The editor marks each one.
    </aside>
  );
}

/**
 * Renders a Guide: the typed fwmd model with the language, direction and font of each writing system taken
 * from the front matter. Query, claim and show blocks are definition cards; nothing here runs a query. `checks` and `queries` add read-only engine verdicts and live results.
 */
const NOT_RUN_BUTTON: Record<string, string> = {
  nothing: "This Guide has no example or query that Vern runs.",
  "no-project": "Open a FieldWorks project first (Vern: Pick FieldWorks Project).",
  "no-grammar": "No open project has this Guide's language.",
};

/**
 * "Run checks" in the preview (#270): the lens and title button live in the editor, so a reader of the preview
 * needs one here. It starts the engines the Guide needs on the person's say-so; the results follow in the view.
 */
function RunChecksButton({ run }: { run: () => Promise<{ state: string }> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>();
  const press = () => {
    setBusy(true);
    setNote(undefined);
    run().then(
      (r) => {
        setBusy(false);
        setNote(NOT_RUN_BUTTON[r.state]);
      },
      (e: Error) => {
        setBusy(false);
        setNote(`Run checks failed: ${e.message}`);
      },
    );
  };
  return (
    <div className="vern-guide-runbar">
      <button type="button" className="vern-guide-runchecks" disabled={busy} onClick={press}>
        {busy ? "Running checks..." : "Run checks"}
      </button>
      {note ? <span role="status">{note}</span> : null}
    </div>
  );
}

export function GuideView({
  document,
  checks,
  references,
  queries,
  numbered = true,
  onRunChecks,
  firstLabel,
}: {
  /** Shows a "Run checks" button that starts the engines and checks again (the preview passes it; a one-block widget does not). */
  onRunChecks?: (() => Promise<{ state: string }>) | undefined;
  document: FwmdDocument;
  /** For a one-block view of a gloss: the number the whole document gives it (`2`, or `2b` in a group), shown as `(2)`. */
  firstLabel?: string | undefined;
  /** False for a one-block view (the live editor's widget), where a number counted from 1 would be wrong. */
  numbered?: boolean;
  /** The engine's read-only verdicts on the examples; drawn beside the blocks, never in them. */
  checks?: GuideChecks | undefined;
  /** FieldWorks text the links name, by lower-case guid; shown read only after the block that links to it. */
  references?: Record<string, GuideReference> | undefined;
  /** The live results of the `motif-query` blocks, by block; drawn after the block's own card, read only. */
  queries?: readonly GuideQueryResult[] | undefined;
}) {
  const systems: Systems = document.frontMatter?.writingSystems ?? {};
  const numbering = numberExamples(document);
  if (!numbered) {
    numbering.byId.clear();
    numbering.blocks.fill(undefined);
    if (firstLabel !== undefined) numbering.blocks[0] = firstLabel;
  }
  return (
    <ExampleLabels.Provider value={numbering.byId}>
      <article className="vern-guide" aria-label="Guide">
        {onRunChecks ? <RunChecksButton run={onRunChecks} /> : null}
        <UnreadNote findings={document.findings} />
        {checks?.note ? (
          <aside className="vern-guide-check" aria-label="Engine check note" data-source="engine">
            {checks.note}
          </aside>
        ) : null}
        {document.blocks.map((b, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional
          <div key={i} className="vern-guide-block" data-block={i}>
            <BlockView
              block={b}
              systems={systems}
              index={i}
              doc={document}
              numbering={numbering}
              checks={checks}
              query={queries?.find((q) => q.block === i)}
            />
            {references
              ? blockLinkGuids(b).flatMap((g) => {
                  const r = references[g.toLowerCase()];
                  return r ? [<ReferenceView key={g} reference={r} systems={systems} />] : [];
                })
              : null}
          </div>
        ))}
      </article>
    </ExampleLabels.Provider>
  );
}
