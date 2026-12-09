import { describe, expect, it } from "vitest";
import { EngineHint, HINT_AFTER } from "./engine-hint.ts";

function setup() {
  const log: string[] = [];
  const hint = new EngineHint({ show: (m) => log.push(`show ${m}`), hide: () => log.push("hide") });
  return { hint, log };
}

describe("EngineHint", () => {
  it("stays hidden until the engine has failed repeatedly", () => {
    const { hint, log } = setup();
    for (let i = 0; i < HINT_AFTER - 1; i++) hint.failed("boom");
    expect(log).toEqual([]);
  });

  it("shows once, not per failure, and hides on recovery", () => {
    const { hint, log } = setup();
    for (let i = 0; i < HINT_AFTER + 3; i++) hint.failed("boom");
    expect(log).toEqual(["show boom"]);
    hint.recovered();
    hint.recovered();
    expect(log).toEqual(["show boom", "hide"]);
  });

  it("a success in between resets the count", () => {
    const { hint, log } = setup();
    hint.failed("a");
    hint.failed("a");
    hint.recovered();
    hint.failed("a");
    expect(log).toEqual([]);
  });

  it("updates the text when the error changes", () => {
    const { hint, log } = setup();
    for (let i = 0; i < HINT_AFTER; i++) hint.failed("a");
    hint.failed("b");
    hint.failed("b");
    expect(log).toEqual(["show a", "show b"]);
  });
});
