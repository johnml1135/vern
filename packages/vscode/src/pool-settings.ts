import { DEFAULT_IDLE_MS, DEFAULT_MAX_LOADED } from "@vern/engine";

/** `vern.engine.maxResident` and `vern.engine.idleMinutes` as pool options; nonsense falls back or clamps. */
export function poolOptions(
  maxResident: number | undefined,
  idleMinutes: number | undefined,
): { maxLoaded: number; idleMs: number } {
  const max = Number.isFinite(maxResident) ? Math.floor(maxResident as number) : DEFAULT_MAX_LOADED;
  const idle = Number.isFinite(idleMinutes) ? (idleMinutes as number) * 60_000 : DEFAULT_IDLE_MS;
  return { maxLoaded: Math.max(1, max), idleMs: Math.max(60_000, idle) };
}
