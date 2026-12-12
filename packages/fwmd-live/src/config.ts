import { StateEffect, StateField } from "@codemirror/state";
import type { WritingSystem } from "@vern/fwmd";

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
  /** The `.v` writing system. */
  vernacular: string;
  analysis: string;
  writingSystems: Record<string, WritingSystem>;
  marks: VernacularMarks;
}

export const DEFAULT_CONFIG: LiveConfig = {
  vernacular: "qaa",
  analysis: "en",
  writingSystems: {},
  marks: { color: "fern", bold: false, italic: false, underline: "none", font: "off" },
};

export const setLiveConfig = StateEffect.define<LiveConfig>();

export const liveConfig = StateField.define<LiveConfig>({
  create: () => DEFAULT_CONFIG,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setLiveConfig)) return e.value;
    return value;
  },
});
