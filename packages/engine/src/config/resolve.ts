import { join } from "node:path";
import { mergeConfigs } from "./merge.ts";
import {
  type ConfigDiagnostic,
  type ConfigFileSystem,
  type PartialConfig,
  type ResolveResult,
  SCOPES,
  type ScopeRoots,
} from "./types.ts";
import { parseConfigText } from "./validate.ts";

/** O17: engine-owned user data, including the config file, lives in `.pangloss/`. */
export const CONFIG_FILE = join(".pangloss", "pangloss.config.json");

/**
 * Read each scope's `.pangloss/pangloss.config.json` and merge. Never throws: a missing scope is
 * skipped silently; an unreadable or invalid file is skipped with a diagnostic so the editor keeps
 * working with the remaining scopes.
 */
export async function resolveConfig(
  fs: ConfigFileSystem,
  roots: ScopeRoots,
): Promise<ResolveResult> {
  const diagnostics: ConfigDiagnostic[] = [];
  const used: ResolveResult["used"] = [];
  const layers: PartialConfig[] = [];

  for (const scope of SCOPES) {
    const root = roots[scope];
    if (!root) continue;
    const path = join(root, CONFIG_FILE);
    let text: string | undefined;
    try {
      text = await fs.readFile(path);
    } catch (e) {
      diagnostics.push({
        severity: "error",
        scope,
        path,
        message: `cannot read: ${e instanceof Error ? e.message : String(e)}`,
      });
      continue;
    }
    if (text === undefined) continue;
    const parsed = parseConfigText(text, scope, path);
    diagnostics.push(...parsed.diagnostics);
    if (parsed.config) {
      layers.push(parsed.config);
      used.push({ scope, path });
    }
  }
  return { config: mergeConfigs(layers), used, diagnostics };
}
