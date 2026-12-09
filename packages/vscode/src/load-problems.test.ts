import { describe, expect, it } from "vitest";
import { reportLoadProblems } from "./load-problems.ts";

describe("reportLoadProblems", () => {
  it("logs each problem and warns once", () => {
    const log: string[] = [];
    const warn: string[] = [];
    reportLoadProblems("Sena", ["xx.ldml: bad", "Could not prune /c"], {
      log: (l) => log.push(l),
      warn: (m) => warn.push(m),
    });
    expect(log).toEqual(["Sena: xx.ldml: bad", "Sena: Could not prune /c"]);
    expect(warn).toEqual(["Vern: Sena opened with 2 problems (see the Vern output)."]);
  });
  it("is silent with no problems", () => {
    const calls: string[] = [];
    reportLoadProblems("Sena", [], { log: (l) => calls.push(l), warn: (m) => calls.push(m) });
    expect(calls).toEqual([]);
  });
});
