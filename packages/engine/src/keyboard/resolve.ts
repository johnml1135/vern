import { bundledLayout, DEFAULT_LAYOUT_ID, layoutForLanguage } from "./layouts.ts";
import type { KeyboardLayout } from "./types.ts";

export interface ResolveDeps {
  /** `vern.spell.keyboard`: BCP 47 tag -> layout id or `keyman:<id>`. */
  setting?: Readonly<Record<string, string>> | undefined;
  /** A Keyman keyboard the user imported into this project, by its package id. */
  imported(id: string): KeyboardLayout | undefined;
}

export interface ResolvedKeyboard {
  layout: KeyboardLayout;
  /** Where the choice came from; the status bar shows it. */
  origin: "setting" | "layouts.json" | "default";
  /** `layouts.json` marks the pick as unconfirmed. */
  uncertain: boolean;
  /** Why an explicit setting was not used. */
  note?: string;
}

function lookup<T>(map: Readonly<Record<string, T>> | undefined, tag: string): T | undefined {
  if (!map) return undefined;
  const parts = tag.split("-");
  for (let n = parts.length; n >= 1; n--) {
    const v = map[parts.slice(0, n).join("-")];
    if (v !== undefined) return v;
  }
  return undefined;
}

function byId(id: string, deps: ResolveDeps): KeyboardLayout | undefined {
  return id.startsWith("keyman:") ? deps.imported(id.slice("keyman:".length)) : bundledLayout(id);
}

/**
 * The keyboard for a language: the explicit setting, else `layouts.json`, else US QWERTY. A setting that names a
 * layout that is not bundled or a Keyman keyboard that was not imported is skipped, with `note` saying why.
 */
export function resolveKeyboard(lang: string | undefined, deps: ResolveDeps): ResolvedKeyboard {
  let note: string | undefined;
  const wanted = lang ? lookup(deps.setting, lang) : undefined;
  if (wanted) {
    const l = byId(wanted, deps);
    if (l) return { layout: l, origin: "setting", uncertain: false };
    note = wanted.startsWith("keyman:")
      ? `vern.spell.keyboard names ${wanted}, which is not imported (run "Vern: Import Keyman keyboard")`
      : `vern.spell.keyboard names ${wanted}, which is not a bundled layout`;
  }
  const mapped = lang ? layoutForLanguage(lang) : undefined;
  const l = mapped ? bundledLayout(mapped.id) : undefined;
  if (mapped && l)
    return {
      layout: l,
      origin: "layouts.json",
      uncertain: mapped.uncertain,
      ...(note ? { note } : {}),
    };
  const us = bundledLayout(DEFAULT_LAYOUT_ID);
  if (!us) throw new Error(`default layout ${DEFAULT_LAYOUT_ID} is not bundled`);
  return { layout: us, origin: "default", uncertain: false, ...(note ? { note } : {}) };
}
