import { describe, expect, it } from "vitest";
import { reasonText } from "./reasons.ts";

describe("reasonText", () => {
  it("says PanGloss's undecided reasons in plain words", () => {
    expect(reasonText("parse.work_limit")).toBe("the parse reached its work limit");
    expect(reasonText("parse.memory_limit")).toBe("the parse reached its memory limit");
    expect(reasonText("parse.deadline")).toBe("the parse ran out of time");
    expect(reasonText("parse.cancelled")).toBe("the parse was stopped");
    expect(reasonText("confirm.incomplete")).toBe("the parse did not finish");
  });

  it("shows an unknown code as it is", () => {
    expect(reasonText("something.else")).toBe("something.else");
  });
});
