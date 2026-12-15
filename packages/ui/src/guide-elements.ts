// The Guide's cards as ONE element description (#390). The preview (GuideView, React) and the live editor's block
// widgets (plain DOM) both draw a gloss, a table, a query/claim/show card, a query result and a run of text from the
// descriptions here, so the markup cannot drift and neither side keeps a renderer of its own. A description is plain
// data: `toDom` turns it into DOM (no React root), GuideView turns the same data into React elements.
// This module imports no React, so the live editor's page carries none.

import {
  analyseGloss,
  type Cell,
  type FenceBlock,
  type FwmdDocument,
  findWritingSystem,
  type GlossBlock,
  type InterlinearCheck,
  type Run,
  safeHref,
  type TableBlock,
  tierTag,
  type WritingSystem,
} from "@vern/fwmd";
import type { GuideQueryResult } from "./protocol.ts";
import { reasonText } from "./reasons.ts";
import "./primitives/theme.css";
import "./GuideView.css";

type Systems = Record<string, WritingSystem>;

/** One element: attributes in HTML spelling (`class`, `aria-label`, `data-*`); `style` is CSS property to value. */
export interface Spec {
  tag: string;
  attrs: Record<string, string | Record<string, string> | undefined>;
  children: (Spec | string)[];
}

/** An element description. */
export function h(
  tag: string,
  attrs: Spec["attrs"] = {},
  ...children: (Spec | string | undefined | null | false)[]
): Spec {
  return { tag, attrs, children: children.filter((c): c is Spec | string => !!c || c === "") };
}

/** The description as DOM. Attribute and style values are written as given: callers must pass trusted values (fixed strings, numbers, the sanitised font name), never Guide text. */
export function toDom(spec: Spec | string): Node {
  if (typeof spec === "string") return document.createTextNode(spec);
  const node = document.createElement(spec.tag);
  for (const [k, v] of Object.entries(spec.attrs)) {
    if (v === undefined) continue;
    if (typeof v === "string") node.setAttribute(k, v);
    else
      node.setAttribute(
        "style",
        Object.entries(v)
          .map(([p, x]) => `${p}: ${x}`)
          .join("; "),
      );
  }
  for (const c of spec.children) if (c !== "") node.append(toDom(c));
  return node;
}

/** The labels of the document's numbered examples by id (`2`, `2b`): a link written `(2)` to one shows its number (R-L2-8). */
export type ExampleLabels = ReadonlyMap<string, string>;

/** What a view paints for a tag: the language, the direction and the font the front matter gives it. */
interface SystemLook {
  lang?: string;
  dir?: "ltr" | "rtl";
  font: string;
}

/** An empty tag is text in no declared language (FWMD L1); an explicit `dir` beats the front matter (R-L1-9). */
export function systemOf(systems: Systems, tag: string, dir?: "ltr" | "rtl"): SystemLook {
  const entry = findWritingSystem(systems, tag);
  const look: SystemLook = { font: entry?.font ?? "" };
  if (tag !== "") look.lang = tag;
  const direction = dir ?? entry?.direction;
  if (direction) look.dir = direction;
  return look;
}

/** The text with a `<br>` at each hard line break (U+2028). */
export function withBreaks(text: string): (Spec | string)[] {
  const out: (Spec | string)[] = [];
  text.split(String.fromCharCode(0x2028)).forEach((p, i) => {
    if (i > 0) out.push(h("br"));
    out.push(p);
  });
  return out;
}

