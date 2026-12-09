import generated from "./data/layouts.generated.json" with { type: "json" };
import config from "./data/layouts.json" with { type: "json" };
import type { KeyboardLayout, LayerKeys, LayerName } from "./types.ts";

interface LanguageEntry {
  layout: string;
  uncertain?: boolean;
  note?: string;
}

const languages = config.languages as Record<string, LanguageEntry>;
const layouts = generated.layouts as Record<
  string,
  { name: string; layers: Partial<Record<LayerName, LayerKeys>> }
>;

/** US QWERTY: what nothing-is-known falls back to. */
export const DEFAULT_LAYOUT_ID: string = config.default;

export function bundledLayoutIds(): string[] {
  return Object.keys(layouts);
}

export function bundledLayout(id: string): KeyboardLayout | undefined {
  const l = layouts[id];
  if (!l) return undefined;
  return {
    id,
    name: l.name,
    version: generated.cldr.tag.replace(/^release-/, ""),
    source: `cldr:${id.replace(/^(.+?)-(windows|osx)/, "$1-t-k0-$2")}`,
    layers: l.layers,
  };
}

/** The layout `layouts.json` names for a BCP 47 tag: the full tag, then language-region, then the language. */
export function layoutForLanguage(tag: string): { id: string; uncertain: boolean } | undefined {
  const parts = tag.split("-");
  for (let n = parts.length; n >= 1; n--) {
    const e = languages[parts.slice(0, n).join("-")];
    if (e) return { id: e.layout, uncertain: e.uncertain === true };
  }
  return undefined;
}
