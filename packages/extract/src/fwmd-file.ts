// Reading YAML front matter and `.fw.md` (FieldWorks Linguistic Markdown) file metadata: what makes a file FWMD,
// and the front-matter keys spell check, hover and search need. Nothing here writes, checks or renders one.
import { parse } from "yaml";

/** The extensions of an FWMD file: `.fw.md`, and `.fwmd` (the public tam sample's guide-tam.fwmd) as the same format. */
export const FWMD_EXTENSIONS: readonly string[] = [".fw.md", ".fwmd"];

/** The newest `fwmd:` version this reader understands; a newer file is read as plain Markdown. */
const CURRENT_VERSION = 1;

/** Max bytes of front matter scanned before giving up on a missing closing fence. */
const MAX_FRONT_MATTER_CHARS = 64 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Extracts and parses a leading YAML front-matter block (`---` ... `---` or `...`).
 * Handles an optional BOM, CRLF or LF line endings, quoted scalars, flow/block lists, and comments.
 * Returns `null` when there is no closing fence, the YAML is invalid, or the document is not a mapping.
 */
export function parseFrontMatter(text: string): Record<string, unknown> | null {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const open = /^---[ \t]*\r?\n/.exec(text.slice(start, start + 64));
  if (!open) return null;
  const bodyStart = start + open[0].length;
  const limit = Math.min(text.length, bodyStart + MAX_FRONT_MATTER_CHARS);
  let pos = bodyStart;
  while (pos < limit) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0 || eol > limit) eol = limit;
    const rawLine =
      eol > pos && text.charCodeAt(eol - 1) === 13
        ? text.slice(pos, eol - 1)
        : text.slice(pos, eol);
    if (/^(?:---|\.\.\.)[ \t]*$/.test(rawLine)) {
      const yamlBlock = text.slice(bodyStart, pos);
      if (yamlBlock.trim() === "") return Object.create(null);
      try {
        const parsed: unknown = parse(yamlBlock);
        return isRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    if (eol === limit) break;
    pos = eol + 1;
  }
  return null;
}

const findKeyCI = (obj: Record<string, unknown>, target: string): [string, unknown] | undefined => {
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === target) return [k, v];
  }
  return undefined;
};

const parseVersion = (raw: unknown): number | null => {
  if (typeof raw === "number" && Number.isInteger(raw)) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return Number.parseInt(raw.trim(), 10);
  return null;
};

/**
 * Whether a text opens with front matter that holds `fwmd: 1`. Only the front matter's own lines are read, so a long
 * file costs nothing, and a version other than 1 is not the marker.
 */
function hasFwmdMarker(text: string): boolean {
  const fm = parseFrontMatter(text);
  if (!fm) return false;
  const entry = findKeyCI(fm, "fwmd");
  return entry !== undefined && parseVersion(entry[1]) === CURRENT_VERSION;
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

/**
 * The `vernacular`, `analysis` and `writing-systems` font keys of an FWMD front matter.
 * Null when there is none, it has no `fwmd:` key, or its version is newer than this reader.
 */
export function fwmdFrontMatter(text: string): FwmdFrontMatter | null {
  const fm = parseFrontMatter(text);
  if (!fm) return null;
  const fwmdEntry = findKeyCI(fm, "fwmd");
  if (!fwmdEntry) return null;
  const version = parseVersion(fwmdEntry[1]);
  if (version !== null && version > CURRENT_VERSION) return null;
  const out: FwmdFrontMatter = { fonts: Object.create(null) };
  for (const key of ["vernacular", "analysis"] as const) {
    const val = findKeyCI(fm, key)?.[1];
    if (typeof val === "string" && val.trim() !== "") out[key] = val.trim();
  }
  const systems = findKeyCI(fm, "writing-systems")?.[1];
  if (isRecord(systems)) {
    for (const [ws, props] of Object.entries(systems)) {
      if (!isRecord(props)) continue;
      const font = findKeyCI(props, "font")?.[1];
      if (typeof font === "string" && font.trim() !== "") out.fonts[ws] = font.trim();
    }
  }
  return out;
}
