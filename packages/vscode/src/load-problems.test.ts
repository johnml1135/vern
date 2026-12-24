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

describe("load problems of two projects of one name (#677)", () => {
  it("shows the folder on screen and logs the name that holds no whole path", () => {
    const lines: string[] = [];
    const warned: string[] = [];
    reportLoadProblems(
      "tam.fwdata (/home/ana/tam)",
      ["x"],
      { log: (l) => void lines.push(l), warn: (m) => void warned.push(m) },
      "tam.fwdata (tam) 1",
    );
    expect(warned[0]).toContain("/home/ana/tam");
    expect(lines).toEqual(["tam.fwdata (tam) 1: x"]);
  });
});
