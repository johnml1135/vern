// Reading a `.fw.md` file (FieldWorks Linguistic Markdown) as one more format: what makes a file one, and the few
// front-matter keys spell check, hover and search need. Nothing here writes, checks or renders one.

/** The extensions of an FWMD file: `.fw.md`, and `.fwmd` (the public tam sample's guide-tam.fwmd) as the same format. */
export const FWMD_EXTENSIONS: readonly string[] = [".fw.md", ".fwmd"];

/** The newest `fwmd:` version this reader understands; a newer file is read as plain Markdown. */
const CURRENT_VERSION = 1;

/**
 * Whether a text opens with front matter that holds `fwmd: 1`. Only the front matter's own lines are read, so a long
 * file costs nothing, and a version other than 1 is not the marker.
 */
function hasFwmdMarker(text: string): boolean {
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

/** Whether a path (either separator, any case) names an FWMD file by its extension. */
export const hasFwmdExtension = (path: string): boolean => {
  const lower = path.toLowerCase();
  return FWMD_EXTENSIONS.some((e) => lower.endsWith(e));
};

/**
 * Whether a file is FWMD: a `.fw.md` or `.fwmd` file, or any `.md` / `.markdown` file whose front matter says `fwmd: 1`. Pass the
 * text when it is at hand; without it only the extension is known.
 */
export function isFwmdFile(path: string, text?: string): boolean {
  if (hasFwmdExtension(path)) return true;
  if (text === undefined) return false;
  const lower = path.toLowerCase();
  return (lower.endsWith(".md") || lower.endsWith(".markdown")) && hasFwmdMarker(text);
}

/** What an FWMD file's front matter declares: the languages of its two kinds of text and its writing systems' fonts. */
export interface FwmdFrontMatter {
  vernacular?: string;
  analysis?: string;
  /** Font by writing-system tag; a tag with no (or an empty) font is absent. */
  fonts: Record<string, string>;
}

const unquote = (raw: string): string | null => {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) return null;
    return v.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) return null;
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.startsWith("[") || v.startsWith("{")) return null;
  return v;
};

/**
 * The `vernacular`, `analysis` and `writing-systems` font keys of an FWMD front matter (`text` starts at its opening
 * `---`, LF line ends). Null when there is none, it has no `fwmd:` key, or its version is newer than this reader.
 */
export function fwmdFrontMatter(text: string): FwmdFrontMatter | null {
  if (!/^---[ \t]*(\n|$)/.test(text)) return null;
  const lines = text.split("\n");
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i] ?? "")) {
      close = i;
      break;
    }
  }
  if (close < 0) return null;
  const out: FwmdFrontMatter = { fonts: Object.create(null) };
  let version: number | null = null;
  let hasFwmd = false;
  let inSystems = false;
  let ws: string | null = null;
  for (let n = 1; n < close; n++) {
    const line = lines[n] ?? "";
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const top = /^(?:"(record)"|'(record)'|([A-Za-z_][\w-]*)):(.*)$/.exec(line);
    if (top) {
      const key = (top[1] ?? top[2] ?? top[3] ?? "").toLowerCase();
      const raw = top[4] ?? "";
      inSystems = key === "writing-systems";
      ws = null;
      if (key === "fwmd") {
        hasFwmd = true;
        if (/^\d+$/.test(raw.trim())) version = Number.parseInt(raw.trim(), 10);
      } else if (key === "analysis" || key === "vernacular") {
        const v = unquote(raw);
        if (v) out[key] = v;
      }
      continue;
    }
    if (!inSystems) continue;
    const head = /^ {1,4}([^\s:][^:]*):\s*$/.exec(line);
    if (head && !/^ {5,}/.test(line)) {
      ws = (head[1] ?? "").replace(/^["']|["']$/g, "");
      continue;
    }
    const font = /^\s+font:(.*)$/i.exec(line);
    if (font && ws) {
      const v = unquote(font[1] ?? "");
      if (v) out.fonts[ws] = v;
    }
  }
  if (!hasFwmd || (version !== null && version > CURRENT_VERSION)) return null;
  return out;
}
