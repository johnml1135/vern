import type { Underline, VernacularAppearance } from "@vern/engine";

/** The colour ids contributed in package.json "colors". */
export const FERN_COLOR_ID = "vern.vernacularForeground";
export const THEME_COLOR_ID = "vern.vernacularThemeForeground";

/** How vernacular text is marked once every layer is merged: nothing is optional. */
export interface VernacularMarks {
  /** `fern`, `theme`, `none` or `#rrggbb`. */
  color: string;
  bold: boolean;
  italic: boolean;
  underline: Underline;
  /** `off` none (default), `""` the writing system's own font, else a family for all vernacular text. */
  font: string;
}

/** Out of the box: fern green and nothing else (the font is off until it has been checked in a real window). */
export const DEFAULT_MARKS: VernacularMarks = {
  color: "fern",
  bold: false,
  italic: false,
  underline: "none",
  font: "off",
};

export const MARK_FIELDS = ["color", "bold", "italic", "underline", "font"] as const;
export type MarkField = (typeof MARK_FIELDS)[number];

/** Where a layer comes from, highest precedence first: the project file, VS Code workspace, VS Code user. */
export const LAYERS = ["project", "workspace", "user"] as const;
export type MarkLayer = (typeof LAYERS)[number];

/** Merges layers, highest first, field by field; a field no layer sets is the default. */
export function resolveMarks(layers: readonly VernacularAppearance[]): VernacularMarks {
  const out: VernacularMarks = { ...DEFAULT_MARKS };
  for (const field of MARK_FIELDS) {
    const hit = layers.find((l) => l[field] !== undefined);
    if (hit) (out as unknown as Record<string, unknown>)[field] = hit[field];
  }
  return out;
}

/** The layers above `target` that set any of `fields`: what would still win over a save to `target`. */
export function shadowedBy(
  target: MarkLayer,
  fields: readonly MarkField[],
  layers: Partial<Record<MarkLayer, VernacularAppearance>>,
): MarkLayer[] {
  return LAYERS.slice(0, LAYERS.indexOf(target)).filter((l) =>
    fields.some((f) => layers[l]?.[f] !== undefined),
  );
}

/** The decoration options for one look, without `vscode`: `themeColor` is an id the host turns into a ThemeColor. */
export interface DecorationSpec {
  themeColor?: string;
  color?: string;
  fontWeight?: string;
  fontStyle?: string;
  textDecoration?: string;
}

/**
 * `textDecoration` is the only free CSS slot a decoration has, so the font goes in it after a `;` (the technique
 * Fira Code ligature and similar extensions use). The family is quoted; `isFontName` already refused any quote.
 */
export function decorationSpec(marks: VernacularMarks, font?: string): DecorationSpec {
  const spec: DecorationSpec = {};
  if (marks.color === "fern") spec.themeColor = FERN_COLOR_ID;
  else if (marks.color === "theme") spec.themeColor = THEME_COLOR_ID;
  else if (marks.color !== "none") spec.color = marks.color;
  if (marks.bold) spec.fontWeight = "bold";
  if (marks.italic) spec.fontStyle = "italic";
  const line =
    marks.underline === "none"
      ? undefined
      : marks.underline === "dotted"
        ? "underline dotted"
        : "underline";
  if (line || font) {
    spec.textDecoration = `${line ?? "none"}${font ? `; font-family: '${font}'` : ""}`;
  }
  return spec;
}

/** A look that draws nothing: no colour, no mark, no font. */
export const isBlank = (spec: DecorationSpec): boolean => Object.keys(spec).length === 0;

/**
 * WCAG 2.x contrast ratio of two `#rrggbb` colours. The package.json defaults are tested against the editor
 * backgrounds of the default themes with this.
 */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (bl as number);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi as number) + 0.05) / ((lo as number) + 0.05);
}
