import { DEFAULT_IDLE_MS, DEFAULT_MAX_LOADED } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { poolOptions } from "./pool-settings.ts";

describe("poolOptions", () => {
  it("uses the defaults when the settings are unset", () => {
    expect(poolOptions(undefined, undefined)).toEqual({
      maxLoaded: DEFAULT_MAX_LOADED,
      idleMs: DEFAULT_IDLE_MS,
    });
  });

  it("turns minutes into milliseconds", () => {
    expect(poolOptions(3, 5)).toEqual({ maxLoaded: 3, idleMs: 5 * 60_000 });
  });

  it("clamps nonsense to the defaults or the smallest sensible value", () => {
    expect(poolOptions(0, 0)).toEqual({ maxLoaded: 1, idleMs: 60_000 });
    expect(poolOptions(2.7, Number.NaN)).toEqual({ maxLoaded: 2, idleMs: DEFAULT_IDLE_MS });
  });
});
