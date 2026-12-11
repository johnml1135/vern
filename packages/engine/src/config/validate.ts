import { isObj } from "../internal/util.ts";
import {
  CONFIG_VERSION,
  type ConfigDiagnostic,
  type ConfigLimits,
  type ConfigScope,
  type PartialConfig,
  type WritingSystemOverride,
} from "./types.ts";
import { parseAppearance } from "./vernacular.ts";

type Obj = Record<string, unknown>;
const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x !== "");
/** Zero is allowed where PanGloss allows it (a zero limit is a ceiling, not "unset"). */
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Remove repeats, keeping first occurrences (an ordered set). */
export function orderedSet<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

/**
 * Parse one scope file. Never throws: a bad file gives `config: undefined` plus an error; a bad
 * field is dropped with a warning so one typo does not disable the whole file.
 */
export function parseConfigText(
  text: string,
  scope: ConfigScope,
  path: string,
): { config?: PartialConfig; diagnostics: ConfigDiagnostic[] } {
  const diagnostics: ConfigDiagnostic[] = [];
  const diag = (severity: "error" | "warning", message: string) =>
    diagnostics.push({ severity, scope, path, message });

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    diag("error", `invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    return { diagnostics };
  }
  if (!isObj(raw)) {
    diag("error", "top level must be an object");
    return { diagnostics };
  }
  if (raw.version !== CONFIG_VERSION) {
    diag("error", `unsupported version ${JSON.stringify(raw.version)}; expected ${CONFIG_VERSION}`);
    return { diagnostics };
  }

  const config: PartialConfig = {};
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "version":
        break;
      case "languages":
      case "packs":
        if (isStrings(value)) config[key] = orderedSet(value);
        else diag("warning", `${key} must be an array of non-empty strings; ignored`);
        break;
      case "languageMap":
        if (isObj(value)) config.languageMap = parseFolderLanguages(value, diag);
        else diag("warning", "languageMap must be an object; ignored");
        break;
      case "writingSystems":
        if (isObj(value)) config.writingSystems = parseWritingSystems(value, diag);
        else diag("warning", "writingSystems must be an object; ignored");
        break;
      case "limits":
        if (isObj(value)) config.limits = parseLimits(value, diag);
        else diag("warning", "limits must be an object; ignored");
        break;
      case "vernacular":
        config.vernacular = parseAppearance(value, (m) => diag("warning", m));
        break;
      default:
        diag("warning", `unknown field ${key}; ignored`);
    }
  }
  return { config, diagnostics };
}

type Diag = (severity: "error" | "warning", message: string) => void;

function parseFolderLanguages(value: Obj, diag: Diag) {
  // Null prototype so a `__proto__` key from JSON stays a plain entry.
  const out: Record<string, string[]> = Object.create(null);
  for (const [folder, langs] of Object.entries(value)) {
    if (isStrings(langs) && langs.length > 0) out[folder] = orderedSet(langs);
    else diag("warning", `languageMap.${folder} must be a non-empty array of strings; ignored`);
  }
  return out;
}

function parseLimits(value: Obj, diag: Diag) {
  const limits: ConfigLimits = {};
  for (const [k, v] of Object.entries(value)) {
    if ((k === "workSteps" || k === "timeMs" || k === "memMib") && isCount(v)) limits[k] = v;
    else diag("warning", `limits.${k} is not a known positive integer limit; ignored`);
  }
  return limits;
}

function parseWritingSystems(value: Obj, diag: Diag) {
  // Null prototype so a `__proto__` key from JSON stays a plain entry.
  const out: Record<string, WritingSystemOverride> = Object.create(null);
  for (const [ws, entry] of Object.entries(value)) {
    if (!isObj(entry)) {
      diag("warning", `writingSystems.${ws} must be an object; ignored`);
      continue;
    }
    const o: WritingSystemOverride = {};
    for (const [k, v] of Object.entries(entry)) {
      if (k === "segmentation" && typeof v === "string") o.segmentation = v;
      else if (k === "font" && typeof v === "string") o.font = v;
      else if (k === "casePolicy" && (v === "exact" || v === "written-then-lower"))
        o.casePolicy = v;
      else if (k === "direction" && (v === "ltr" || v === "rtl")) o.direction = v;
      else if (k === "packs" && isStrings(v)) o.packs = orderedSet(v);
      else diag("warning", `writingSystems.${ws}.${k} is unknown or invalid; ignored`);
    }
    out[ws] = o;
  }
  return out;
}
