import type { WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import {
  type Headwords,
  type InterlinearModel,
  interlinearModels,
  statusView,
} from "@vern/ui/host";

/** How many analyses a hover stacks; the panel has the rest. */
export const MAX_ANALYSES = 5;

/** Escapes markdown punctuation in text that came from a project. */
export function md(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!|<>~-]/g, "\\$&").replace(/\r?\n/g, " ");
}

/** Escapes text for HTML content and double-quoted attributes. */
export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// VS Code's hover sanitiser keeps the tags and attributes listed in hover-allowlist.ts (table tags, b, i, small, span, a
// and more). It drops class, dir, lang and every style but span colour and background-colour, so the markup carries
// meaning in plain text and the colours are a bonus: a build that drops them still shows every row.
// See docs/design/analysis.md.
const MUTED = 'style="color:var(--vscode-descriptionForeground);"';
const LINK = 'style="color:var(--vscode-textLink-foreground);"';

const RLI = "⁧";
const PDI = "⁩";

function cellHtml(
  key: string,
  text: string,
  rtl: boolean,
  isNull: boolean,
  added: boolean,
): string {
  // The sanitiser drops `dir`, so an isolate keeps a right-to-left form's marker at its own edge.
  const t = esc(rtl ? `${RLI}${text}${PDI}` : text);
  const body = isNull
    ? `<span ${MUTED}>${t}</span>`
    : key === "morphemes" || key === "word"
      ? `<b>${t}</b>`
      : key === "gram"
        ? t === ""
          ? t
          : `<i><span ${LINK}>${t}</span></i>`
        : t;
  // Plain text carries the meaning so a theme or build that drops color still marks an Added stem (#715).
  if (!added) return body;
  const tag = `<small><span ${MUTED}>(added)</span></small>`;
  return body === "" ? tag : `${body} ${tag}`;
}

function tableHtml(m: InterlinearModel): string {
  const span = Math.max(m.columns, 1) + 1;
  const head = `<tr><th align="left" colspan="${span}">${m.tab}${m.guessed ? " (guessed)" : ""}</th></tr>`;
  const rows = m.rows
    .filter((r) => r.key !== "word")
    .map((r) => {
      const label = `<td><small><span ${MUTED}>${esc(r.label)}</span></small></td>`;
      const cells = r.cells.map(
        (c) =>
          `<td${c.title ? ` title="${esc(c.title)}"` : ""}>${cellHtml(r.key, c.text, c.rtl, c.isNull === true, c.added === true)}</td>`,
      );
      return `<tr>${label}${cells.join("")}</tr>`;
    });
  return `<table>${head}${rows.join("")}</table>`;
}

/**
 * The dense hover for a vernacular word: its status, then every analysis (to `MAX_ANALYSES`) stacked as
 * the same interlinear table the panel draws, headed A1, A2, and a link into the panel. One line of
 * HTML with no blank line, so the markdown parser keeps it one block; the host sets `supportHtml`.
 * `openPanel` is a command URI for the "Open in panel" link.
 */
export function hoverHtml(
  a: WordAnalysis,
  ws: readonly WsInfo[],
  openPanel: string,
  headwords: Headwords = {},
): string {
  const view = statusView(a);
  const models = interlinearModels(a, ws, headwords);
  const link = `<a href="${esc(openPanel)}">Open in panel</a>`;
  const more = models.length - MAX_ANALYSES;
  const tail = `<div>${more > 0 ? `+${more} more — ${link}` : link}</div>`;
  // The word is the same for every analysis, so its Word row is drawn once, above them.
  const word = models[0]?.rows.find((r) => r.key === "word")?.cells[0];
  const top =
    word === undefined
      ? `<div title="${esc(view.tooltip)}"><b>${esc(a.word)}</b> · ${esc(view.label)}</div>`
      : `<div title="${esc(view.tooltip)}">${esc(view.label)}</div><table><tr><td><small><span ${MUTED}>Word</span></small></td><td>${cellHtml("word", word.text, word.rtl, false, false)}</td></tr></table>`;
  return `<div>${top}${models.slice(0, MAX_ANALYSES).map(tableHtml).join("")}${tail}</div>`;
}
