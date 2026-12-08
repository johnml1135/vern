import {
  CONFIG_VERSION,
  type PartialConfig,
  type ResolvedConfig,
  type WritingSystemOverride,
} from "./types.ts";
import { orderedSet } from "./validate.ts";

/**
 * Merge rules. `layers` runs lowest precedence first (project-derived, machine, user, workspace); a
 * later layer wins on conflict, so workspace wins. The four scopes are O14; the workspace file is
 * the user's own edit (O17) and project-derived values are only defaults.
 *
 * - `languages` OVERRIDES: the highest layer that declares it supplies the whole list. Order is
 *   priority (O24), so splicing lists from several scopes would invent an order nobody wrote.
 *   Duplicates collapse to the first occurrence (ordered set).
 * - `folderLanguages` merge per folder key; a later layer's list for a folder replaces the earlier one.
 * - `packs` APPEND: machine supplies installed dictionary packs and workspace adds more, so the
 *   result is the ordered union, lower layers first, first occurrence kept.
 * - `writingSystems` merge per language id, then per field; a later field overrides (O28). A
 *   per-language `packs` list replaces, not appends, because it is that language's priority order.
 * - `limits` override per key (O35).
 */
export function mergeConfigs(layers: readonly PartialConfig[]): ResolvedConfig {
  let languages: string[] = [];
  const packs: string[] = [];
  const folderLanguages: Record<string, string[]> = Object.create(null);
  const writingSystems: Record<string, WritingSystemOverride> = Object.create(null);
  const limits: ResolvedConfig["limits"] = {};

  for (const layer of layers) {
    if (layer.languages) languages = orderedSet(layer.languages);
    for (const [folder, langs] of Object.entries(layer.folderLanguages ?? {})) {
      folderLanguages[folder] = orderedSet(langs);
    }
    if (layer.packs) packs.push(...layer.packs);
    for (const [ws, o] of Object.entries(layer.writingSystems ?? {})) {
      writingSystems[ws] = { ...writingSystems[ws], ...o };
    }
    Object.assign(limits, layer.limits);
  }
  return {
    version: CONFIG_VERSION,
    languages,
    folderLanguages,
    writingSystems,
    packs: orderedSet(packs),
    limits,
  };
}
