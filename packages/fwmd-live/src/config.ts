import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { parseFrontMatter, type WritingSystem } from "@vern/fwmd";

/** How vernacular text is marked (`vern.vernacular.*`, merged by the host); the same fields the editor painter uses. */
export interface VernacularMarks {
  /** `fern`, `theme`, `none` or `#rrggbb`. */
  color: string;
  bold: boolean;
  italic: boolean;
  underline: "none" | "solid" | "dotted";
  /** `off`, `""` the writing system's own font, else a family for all vernacular text. */
  font: string;
}

/** What the host knows and the file may not say: the project's writing systems and the marks setting. */
export interface LiveConfig {
  /** The BCP 47 tag `.v` stands for. */
  vernacular: string;
  /** The BCP 47 tag `.a` stands for. */
  analysis: string;
  /** Keyed by tag; look one up with `findWritingSystem` (tags match case-insensitively). */
  writingSystems: Record<string, WritingSystem>;
  marks: VernacularMarks;
  /** The document cannot be changed (a read-only file system or file, or the host refused an edit): the page does not take typing. */
  readOnly: boolean;
}

export const DEFAULT_CONFIG: LiveConfig = {
  vernacular: "qaa",
  analysis: "en",
  writingSystems: {},
  marks: { color: "fern", bold: false, italic: false, underline: "none", font: "off" },
  readOnly: false,
};

export const setLiveConfig = StateEffect.define<LiveConfig>();

export const liveConfig = StateField.define<LiveConfig>({
  create: () => DEFAULT_CONFIG,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLiveConfig)) return e.value;
    return value;
  },
});

/** The front matter is at the very top and short; reading more than this to find its end is not worth it. */
const FRONT_MATTER_LIMIT = 16_384;

/**
 * The project's entry for a tag with the Guide's laid over it property by property (the standard's rule: the front
 * matter wins per property, and what it leaves out comes from the project). Tags match without regard to case.
 */
export function mergeWritingSystems(
  project: Record<string, WritingSystem>,
  own: Record<string, WritingSystem> | undefined,
): Record<string, WritingSystem> {
  if (!own) return project;
  const out = { ...project };
  for (const [tag, entry] of Object.entries(own)) {
    const key = Object.keys(out).find((k) => k.toLowerCase() === tag.toLowerCase());
    const kept = key === undefined ? {} : out[key];
    if (key !== undefined && key !== tag) delete out[key];
    out[tag] = { ...kept, ...definedOnly(entry) };
  }
  return out;
}

const definedOnly = (ws: WritingSystem): WritingSystem =>
  Object.fromEntries(
    Object.entries(ws).filter(([, v]) => v !== undefined && v !== ""),
  ) as WritingSystem;

const merged = new WeakMap<LiveConfig, { head: string; config: LiveConfig }>();

/**
 * The host's settings with the document's own front matter laid over them: a file that names its writing systems
 * (font, language, direction) and its `vernacular` / `analysis` is drawn with those, as the Guide preview draws it;
 * a file that does not falls back to the open project's, then to the editor font.
 */
export function effectiveConfig(state: EditorState): LiveConfig {
  const base = state.field(liveConfig);
  const head = state.doc.sliceString(0, Math.min(state.doc.length, FRONT_MATTER_LIMIT));
  if (!head.startsWith("---")) return base;
  const hit = merged.get(base);
  if (hit && hit.head === head) return hit.config;
  const fm = parseFrontMatter(head.replace(/\r\n?/g, "\n")).frontMatter;
  let config = base;
  if (fm) {
    config = {
      ...base,
      vernacular: fm.vernacular ?? base.vernacular,
      analysis: fm.analysis ?? base.analysis,
      writingSystems: mergeWritingSystems(base.writingSystems, fm.writingSystems),
    };
  }
  merged.set(base, { head, config });
  return config;
}
