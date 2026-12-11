import { languageName } from "./spell-checker.ts";
import type { SpellOutcome } from "./spell-controller.ts";

/** Why a document is not spell checked, or how: what the per-document status item (#225) says. */
export type SpellStatusReason =
  | { kind: "checking" }
  | { kind: "on" }
  | { kind: "partial"; maxWords: number }
  | { kind: "too-big"; maxWords: number }
  | { kind: "turned-off" }
  | { kind: "no-project" }
  /** Outside `vern.analysis.documentSelector`: the kind of document, as VS Code names it (`markdown`). */
  | { kind: "not-read"; languageId: string }
  | { kind: "no-language" }
  | { kind: "no-grammar"; languages: readonly string[] }
  | { kind: "engine" }
  | { kind: "no-check" };

/** What a click does: open a setting, or just explain (the tooltip text is shown). */
export type SpellStatusAction =
  | { kind: "setting"; id: string }
  | { kind: "command"; id: string }
  | { kind: "explain" };

export interface SpellStatusView {
  text: string;
  tooltip: string;
  action: SpellStatusAction;
}

const list = (languages: readonly string[]): string => languages.map(languageName).join(", ");

/** The reason for a document that is eligible, from the controller's latest outcome and what the last read found no grammar for. */
export function reasonOf(
  outcome: SpellOutcome | undefined,
  maxWords: number,
  unrouted: { languages: readonly string[] } | undefined,
  readFailed = false,
): SpellStatusReason {
  switch (outcome) {
    case undefined:
      return { kind: "checking" };
    case "on":
      return { kind: "on" };
    case "partial":
      return { kind: "partial", maxWords };
    case "too-big":
      return { kind: "too-big", maxWords };
    case "engine-unavailable":
      return { kind: "engine" };
    case "no-check":
      return { kind: "no-check" };
    case "no-words":
      // The read failed (its engine would not start); else words in no language a grammar covers, or in none at all;
      // else the document simply has no words.
      if (readFailed) return { kind: "engine" };
      if (!unrouted) return { kind: "on" };
      return unrouted.languages.length === 0
        ? { kind: "no-language" }
        : { kind: "no-grammar", languages: unrouted.languages };
  }
}

/** Plain words for a Writer (docs/personas.md): no serve, no routing, no grammar ids. */
export function spellStatusView(r: SpellStatusReason): SpellStatusView {
  switch (r.kind) {
    case "checking":
      return {
        text: "$(sync~spin) Spell: checking",
        tooltip: "Vern is checking this document's spelling.",
        action: { kind: "setting", id: "vern.spell" },
      };
    case "on":
      return {
        text: "$(check) Spell: on",
        tooltip: "Vern checks every word of this document. Click for the spelling settings.",
        action: { kind: "setting", id: "vern.spell" },
      };
    case "partial":
      return {
        text: "$(eye) Spell: partial (visible lines)",
        tooltip: `This document has more than ${r.maxWords} different words, so Vern checks only the lines you can see and the lines you edit. Click to change the limit (vern.spell.maxWords).`,
        action: { kind: "setting", id: "vern.spell.maxWords" },
      };
    case "too-big":
      return {
        text: "$(circle-slash) Spell: off: too many words",
        tooltip: `This document has more than ${r.maxWords} different words, so Vern did not check it. Click to change the limit (vern.spell.maxWords).`,
        action: { kind: "setting", id: "vern.spell.maxWords" },
      };
    case "turned-off":
      return {
        text: "$(circle-slash) Spell: off: turned off in settings",
        tooltip: "Spell checking is turned off. Click to turn it on (vern.spell.enabled).",
        action: { kind: "setting", id: "vern.spell.enabled" },
      };
    case "no-project":
      return {
        text: "$(circle-slash) Spell: off: no project open",
        tooltip:
          "Vern checks spelling with a FieldWorks project's grammar, and none is open. Click to pick a project.",
        action: { kind: "command", id: "vern.pickProject" },
      };
    case "not-read":
      return {
        text: "$(circle-slash) Spell: off: not a vernacular document",
        tooltip: `Vern does not check ${r.languageId} documents. To check them, add the document type to vern.analysis.documentSelector. Click to open that setting.`,
        action: { kind: "setting", id: "vern.analysis.documentSelector" },
      };
    case "no-language":
      return {
        text: "$(circle-slash) Spell: off: no language set",
        tooltip:
          "This document does not say which language it is in, and the project has no default to use. Give the document a language (front matter or a language map), then Vern will check it.",
        action: { kind: "explain" },
      };
    case "no-grammar":
      return {
        text: `$(circle-slash) Spell: off: no grammar for ${list(r.languages)}`,
        tooltip: `The open projects have no grammar for ${list(r.languages)}. Add a project that has one (click to open vern.grammarProjects), or the words stay unchecked.`,
        action: { kind: "setting", id: "vern.grammarProjects" },
      };
    case "engine":
      return {
        text: "$(circle-slash) Spell: off: the engine is not ready",
        tooltip:
          "The spell checker could not start for this project. Click to see the Vern output for the reason.",
        action: { kind: "command", id: "vern.showOutput" },
      };
    case "no-check":
      return {
        text: "$(circle-slash) Spell: off: this PanGloss cannot check spelling",
        tooltip: "The PanGloss in use is too old to check spelling. Click to see the Vern output.",
        action: { kind: "command", id: "vern.showOutput" },
      };
  }
}

/** What the host knows about the document in the active editor. */
export interface SpellStatusFacts {
  /** `file` and `untitled` documents are the ones Vern can check; any other scheme (output, git, ...) gets no item. */
  scheme: string;
  languageId: string;
  /** `vern.spell.enabled`. */
  enabled: boolean;
  /** A project is open. */
  hasProject: boolean;
  /** The document matches `vern.analysis.documentSelector`. */
  vernDocument: boolean;
  maxWords: number;
  /** `SpellController.outcomeOf` for the document. */
  outcome: SpellOutcome | undefined;
  /** `AnalysisFeature.unroutedOf` for the document. */
  unrouted: { languages: readonly string[] } | undefined;
  /** `AnalysisFeature.readFailed` for the document. */
  readFailed: boolean;
}

/** The reason to show for a document, or undefined for one that gets no item. First cause wins. */
export function statusReasonOf(f: SpellStatusFacts): SpellStatusReason | undefined {
  if (f.scheme !== "file" && f.scheme !== "untitled") return undefined;
  if (!f.enabled) return { kind: "turned-off" };
  if (!f.hasProject) return { kind: "no-project" };
  if (!f.vernDocument) return { kind: "not-read", languageId: f.languageId };
  return reasonOf(f.outcome, f.maxWords, f.unrouted, f.readFailed);
}
