import type { EngineState, LanguageBreakdown } from "@vern/engine";
import { knownPercent as knownPercentOf, percent, plural } from "./format.ts";
import type { GrammarChange } from "./grammar-change.ts";
import { md } from "./hover-text.ts";
import { type RefusalLocation, refusalLocation } from "./refusal-location.ts";

export interface StatusView {
  text: string;
  tooltip: string;
  /** The tooltip with a link for each refused file; `tooltip` says the same without. */
  markdown?: string;
}

/** The command behind those links, and the only one the tooltip may run. */
export const OPEN_REFUSED_COMMAND = "vern.openRefusedFile";

/** A project whose roots PanGloss refused, and the roots file when vern knows it. */
export interface RootsRefusal {
  project: string;
  message: string;
  file?: string | undefined;
  line?: number | undefined;
  column?: number | undefined;
}

/** A file refused now, with what to call it by in a list. */
export interface RefusedFile {
  file: string;
  detail: string;
}

/** What to call a project given by a path. Two with one file name need more than it (`toldApart`, #636). */
export type ProjectNameOf = (path: string) => string;

/**
 * What "Open Refused File" opens: the link's `path` when it is a refused file, otherwise the only refused file, or the
 * one `pick` answers with when there are several.
 */
export async function chooseRefused(
  path: unknown,
  notices: readonly RootsRefusal[],
  refusedLists: readonly { path: string; reason: string; grammar?: string | undefined }[],
  pick: (files: readonly RefusedFile[]) => PromiseLike<string | undefined>,
  nameOf: ProjectNameOf = baseName,
): Promise<string | undefined> {
  if (path !== undefined) return refusedFile(path, notices, refusedLists);
  // A list file is listed once, however many reasons it was refused for.
  const lists = new Map<string, string[]>();
  for (const l of refusedLists)
    lists.set(l.path, [
      ...(lists.get(l.path) ?? []),
      l.grammar ? `${l.grammar}: ${l.reason}` : l.reason,
    ]);
  const files = [
    ...notices.flatMap((n) =>
      n.file ? [{ file: n.file, detail: `${nameOf(n.project)}: ${n.message}` }] : [],
    ),
    ...[...lists].map(([file, details]) => ({ file, detail: details.join("; ") })),
  ];
  return files.length > 1 ? pick(files) : files[0]?.file;
}

/** `path` when it is one of the files refused now: a link's argument is not to be trusted with any other. */
export function refusedFile(
  path: unknown,
  notices: readonly RootsRefusal[],
  refusedLists: readonly { path: string }[],
): string | undefined {
  return [...notices.map((n) => n.file), ...refusedLists.map((l) => l.path)].find(
    (file) => file !== undefined && file === path,
  );
}

/** Looks up the latest structured refusal location for `file` among active roots notices and refused word lists. */
export function refusedLocationOf(
  file: string,
  notices: readonly RootsRefusal[],
  refusedLists: readonly {
    path: string;
    line?: number | undefined;
    column?: number | undefined;
  }[],
): RefusalLocation | undefined {
  for (const n of notices) {
    if (n.file === file) {
      const loc = refusalLocation(n);
      if (loc) return loc;
    }
  }
  for (const l of refusedLists) {
    if (l.path === file) {
      const loc = refusalLocation(l);
      if (loc) return loc;
    }
  }
  return undefined;
}

/** \`md\`, and no bare address in PanGloss's reason turns into a link. */
const plain = (text: string) =>
  md(text)
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/www(?=\.)/gi, "$&\\");

const openLink = (file: string) =>
  `[Open File](command:${OPEN_REFUSED_COMMAND}?${encodeURIComponent(JSON.stringify([file])).replace(
    /[()]/g,
    (c) => (c === "(" ? "%28" : "%29"),
  )})`;

/** One loaded project and the state of its serve. */
export interface LoadedState {
  project: string;
  state: EngineState;
}

const fileName = (path: string) => path.replace(/\\/g, "/").split("/").pop() ?? path;
const baseName = (path: string) => fileName(path).replace(/\.fwdata$/, "");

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
  notices: readonly RootsRefusal[] = [],
  refusedLists: readonly { path: string; reason: string; grammar?: string | undefined }[] = [],
  nameOf: ProjectNameOf = baseName,
): StatusView {
  const base = statusBase(loaded, project, nameOf);
  if (notices.length === 0 && refusedLists.length === 0) return base;
  const refusals = [
    ...notices.map((n) => ({
      line: `${nameOf(n.project)}: PanGloss refused the roots: ${n.message}`,
      file: n.file,
    })),
    ...refusedLists.map((l) => ({
      line: `PanGloss did not take .pangloss/${fileName(l.path)}${l.grammar ? ` for ${l.grammar}` : ""}: ${l.reason}`,
      file: l.path,
    })),
  ];
  return {
    text: `${base.text} $(warning)`,
    tooltip: [...refusals.map((r) => r.line), base.tooltip].join("\n"),
    markdown: [
      ...refusals.map((r) => (r.file ? `${plain(r.line)} ${openLink(r.file)}` : plain(r.line))),
      ...base.tooltip.split("\n").map(plain),
    ].join("\n\n"),
  };
}

