import { isObj } from "../internal/util.ts";

/**
 * How vernacular text is marked (`vernacular` in `pangloss.config.json`, and the `vern.vernacular.*` settings that
 * carry the same five fields). Host-only: it is never sent to PanGloss. Every field is optional because each layer
 * (project file, workspace, user) may set only some of them.
 */
export interface VernacularAppearance {
  /** `fern`, `theme`, `none` or a `#rrggbb` colour. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  /** Dotted or solid only: wavy is the spell checker's squiggle. */
  underline?: Underline;
  /** `off` no font (the default), `""` the writing system's own font, else a font family name for all vernacular text. */
  font?: string;
}

export const UNDERLINES = ["none", "solid", "dotted"] as const;
export type Underline = (typeof UNDERLINES)[number];
export const COLOR_NAMES = ["fern", "theme", "none"] as const;

const HEX = /^#[0-9a-fA-F]{6}$/;
// A font family goes into CSS text, so only name characters pass; no quotes, semicolons or braces.
const FONT = /^[\p{L}\p{N} ._+()-]{1,100}$/u;

export const isColor = (v: unknown): v is string =>
  typeof v === "string" && ((COLOR_NAMES as readonly string[]).includes(v) || HEX.test(v));
export const isFontName = (v: unknown): v is string =>
  typeof v === "string" && (v === "" || FONT.test(v.trim()));

/** Validates one layer; a bad field is dropped and `warn` says which (one typo must not lose the rest). */
export function parseAppearance(
  raw: unknown,
  warn: (message: string) => void,
): VernacularAppearance {
  const out: VernacularAppearance = {};
  if (!isObj(raw)) {
    warn("vernacular must be an object; ignored");
    return out;
  }
  for (const [k, v] of Object.entries(raw)) {
    if (k === "color" && isColor(v)) out.color = v.startsWith("#") ? v.toLowerCase() : v;
    else if ((k === "bold" || k === "italic") && typeof v === "boolean") out[k] = v;
    else if (k === "underline" && (UNDERLINES as readonly unknown[]).includes(v))
      out.underline = v as Underline;
    else if (k === "font" && isFontName(v)) out.font = v.trim();
    else warn(`vernacular.${k} is unknown or invalid; ignored`);
  }
  return out;
}
