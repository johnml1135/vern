import {
  alignInterlinear,
  type Block,
  type Cell,
  type FenceBlock,
  type FwmdDocument,
  type InterlinearBlock,
  type Run,
  safeHref,
  type WritingSystem,
} from "@vern/fwmd";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import "./primitives/theme.css";
import "./GuideView.css";

/** What a Guide view needs of a writing system when the file's front matter does not list it. */
const FALLBACK_WS: WritingSystem = { lang: "und", dir: "ltr", font: "" };

type Systems = Record<string, WritingSystem>;

function systemOf(systems: Systems, id: string): WritingSystem {
  return systems[id] ?? { ...FALLBACK_WS, lang: id.split("-x-")[0] ?? id };
}

function runStyle(ws: WritingSystem, run: Run): CSSProperties {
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
  const ws = systemOf(systems, run.ws);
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

interface Piece {
  text: string;
  run: Run;
}

/** Whitespace tokens of a labelled line; a token keeps the runs it spans, so each piece keeps its writing system. */
function tokensOf(runs: Run[]): Piece[][] {
  const out: Piece[][] = [];
  let open = false;
  for (const run of runs) {
    run.text.split(/(\s+)/).forEach((part) => {
      if (part === "") return;
      if (/^\s+$/.test(part)) {
        open = false;
        return;
      }
      if (!open) {
        out.push([]);
        open = true;
      }
      out[out.length - 1]?.push({ text: part, run });
    });
  }
  return out;
}

function Interlinear({ block, systems }: { block: InterlinearBlock; systems: Systems }) {
  const line = (label: string) => block.lines.find((l) => l.label === label);
  const rows = ["word", "morphemes", "gloss"].map((label) => ({
    label,
    tokens: tokensOf(line(label)?.runs ?? []),
  }));
  const aligned = alignInterlinear(block.lines);
  const translation = line("translation");
  return (
    <figure
      className="vern-guide-interlinear"
      aria-label="Interlinear gloss"
      data-misaligned={aligned.misaligned ? "true" : undefined}
    >
      <div
        className="vern-guide-interlinear-grid"
        style={{ gridTemplateColumns: `repeat(${aligned.columns.length}, max-content)` }}
      >
        {rows.map((row) =>
          aligned.columns.map((_, col) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional by definition
              key={`${row.label}${col}`}
              className={`vern-guide-il-cell vern-guide-il-${row.label}`}
              data-line={row.label}
              style={{ gridRow: rows.indexOf(row) + 1, gridColumn: col + 1 }}
            >
              {(row.tokens[col] ?? []).map((piece, k) => (
                <RunView
                  // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one token
                  key={k}
                  run={{ ...piece.run, text: piece.text }}
                  systems={systems}
                />
              ))}
            </span>
          )),
        )}
      </div>
      {translation ? (
        <figcaption className="vern-guide-il-translation">
          <Runs runs={translation.runs} systems={systems} />
        </figcaption>
      ) : null}
    </figure>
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

function BlockView({ block, systems }: { block: Block; systems: Systems }) {
  switch (block.kind) {
    case "paragraph":
      return <Paragraph runs={block.runs} systems={systems} />;
    case "heading": {
      const Tag = `h${block.level}` as "h1" | "h2" | "h3";
      return (
        <Tag>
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
        <div className="vern-guide-div" data-style={block.style}>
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
    case "interlinear":
      return <Interlinear block={block} systems={systems} />;
    case "fence":
      return <FenceCard block={block} />;
  }
}

/**
 * Renders a Guide: the typed fwmd model with the language, direction and font of each writing system taken
 * from the front matter. Query, claim and show blocks are definition cards; nothing here runs a query.
 */
export function GuideView({ document }: { document: FwmdDocument }) {
  const systems: Systems = document.frontMatter?.writingSystems ?? {};
  return (
    <article className="vern-guide" aria-label="Guide">
      {document.blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional
        <div key={i} className="vern-guide-block" data-block={i}>
          <BlockView block={b} systems={systems} />
        </div>
      ))}
    </article>
  );
}