function statusBase(
  loaded: readonly LoadedState[],
  project: string | undefined,
  nameOf: ProjectNameOf,
): StatusView {
  if (loaded.length === 0) {
    return project
      ? {
          text: `$(book) Vern: ${nameOf(project)}`,
          tooltip: "Engine starts on first use. Click to pick another project.",
        }
      : { text: "$(book) Vern: no project", tooltip: "Click to pick a FieldWorks project." };
  }
  const parts = loaded.map((l) => ({ l, ...part(l) }));
  const text = parts
    .map((p, i) => `${p.icon} ${i === 0 ? "Vern: " : ""}${nameOf(p.l.project)} ${p.label}`)
    .join(", ");
  const tooltip = [
    ...parts.map((p) => `${nameOf(p.l.project)}: ${p.detail}`),
    "Click to pick another project.",
  ].join("\n");
  return { text, tooltip };
}

const SHOWN_LANGUAGES = 3;

/** The words of a checked document: how many were known, how many were not. */
export interface CheckedWords {
  readonly known: number;
  readonly unknown: number;
}

/**
 * The language item of the status bar for the active document: "swh 92% \u00b7 en 8%", the full breakdown in
 * the tooltip. Undefined (hidden) when there is no text. A Writer reads it as a result, so it says what it is
 * made of (#230): before a check "not checked yet", after one the share of all words the grammar knew, and a
 * language's share only among those (never "ta 100%" for a draft most of whose words are not known).
 */
export function languageStatus(
  b: LanguageBreakdown,
  view: {
    basis: "declared" | "accepted" | "assumed";
    assumed?: string;
    words?: CheckedWords;
    /** `vern.spell.enabled` is off: nothing will ever check this document. */
    spellOff?: boolean;
  } = { basis: "declared" },
): StatusView | undefined {
  const w = view.words;
  const missing = w !== undefined && w.unknown > 0;
  const total = w ? w.known + w.unknown : 0;
  const knownLine = w
    ? `${plural(total, "word")} checked: ${w.known} known, ${w.unknown} not known (${knownPercentOf(w.known, w.unknown)}% known). Counts word occurrences, leaving out words in another script and words marked fine.`
    : undefined;
  if (view.basis === "assumed") {
    if (!view.assumed) return undefined;
    return {
      text: `$(globe) (assumed) ${view.assumed}${missing ? ` \u00b7 ${knownPercentOf(w.known, w.unknown)}% of words known` : ""}`,
      tooltip: [
        `No word was known, so ${view.assumed}, the language the document declares, is assumed.`,
        ...(knownLine ? [knownLine] : []),
        "Click for the breakdown.",
      ].join("\n"),
    };
  }
  if (!b.primary) return undefined;
  const checked = view.basis === "accepted";
  const shownShares = b.shares.slice(0, SHOWN_LANGUAGES);
  const more = b.shares.length - SHOWN_LANGUAGES;
  // One language among the known words says nothing a Writer can misread, so with words missing it stands alone.
  const alone = missing && shownShares.length === 1 && more <= 0;
  // Before a check the shares are only what the text declares, so no percentage is shown (#230).
  const shown = shownShares.map((s) =>
    alone || !checked ? s.language : `${s.language} ${percent(s)}`,
  );
  if (more > 0) shown.push(`+${more}`);
  if (missing) shown.push(`${knownPercentOf(w.known, w.unknown)}% of words known`);
  else if (!checked) shown.push(view.spellOff ? "spell check is off" : "not checked yet");
  return {
    text: `$(globe) ${shown.join(" \u00b7 ")}`,
    tooltip: [
      ...(checked
        ? [...(knownLine ? [knownLine] : []), "Of the words that were known, the languages:"]
        : [
            view.spellOff
              ? "Spell check is off (vern.spell.enabled), so no word was checked: this is the language the text declares, not a result."
              : "Not checked yet: this is the language the text declares, not a result.",
            "Languages in this document:",
          ]),
      ...b.shares.map(
        (s) =>
          `${s.language} ${percent(s)} (${plural(s.chars, "character")}, ${plural(s.spans, checked ? "word" : "span")})`,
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
  nameOf: ProjectNameOf = baseName,
): StatusView | undefined {
  const pending = projects.filter((p) => p.change.kind !== "current");
  if (pending.length === 0) return undefined;
  const changed = pending.filter((p) => p.change.kind === "changed").map((p) => nameOf(p.project));
  const writing = pending.filter((p) => p.change.kind === "writing").map((p) => nameOf(p.project));
  const what = [
    "Reloading builds the grammar again from the project as FieldWorks saved it, checks every open document,",
    "the Words list, Search, the analysis panel, the Root finder again, and keeps no answer from before.",
    "Vern never reloads by itself.",
  ];
  const lines = pending.map((p) => {
    const name = nameOf(p.project);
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
