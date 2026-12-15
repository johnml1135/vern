import {
  type Block,
  blockLinkGuids,
  type FwmdDocument,
  type GuideChecks,
  type InterlinearCheck,
  numberExamples,
  type Run,
  type WritingSystem,
} from "@vern/fwmd";
import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useState,
} from "react";
import {
  fenceCardSpec,
  glossSpec,
  h,
  paragraphSpec,
  queryResultSpec,
  runSpec,
  runStyle,
  type Spec,
  systemOf,
  tableSpec,
  unreadNoteSpec,
  withBreaks,
} from "./guide-elements.ts";
import type { GuideQueryResult, GuideReference } from "./protocol.ts";
import "./primitives/theme.css";
import "./GuideView.css";

type Systems = Record<string, WritingSystem>;

/** The labels of the document's numbered examples by id (`2`, `2b`): a link written `(2)` to one shows its number (R-L2-8). */
const ExampleLabels = createContext<ReadonlyMap<string, string>>(new Map());

/**
 * A card from the shared element description (guide-elements.ts), as React elements. The live editor draws the same
 * description as plain DOM, so this file holds no markup of a gloss, a table, a query or a definition card of its own.
 */
function Described({ spec }: { spec: Spec }): ReactNode {
  return describe(spec);
}

const camel = (p: string) =>
  p.startsWith("--") ? p : p.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function describe(spec: Spec | string): ReactNode {
  if (typeof spec === "string") return spec;
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(spec.attrs)) {
    if (v === undefined) continue;
    if (typeof v === "string") props[k === "class" ? "className" : k] = v;
    else props.style = Object.fromEntries(Object.entries(v).map(([p, x]) => [camel(p), x]));
  }
  return createElement(spec.tag, props, ...spec.children.map(describe));
}

function RunView({ run, systems }: { run: Run; systems: Systems }) {
  return <Described spec={runSpec(run, systems, useContext(ExampleLabels))} />;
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
  return <Described spec={paragraphSpec(runs, systems, useContext(ExampleLabels))} />;
}

/** A gloss from the shared description; the label is the number as shown. */
function Gloss({
  block,
  doc,
  systems,
  label,
  check,
}: {
  block: Parameters<typeof glossSpec>[0];
  doc: FwmdDocument;
  systems: Systems;
  label: string | undefined;
  check: InterlinearCheck | undefined;
}) {
  const defaults = { vernacular: doc.vernacular, analysis: doc.analysis };
  return <Described spec={glossSpec(block, defaults, systems, label, check)} />;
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
  const labels = useContext(ExampleLabels);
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
      return <Described spec={tableSpec(block, systems, labels)} />;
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
          <Described spec={fenceCardSpec(block)} />
          {query ? <Described spec={queryResultSpec(query)} /> : null}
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
              <Fragment
                // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
                key={j}
              >
                <Described
                  spec={h(
                    "span",
                    { "data-ws": r.ws, lang: ws.lang, dir: ws.dir, style: runStyle(ws, { ...r }) },
                    ...withBreaks(r.text),
                  )}
                />
              </Fragment>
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
  const unread = unreadNoteSpec(document.findings);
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
        {unread ? <Described spec={unread} /> : null}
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
