// What makes a file a Guide file. Every part of vern that asks (the language contribution, the preview button, the
// extractor, the language host, the searchable formats, the Guide's own queries) takes the answer from here.

/** Motif's spec: a Guide, whether a working copy or an export, is a `.fw.md` file; FWMD recommends the same extension. */
export const GUIDE_EXTENSION = ".fw.md";

/** Whether a path (either separator, any case) names a Guide file by its extension. */
export const isGuideFile = (path: string): boolean => path.toLowerCase().endsWith(GUIDE_EXTENSION);

/**
 * Whether a text opens with front matter that holds `fwmd: 1` (FWMD spec: `fwmd: 1` is the format marker). Only the
 * front matter's own lines are read, so a long file costs nothing, and a version other than 1 is not the marker.
 */
export function hasFwmdMarker(text: string): boolean {
  const head = text.startsWith("﻿") ? text.slice(1) : text;
  if (!/^---[ \t]*\r?\n/.test(head)) return false;
  const lines = head.split(/\r?\n/, 200);
  let marked = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^(---|\.\.\.)[ \t]*$/.test(line)) return marked;
    if (/^fwmd[ \t]*:[ \t]*["']?1["']?[ \t]*(#.*)?$/i.test(line)) marked = true;
  }
  return false; // no closing line: not front matter
}

/**
 * Whether a file is FWMD: a `.fw.md` file, or any `.md` / `.markdown` file whose front matter says `fwmd: 1`. Pass the
 * text when it is at hand; without it only the extension is known.
 */
export function isFwmdFile(path: string, text?: string): boolean {
  if (isGuideFile(path)) return true;
  if (text === undefined) return false;
  const lower = path.toLowerCase();
  return (lower.endsWith(".md") || lower.endsWith(".markdown")) && hasFwmdMarker(text);
}
