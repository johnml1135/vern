import { languageName } from "./spell-checker.ts";
import type { SpellOutcome } from "./spell-controller.ts";

/** Why a document is not spell checked, or how: what the per-document status item (#225) says. */
export type SpellStatusReason =
  /** Batches are running; `done` of about `total` words are checked (absent: not counted yet). */
  | { kind: "checking"; done?: number; total?: number }
  /** Every word was checked, but `skipped`: text in those languages (empty: in none) had no grammar and was left out (absent: nothing was). */
  | {
      kind: "on";
      skipped?: readonly string[];
      /** Words skipped because they carry no language (absent: not counted). */
      unmarked?: number;
      window?: { found: number; marked: number };
      /** True when the file exceeds 20 MB / 300,000 lines and only visible lines are checked. */
      visibleOnly?: boolean;
    }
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

/** What the last read left unchecked: the languages with no grammar, and the words with no language. */
export interface Unrouted {
  languages: readonly string[];
  noLanguageWords?: number;
}

/** The plain-words list of what was skipped: unmarked words with their amount, then the languages without a grammar. */
const skippedParts = (languages: readonly string[], unmarked: number | undefined): string => {
  const parts: string[] = [];
  if (unmarked)
    parts.push(
      `${unmarked.toLocaleString("en")} ${unmarked === 1 ? "word" : "words"} with no language marked`,
    );
  if (languages.length > 0) parts.push(`no grammar for ${list(languages)}`);
  return parts.length > 0 ? parts.join(", ") : "no language";
};

const list = (languages: readonly string[]): string => languages.map(languageName).join(", ");

/** The reason for a document that is eligible, from the controller's latest outcome and what the last read found no grammar for. */
export function reasonOf(
  outcome: SpellOutcome | undefined,
  unrouted: Unrouted | undefined,
  readFailed = false,
  progress?: { done: number; total: number },
  window?: { found: number; marked: number },
  visibleOnly = false,
): SpellStatusReason {
  switch (outcome) {
    case "engine-unavailable":
      return { kind: "engine" };
    case "no-check":
      return { kind: "no-check" };
    default:
      break;
  }
  if (progress) return { kind: "checking", done: progress.done, total: progress.total };
  switch (outcome) {
    case undefined:
      return readFailed ? { kind: "engine" } : { kind: "checking" };
    case "on":
      return {
        kind: "on",
        ...(unrouted
          ? {
              skipped: unrouted.languages,
              ...(unrouted.noLanguageWords ? { unmarked: unrouted.noLanguageWords } : {}),
            }
          : {}),
        ...(window && window.found > window.marked ? { window } : {}),
        ...(visibleOnly ? { visibleOnly: true } : {}),
      };
    default:
      // No words: the read failed (its engine would not start); else words in no language a grammar covers, or in
      // none at all; else the document simply has no words.
      if (readFailed) return { kind: "engine" };
      if (!unrouted) return visibleOnly ? { kind: "on", visibleOnly: true } : { kind: "on" };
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
        text:
          r.done !== undefined && r.total !== undefined
            ? `$(sync~spin) Spell: checking ${r.done.toLocaleString("en")} of about ${r.total.toLocaleString("en")} words`
            : "$(sync~spin) Spell: checking",
        tooltip:
          "Vern checks the whole document: the lines you can see first, then the rest in the background. The total is an estimate until the end. Click for the spelling settings.",
        action: { kind: "setting", id: "vern.spell" },
      };
    case "on": {
      const what = r.skipped ? skippedParts(r.skipped, r.unmarked) : "";
      const skip = r.skipped ? ` (some text skipped: ${what})` : "";
      const skipNote = r.skipped ? ` Not checked: ${what}.` : "";
      if (r.visibleOnly) {
        const prefix = r.window
          ? `$(check) Spell: ${r.window.found.toLocaleString("en")} words not recognized (visible lines only`
          : "$(check) Spell: visible lines only";
        const text = r.window
          ? `${prefix}${r.skipped ? `; some text skipped: ${what}` : ""})`
          : `${prefix}${skip}`;
        return {
          text,
          tooltip: `This file is very large, so Vern checks only the lines you can see. Click to check the whole file anyway.${skipNote}`,
          action: { kind: "command", id: "vern.spell.checkWholeFile" },
        };
      }
      if (r.window) {
        const found = r.window.found.toLocaleString("en");
        return {
          text: `$(check) Spell: ${found} words not recognized${skip}`,
          tooltip: `Vern checked every word of this document and found ${found} not recognized. The editor and the Problems panel mark the ${r.window.marked.toLocaleString("en")} nearest to where you are looking and follow you as you scroll; click, or use Vern: Next Misspelling and Previous Misspelling, to step through all of them.${skipNote}`,
          action: { kind: "command", id: "vern.spell.nextMisspelling" },
        };
      }
      if (r.skipped) {
        return {
          text: `$(check) Spell: on${skip}`,
          tooltip: `Vern checked the rest of this document. Not checked: ${what}. Click for the spelling settings.`,
          action: { kind: "setting", id: "vern.spell" },
        };
      }
      return {
        text: "$(check) Spell: on",
        tooltip: "Vern has checked every word of this document. Click for the spelling settings.",
        action: { kind: "setting", id: "vern.spell" },
      };
    }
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
  /** `file` and `untitled` are the documents Vern can check; any other scheme (output, git, ...) gets no item. */
  scheme: string;
  languageId: string;
  /** `vern.spell.enabled`. */
  enabled: boolean;
  /** A project is open. */
  hasProject: boolean;
  /** One of Vern's own files (under `.pangloss/`), which is never checked whatever its type. */
  vernData?: boolean;
  /** The document matches `vern.analysis.documentSelector`. */
  vernDocument: boolean;
  /** `SpellController.outcomeOf` for the document. */
  outcome: SpellOutcome | undefined;
  /** `SpellController.progressOf` for the document. */
  progress: { done: number; total: number } | undefined;
  /** Findings of the latest run and how many of them VS Code holds as diagnostics (#283). */
  window?: { found: number; marked: number };
  /** `SpellFeature.unroutedOf` for the document. */
  unrouted: Unrouted | undefined;
  /** `SpellFeature.readFailed` for the document. */
  readFailed: boolean;
  /** True when the document is in large-file visible-only mode (> 20 MB or > 300,000 lines). */
  visibleOnly?: boolean;
}

/** The reason to show for a document, or undefined for one that gets no item. First cause wins. */
export function statusReasonOf(f: SpellStatusFacts): SpellStatusReason | undefined {
  if ((f.scheme !== "file" && f.scheme !== "untitled") || f.vernData) return undefined;
  if (!f.enabled) return { kind: "turned-off" };
  if (!f.hasProject) return { kind: "no-project" };
  if (!f.vernDocument) return { kind: "not-read", languageId: f.languageId };
  return reasonOf(f.outcome, f.unrouted, f.readFailed, f.progress, f.window, f.visibleOnly);
}
