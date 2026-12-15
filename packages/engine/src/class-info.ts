import { isObj } from "./internal/util.ts";
import type { ClassInfo } from "./types.ts";

const KINDS: readonly string[] = ["pos", "inflectionClass", "ruleFeature"];

/**
 * A class's naming info as PanGloss v0.41.0 sends it (#1262): `{name, parts: [{kind, id, name}], sampleRoots}`, at most
 * three sample roots. Anything else is undefined (the caller fails the whole reply, never a half-read answer).
 */
export function mapClassInfo(raw: unknown): ClassInfo | undefined {
  if (
    !isObj(raw) ||
    typeof raw.name !== "string" ||
    raw.name === "" ||
    !Array.isArray(raw.parts) ||
    !Array.isArray(raw.sampleRoots) ||
    raw.sampleRoots.length > 3 ||
    !raw.sampleRoots.every((r) => typeof r === "string" && r !== "")
  )
    return undefined;
  const parts: ClassInfo["parts"] = [];
  for (const p of raw.parts) {
    if (
      !isObj(p) ||
      typeof p.kind !== "string" ||
      !KINDS.includes(p.kind) ||
      typeof p.id !== "string" ||
      typeof p.name !== "string"
    )
      return undefined;
    parts.push({ kind: p.kind as ClassInfo["parts"][number]["kind"], id: p.id, name: p.name });
  }
  return { name: raw.name, parts, sampleRoots: raw.sampleRoots as string[] };
}
