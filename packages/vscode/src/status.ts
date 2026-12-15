import type { EngineState, LanguageBreakdown } from "@vern/engine";
import { percent, plural } from "./format.ts";
import type { GrammarChange } from "./grammar-change.ts";

export interface StatusView {
  text: string;
  tooltip: string;
}

/** One loaded project and the state of its serve. */
export interface LoadedState {
  project: string;
  state: EngineState;
}

const baseName = (path: string) =>
  path
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/\.fwdata$/, "") ?? path;

function part(l: LoadedState): { icon: string; label: string; detail: string } {
  switch (l.state.kind) {
    case "loading":
      return { icon: "$(sync~spin)", label: "loading", detail: "loading" };
    case "ready":
      return {
        icon: "$(check)",
        label: `ready (${l.state.loadMs} ms)`,
        detail: `loaded in ${l.state.loadMs} ms`,
      };
    case "error":
      return {
        icon: "$(error)",
        label: "error",
        detail: `${l.state.error.code}: ${l.state.error.message}`,
      };
    case "idle":
      return { icon: "$(book)", label: "idle", detail: "stopped" };
  }
}

/**
 * What the status bar shows: every loaded project with its own state, or the picked project while
 * nothing is loaded. `project` is the picked project, if any.
 */
export function statusView(
  loaded: readonly LoadedState[],
  project: string | undefined,
  notices: readonly { project: string; message: string }[] = [],
): StatusView {
  const base = statusBase(loaded, project);
  if (notices.length === 0) return base;
  return {
    text: `${base.text} $(warning)`,
    tooltip: [
      ...notices.map((n) => `${baseName(n.project)}: PanGloss refused the roots: ${n.message}`),
      base.tooltip,
    ].join("\n"),
  };
}

function statusBase(loaded: readonly LoadedState[], project: string | undefined): StatusView {
  if (loaded.length === 0) {
    return project
      ? {
          text: `$(book) Vern: ${baseName(project)}`,
          tooltip: "Engine starts on first use. Click to pick another project.",
        }
      : { text: "$(book) Vern: no project", tooltip: "Click to pick a FieldWorks project." };
  }
  const parts = loaded.map((l) => ({ l, ...part(l) }));
  const text = parts
    .map((p, i) => `${p.icon} ${i === 0 ? "Vern: " : ""}${baseName(p.l.project)} ${p.label}`)
    .join(", ");
  const tooltip = [
    ...parts.map((p) => `${baseName(p.l.project)}: ${p.detail}`),
    "Click to pick another project.",
  ].join("\n");
  return { text, tooltip };
}

const SHOWN_LANGUAGES = 3;

/**
 * The language item of the status bar for the active document: "swh 92% \u00b7 en 8%", the full breakdown in
 * the tooltip. Undefined (hidden) when there is no text.
 */
export function languageStatus(
  b: LanguageBreakdown,
  view: { basis: "declared" | "accepted" | "assumed"; assumed?: string } = { basis: "declared" },
): StatusView | undefined {
  if (view.basis === "assumed") {
    if (!view.assumed) return undefined;
    return {
      text: `$(globe) (assumed) ${view.assumed}`,
      tooltip: [
        `No word was accepted, so ${view.assumed}, the document's declared primary language, is assumed.`,
        "Click for the breakdown.",
      ].join("\n"),
    };
  }
  if (!b.primary) return undefined;
  const shown = b.shares.slice(0, SHOWN_LANGUAGES).map((s) => `${s.language} ${percent(s)}`);
  const more = b.shares.length - SHOWN_LANGUAGES;
  if (more > 0) shown.push(`+${more}`);
  return {
    text: `$(globe) ${shown.join(" \u00b7 ")}`,
    tooltip: [
      view.basis === "accepted"
        ? "Languages in this document, by accepted word characters:"
        : "Languages in this document:",
      ...b.shares.map(
        (s) =>
          `${s.language} ${percent(s)} (${plural(s.chars, "character")}, ${plural(s.spans, view.basis === "accepted" ? "word" : "span")})`,
      ),
      "Click for the breakdown.",
    ].join("\n"),
  };
}

/**
 * The status bar item that says which grammar projects changed in FieldWorks (#327, #336), or undefined (hidden) when
 * none did. Each entry's `time` is when its change was seen, already written for the person's clock. Plain words
 * (#228, #313); one click reloads every project named.
 */
export function grammarChangeStatus(
  projects: readonly { project: string; change: GrammarChange; time: string }[],
): StatusView | undefined {
  const pending = projects.filter((p) => p.change.kind !== "current");
  if (pending.length === 0) return undefined;
  const changed = pending
    .filter((p) => p.change.kind === "changed")
    .map((p) => baseName(p.project));
  const writing = pending
    .filter((p) => p.change.kind === "writing")
    .map((p) => baseName(p.project));
  const what = [
    "Reloading builds the grammar again from the project as FieldWorks saved it, checks every open document,",
    "the Words list, Search, the analysis panel, the Root finder and the Guide again, and keeps no answer from before.",
    "Vern never reloads by itself.",
  ];
  const lines = pending.map((p) => {
    const name = baseName(p.project);
    return p.change.kind === "writing"
      ? `You asked to reload at ${p.time}, but FieldWorks was still writing ${name}, so nothing was loaded for it. Click again when FieldWorks has finished saving.`
      : `${name} changed in FieldWorks (seen at ${p.time}). Vern is still using the older grammar.`;
  });
  const tooltip = [...lines, ...what].join("\n");
  if (changed.length === 0)
    return {
      text: `$(sync) ${writing.join(", ")}: FieldWorks is still saving, click to try again`,
      tooltip,
    };
  if (writing.length === 0)
    return {
      text: `$(warning) ${changed.join(", ")}: changed in FieldWorks, click to reload`,
      tooltip,
    };
  return {
    text: `$(warning) ${changed.join(", ")}: changed in FieldWorks; ${writing.join(", ")}: FieldWorks is still saving, click to reload`,
    tooltip,
  };
}