export function runStyle(ws: SystemLook, run: Run): Record<string, string> | undefined {
  const style: Record<string, string> = {};
  // A quote or backslash in a font name would end the CSS string early.
  const font = ws.font.replace(/["\\\p{Cc}]/gu, "");
  if (font) style["font-family"] = `"${font}", var(--vern-font)`;
  if (run.props?.bold === "on") style["font-weight"] = "bold";
  if (run.props?.italic === "on") style["font-style"] = "italic";
  return Object.keys(style).length > 0 ? style : undefined;
}

/** One run of text: its language, direction, font and style; a link when it is one. */
export function runSpec(run: Run, systems: Systems, labels: ExampleLabels): Spec {
  const ws = systemOf(systems, run.ws, run.dir);
  let node: (Spec | string)[] = withBreaks(run.text);
  if (run.props?.superscript === "super") node = [h("sup", {}, ...node)];
  else if (run.props?.superscript === "sub") node = [h("sub", {}, ...node)];
  const span = h(
    "span",
    {
      class: "vern-guide-run",
      lang: ws.lang,
      dir: ws.dir,
      "data-ws": run.ws,
      "data-style": run.props?.s133,
      style: runStyle(ws, run),
    },
    ...node,
  );
  const exampleId = run.objData?.startsWith("\u0004#") ? run.objData.slice(2) : undefined;
  const exampleLabel = exampleId !== undefined ? labels.get(exampleId) : undefined;
  if (exampleId !== undefined && exampleLabel !== undefined)
    return h(
      "a",
      { class: "vern-guide-link vern-guide-example-ref", href: `#${exampleId}` },
      `(${exampleLabel})`,
    );
  if (run.link?.guid)
    return h(
      "a",
      {
        class: "vern-guide-link",
        href: `#guid-${run.link.guid}`,
        "data-guid": run.link.guid,
        "data-tool": run.link.tool,
      },
      span,
    );
  const href = run.objData?.startsWith("\u0004") ? safeHref(run.objData.slice(1)) : undefined;
  if (href) return h("a", { class: "vern-guide-link", href, rel: "noreferrer noopener" }, span);
  return span;
}

/** A paragraph of runs; an empty one is a hidden spacer. */
export function paragraphSpec(runs: Run[], systems: Systems, labels: ExampleLabels): Spec {
  if (runs.length === 0) return h("p", { class: "vern-guide-empty", "aria-hidden": "true" });
  return h("p", {}, ...runs.map((r) => runSpec(r, systems, labels)));
}

const cells = (row: Cell[], systems: Systems, labels: ExampleLabels, tag: "th" | "td") =>
  row.map((c) => h(tag, {}, ...c.map((r) => runSpec(r, systems, labels))));

/** A pipe table. */
export function tableSpec(block: TableBlock, systems: Systems, labels: ExampleLabels): Spec {
  return h(
    "table",
    { class: "vern-guide-table" },
    h("thead", {}, h("tr", {}, ...cells(block.header, systems, labels, "th"))),
    h("tbody", {}, ...block.rows.map((row) => h("tr", {}, ...cells(row, systems, labels, "td")))),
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

/** The default languages of the document a gloss is in (`.v` and `.a`). */
export interface GlossDefaults {
  vernacular: string;
  analysis: string;
}

/**
 * One gloss (FWMD R-L2-6): a grid with one column per morpheme, the `tx` words spanning their morphemes, and the
 * translation tiers below. An invalid gloss is the text as written (R-L2-5). `label` is the number as shown, `(2)`
 * or `a.`; `check` adds the engine's verdict column (the preview only).
 */
export function glossSpec(
  block: GlossBlock,
  defaults: GlossDefaults,
  systems: Systems,
  label: string | undefined,
  check?: InterlinearCheck,
): Spec {
  const { alignment } = analyseGloss(block, defaults);
  const idProps = block.id ? { id: block.id } : {};
  const labels: ExampleLabels = new Map();
  if (!alignment)
    return h(
      "figure",
      {
        class: "vern-guide-gloss",
        "aria-label": "Interlinear gloss",
        "data-invalid": "true",
        ...idProps,
      },
      h(
        "pre",
        { class: "vern-guide-gloss-invalid" },
        block.lines
          .map((l) =>
            l.marker === ""
              ? l.text
              : `\\${l.marker}${l.tag !== undefined ? `-${l.tag}` : ""}  ${l.text}`,
          )
          .join("\n"),
      ),
    );
  const tagOf = (l: GlossBlock["lines"][number]) => tierTag(l, defaults) ?? "";
  const line = (marker: string) => block.lines.find((l) => l.marker === marker);
  const rowMarkers = ["tx", "mb", "ge", "ps"].filter((m) => line(m) !== undefined);
  const starts: number[] = [];
  let at = 0;
  for (const w of alignment.words) {
    starts.push(at);
    at += Math.max(1, w.morphs.length);
  }
  const width = Math.max(1, at);
  const cell = (marker: string, text: string, col: number, span: number) => {
    const l = line(marker);
    return h(
      "span",
      {
        class: `vern-guide-il-cell vern-guide-il-${marker}`,
        "data-line": marker,
        style: {
          "grid-row": String(rowMarkers.indexOf(marker) + 1),
          "grid-column": `${col + 1} / span ${span}`,
        },
      },
      runSpec({ text, ws: l ? tagOf(l) : "" }, systems, labels),
    );
  };
  const grid: Spec[] = [];
  alignment.words.forEach((w, wi) => {
    const col = starts[wi] ?? 0;
    grid.push(cell("tx", w.text, col, Math.max(1, w.morphs.length)));
    w.morphs.forEach((m, mi) => {
      grid.push(cell("mb", m.mb, col + mi, 1));
      grid.push(cell("ge", m.ge, col + mi, 1));
      if (m.ps !== undefined) grid.push(cell("ps", m.ps, col + mi, 1));
    });
  });
  for (const c of check?.columns ?? [])
    grid.push(
      h("span", {
        class: "vern-guide-il-check",
        "data-line": "check",
        "data-status": c.status,
        style: {
          "grid-row": String(rowMarkers.length + 1),
          "grid-column": `${(starts[c.index] ?? 0) + 1} / span ${Math.max(1, alignment.words[c.index]?.morphs.length ?? 1)}`,
        },
        title: c.reason ?? statusLabel(c.status),
        role: "img",
        "aria-label": statusLabel(c.status),
      }),
    );
  return h(
    "figure",
    { class: "vern-guide-gloss", "aria-label": "Interlinear gloss", ...idProps },
    label ? h("span", { class: "vern-guide-gloss-number" }, label) : undefined,
    h(
      "div",
      {
        class: "vern-guide-interlinear-grid",
        style: { "grid-template-columns": `repeat(${width}, max-content)` },
      },
      ...grid,
    ),
    ...block.lines
      .filter((l) => TIERS_BELOW.includes(l.marker))
      .map((l) =>
        h(
          "figcaption",
          { class: `vern-guide-il-${l.marker}`, "data-line": l.marker },
          runSpec({ text: l.text, ws: tagOf(l) }, systems, labels),
        ),
      ),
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
export function queryResultSpec(result: GuideQueryResult): Spec {
  const body: (Spec | string | undefined)[] = [];
  if (result.state === "done") {
    body.push(
      h(
        "p",
        { class: "vern-guide-query-counts" },
        `${result.counts.confirmed} use it, ${result.counts.maybe} maybe, ${result.counts.undecided} undecided, ${result.counts.no} no, in ${result.wordforms} distinct words of ${result.files} file(s).` +
          (result.truncated > 0
            ? ` ${result.truncated} words were not searched (word limit).`
            : "") +
          (result.readErrors > 0 ? ` ${result.readErrors} file(s) could not be read.` : ""),
      ),
    );
    body.push(
      result.hits.length > 0
        ? h(
            "table",
            { class: "vern-guide-query-hits" },
            h(
              "thead",
              {},
              h("tr", {}, h("th", {}, "Word"), h("th", {}, "Answer"), h("th", {}, "Found")),
            ),
            h(
              "tbody",
              {},
              ...result.hits.map((hit) =>
                h(
                  "tr",
                  { "data-answer": hit.answer },
                  h("td", {}, hit.wordform),
                  h(
                    "td",
                    {},
                    `${ANSWER_LABEL[hit.answer]}${hit.reason ? ` (${reasonText(hit.reason)})` : ""}`,
                  ),
                  h(
                    "td",
                    {},
                    `${hit.occurrences}${hit.first ? ` (${hit.first.path}:${hit.first.line + 1})` : ""}`,
                  ),
                ),
              ),
            ),
          )
        : h("p", {}, "No word matched."),
    );
    if (result.hitsOmitted > 0)
      body.push(h("p", {}, `${result.hitsOmitted} more word(s) not listed.`));
  } else if (result.state === "refused")
    body.push(h("p", { role: "alert" }, h("strong", {}, "Refused."), ` ${result.message}`));
  else if (result.state === "error")
    body.push(
      h("p", { role: "alert" }, h("strong", {}, "Cannot run this query."), ` ${result.message}`),
    );
  else if (result.state === "not-loaded")
    body.push(h("p", {}, h("strong", {}, "Not run."), ` ${NOT_RUN[result.reason]}`));
  else body.push(h("p", {}, h("strong", {}, "Not run."), ` ${result.message}`));
  return h(
    "aside",
    {
      class: "vern-guide-check vern-guide-query",
      "aria-label": "Query result",
      "data-source": "engine",
      "data-state": result.state,
    },
    h("strong", {}, "Live result"),
    " (searched in the workspace files; read only, not Guide text)",
    result.ignored && result.ignored.length > 0
      ? h("p", { class: "vern-guide-check-note" }, `Ignored in Vern: ${result.ignored.join(", ")}`)
      : undefined,
    ...body,
  );
}

const FENCE_TITLE: Record<FenceBlock["fence"], string> = {
  "motif-query": "Query",
  "motif-claim": "Claim",
  "motif-show": "Show",
};

/** A read-only definition card: the block's own text, never run. */
export function fenceCardSpec(block: FenceBlock): Spec {
  const name = block.entries.find(
    (e) => e.key === "title" || e.key === "id" || e.key === "query",
  )?.value;
  return h(
    "section",
    {
      class: "vern-guide-card",
      "data-kind": block.fence,
      "aria-label": `${FENCE_TITLE[block.fence]} definition`,
    },
    h(
      "header",
      {},
      h("span", { class: "vern-guide-card-kind" }, FENCE_TITLE[block.fence]),
      name ? h("span", { class: "vern-guide-card-name" }, name) : undefined,
    ),
    h(
      "dl",
      {},
      ...block.entries.map((e) =>
        e.key === ""
          ? h("dd", { class: "vern-guide-card-raw" }, e.value)
          : h(
              "div",
              { class: "vern-guide-card-entry", "data-key": e.key },
              h("dt", {}, e.key),
              h("dd", {}, e.key === "run" ? h("code", {}, e.value) : e.value),
            ),
      ),
    ),
  );
}

/**
 * A line above the Guide when the reader found errors or left part of an export out, so nothing it did not show goes
 * unsaid (#246). The wording holds for a working copy as well as an export.
 */
export function unreadNoteSpec(findings: FwmdDocument["findings"]): Spec | undefined {
  const unread = findings.filter((f) => f.severity === "error" || f.id.startsWith("fwmd.export."));
  const first = unread[0];
  if (!first) return undefined;
  return h(
    "aside",
    {
      class: "vern-guide-check",
      "aria-label": "Could not be read",
      "data-source": "reader",
      role: "status",
    },
    h(
      "strong",
      {},
      unread.length === 1 ? "1 problem in this file." : `${unread.length} problems in this file.`,
    ),
    ` Text the reader could not keep may be missing below or shown as plain text. First: ${first.message} (line ${first.range.start.line + 1}). The editor marks each one.`,
  );
}
