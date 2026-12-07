import type { Analysis, Morph, WordAnalysis } from "@vern/engine";
import type { Entry, MultiStr, WsInfo } from "@vern/fieldworks/types";
import { statusView } from "@vern/ui/host";

/** How many analyses a hover lists; the panel has the rest. */
const MAX_ANALYSES = 3;

/** Escapes markdown punctuation in text that came from a project. */
export function md(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!|<>~-]/g, "\\$&").replace(/\r?\n/g, " ");
}

function first(ms: MultiStr | undefined, list: readonly WsInfo[], kind: "vern" | "analysis") {
  if (!ms) return undefined;
  const ofKind = list.filter((w) => w.kind === kind && ms[w.id]);
  const pick = ofKind.find((w) => w.isDefault) ?? ofKind[0];
  return pick ? ms[pick.id] : Object.values(ms).find((t) => t !== "");
}

function morphLine(m: Morph, entry: Entry | undefined, ws: readonly WsInfo[]): string {
  const head = (entry && first(entry.headword, ws, "vern")) || m.headword || m.form;
  const sense =
    entry?.senses.find((s) => s.id === m.senseId) ??
    entry?.senses.find((s) => s.msaId === m.msaId) ??
    entry?.senses[0];
  const gloss = (sense && first(sense.gloss, ws, "analysis")) || m.gloss;
  const pos = sense && first(sense.posAbbr, ws, "analysis");
  const rest = [gloss && md(gloss), pos && `(${md(pos)})`].filter(Boolean).join(" ");
  return `   - **${md(head)}**${rest ? ` — ${rest}` : ""}${m.guessed ? " (guessed)" : ""}`;
}

function analysisLines(
  a: Analysis,
  lookup: (id: string) => Entry | undefined,
  ws: readonly WsInfo[],
): string[] {
  const row = a.morphs
    .map((m) => `\`${m.form.replace(/`/g, "")}\` *${md(m.gloss || "∅")}*`)
    .join(" + ");
  return [
    `${a.index + 1}. ${row}`,
    ...a.morphs.map((m) => morphLine(m, m.entryId ? lookup(m.entryId) : undefined, ws)),
  ];
}

/**
 * The compact hover for a vernacular word: status, then per analysis its morphs with glosses and
 * the headword and first sense of each. `openPanel` is a command URI for the "Open in panel" link.
 */
export function hoverMarkdown(
  a: WordAnalysis,
  lookup: (id: string) => Entry | undefined,
  ws: readonly WsInfo[],
  openPanel: string,
): string {
  const view = statusView(a);
  const out = [`**${md(a.word)}** · ${view.label}`];
  const shown = a.analyses.slice(0, MAX_ANALYSES);
  if (shown.length > 0) out.push("", ...shown.flatMap((x) => analysisLines(x, lookup, ws)));
  const more = a.analyses.length - shown.length;
  if (more > 0) out.push("", `*${more} more in the panel*`);
  out.push("", `[Open in panel](${openPanel})`);
  return out.join("\n");
}
