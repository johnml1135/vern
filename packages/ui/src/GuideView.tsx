import {
  type Block,
  blockLinkGuids,
  type FwmdDocument,
  type GuideChecks,
  type InterlinearCheck,
  type WritingSystem,
} from "@vern/fwmd";
import {
  createElement,
  Fragment,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  fenceCardSpec,
  h,
  queryResultSpec,
  runStyle,
  type Spec,
  systemOf,
  unreadNoteSpec,
  withBreaks,
} from "./guide-elements.ts";
import { type ProjectWritingSystems, renderGuideBlocks } from "./guide-html.ts";
import type { GuideQueryResult, GuideReference } from "./protocol.ts";
import "./primitives/theme.css";
import "./GuideView.css";

type Systems = Record<string, WritingSystem>;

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

/** Which gloss of a block (in document order, valid or not) an engine check is about. */
function glossSlot(block: Block, check: InterlinearCheck): number {
  if (block.kind === "example")
    return block.children.slice(0, check.member ?? 0).filter((c) => c.kind === "gloss").length;
  if (block.kind === "list" && check.item) {
    const before = block.items
      .slice(0, check.item.item)
      .reduce((n, it) => n + (it.glosses?.length ?? 0), 0);
    return before + check.item.gloss;
  }
  return 0;
}

const STATUS_LABEL: Record<string, string> = {
  agrees: "agrees with the engine",
  "morphemes-differ": "no analysis uses these morphemes",
  "glosses-differ": "morphemes found, glosses differ",
  "not-parsing": "no analysis",
  unchecked: "not checked",
};

/**
 * The text of one block, as markdown-it-fwmd drew it. The engine's verdict on each word is marked on the word's
 * cell afterwards (the plugin's HTML has no place for it), and the verdict's own aside follows the block.
 */
function TextHtml({
  html,
  block,
  checks,
}: {
  html: string;
  block: Block;
  checks: InterlinearCheck[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the markup is replaced when html changes, and the marks with it
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const glosses = [...root.querySelectorAll("table.gloss, pre.gloss-invalid")];
    for (const c of checks) {
      const cells = glosses[glossSlot(block, c)]?.querySelectorAll("tr.tx > td");
      for (const col of c.columns) {
        const cell = cells?.[col.index];
        if (!cell) continue;
        cell.setAttribute("data-check", col.status);
        cell.setAttribute("title", col.reason ?? STATUS_LABEL[col.status] ?? col.status);
      }
    }
  }, [html, checks, block]);
  // The plugin escapes raw HTML (html: false), so this string holds only markup it wrote itself.
  // biome-ignore lint/security/noDangerouslySetInnerHtml: see above
  return <div ref={ref} className="vern-guide-html" dangerouslySetInnerHTML={{ __html: html }} />;
}

function BlockView({
  block,
  html,
  index,
  checks,
  query,
}: {
  block: Block;
  html: string | undefined;
  index: number;
  checks: GuideChecks | undefined;
  query: GuideQueryResult | undefined;
}) {
  const mine = useMemo(
    () => checks?.interlinears.filter((c) => c.block === index) ?? [],
    [checks, index],
  );
  if (block.kind === "fence") {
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
  return (
    <>
      {html !== undefined ? <TextHtml html={html} block={block} checks={mine} /> : null}
      {checks
        ? mine.map((c) => (
            <EngineCheck
              key={`${c.member ?? ""}.${c.item?.item ?? ""}.${c.item?.gloss ?? ""}`}
              check={c}
            />
          ))
        : null}
    </>
  );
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
  projectWritingSystems,
  onRunChecks,
}: {
  /** Shows a "Run checks" button that starts the engines and checks again (the preview passes it). */
  onRunChecks?: (() => Promise<{ state: string }>) | undefined;
  /** The document the reader made (it carries its source text). */
  document: FwmdDocument;
  /** The engine's read-only verdicts on the examples; drawn beside the blocks, never in them. */
  checks?: GuideChecks | undefined;
  /** FieldWorks text the links name, by lower-case guid; shown read only after the block that links to it. */
  references?: Record<string, GuideReference> | undefined;
  /** The live results of the `motif-query` blocks, by block; drawn after the block's own card, read only. */
  queries?: readonly GuideQueryResult[] | undefined;
  /** The open project's writing systems, for the tags the Guide does not declare. */
  projectWritingSystems?: ProjectWritingSystems | undefined;
}) {
  const systems: Systems = document.frontMatter?.writingSystems ?? {};
  const unread = unreadNoteSpec(document.findings);
  const html = useMemo(
    () => renderGuideBlocks(document, projectWritingSystems),
    [document, projectWritingSystems],
  );
  return (
    <article className="vern-guide" aria-label="Guide">
      {onRunChecks ? <RunChecksButton run={onRunChecks} /> : null}
      {unread ? <Described spec={unread} /> : null}
      {checks?.note ? (
        <aside className="vern-guide-check" aria-label="Engine check note" data-source="engine">
          {checks.note}
        </aside>
      ) : null}
      {document.blocks.map((b, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional
          key={i}
          className="vern-guide-block"
          data-block={i}
          {...(b.kind === "heading" && b.guid ? { id: `guid-${b.guid}`, "data-guid": b.guid } : {})}
        >
          <BlockView
            block={b}
            html={html[i]}
            index={i}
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
  );
}
