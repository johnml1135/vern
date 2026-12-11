import type { WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import { type InterlinearModel, interlinearModels, statusView } from "@vern/ui/host";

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

// The hover's sanitiser keeps only table tags, b/i, span and a. It drops class, dir, lang and every
// style but span colour and background-colour, so the markup carries meaning in plain text and the
// colours are a bonus: a build that drops them still shows every row. See docs/design/analysis.md.
const MUTED = 'style="color:var(--vscode-descriptionForeground);"';
const LINK = 'style="color:var(--vscode-textLink-foreground);"';

const RLI = "⁧";
const PDI = "⁩";

function cellHtml(key: string, text: string, rtl: boolean, isNull: boolean): string {
  // The sanitiser drops `dir`, so an isolate keeps a right-to-left form's marker at its own edge.
  const t = esc(rtl ? `${RLI}${text}${PDI}` : text);
  if (isNull) return `<span ${MUTED}>${t}</span>`;
  switch (key) {
    case "morphemes":
    case "word":
      return `<b>${t}</b>`;
    case "gram":
      return t === "" ? t : `<i><span ${LINK}>${t}</span></i>`;
    default:
      return t;
  }
}

function tableHtml(m: InterlinearModel): string {
  const span = Math.max(m.columns, 1) + 1;
  const head = `<tr><th align="left" colspan="${span}">${m.tab}${m.guessed ? " (guessed)" : ""}</th></tr>`;
  const rows = m.rows.map((r) => {
    const label = `<td><small><span ${MUTED}>${esc(r.label)}</span></small></td>`;
    if (r.span) {
      const c = r.cells[0];
      const text = c ? cellHtml(r.key, c.text, c.rtl, false) : "";
      return `<tr>${label}<td colspan="${Math.max(m.columns, 1)}">${text}</td></tr>`;
    }
    const cells = r.cells.map(
      (c) =>
        `<td${c.title ? ` title="${esc(c.title)}"` : ""}>${cellHtml(r.key, c.text, c.rtl, c.isNull === true)}</td>`,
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
export function hoverHtml(a: WordAnalysis, ws: readonly WsInfo[], openPanel: string): string {
  const view = statusView(a);
  const models = interlinearModels(a, ws);
  // Each table has its own Word row, so the heading repeats the word only when there is no table.
  const out = [models.length > 0 ? esc(view.label) : `<b>${esc(a.word)}</b> · ${esc(view.label)}`];
  out.push(...models.slice(0, MAX_ANALYSES).map(tableHtml));
  const more = models.length - MAX_ANALYSES;
  const link = `<a href="${esc(openPanel)}">Open in panel</a>`;
  out.push(`<div>${more > 0 ? `+${more} more — ${link}` : link}</div>`);
  return `<div><div>${out[0]}</div>${out.slice(1).join("")}</div>`;
}
