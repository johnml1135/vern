import { describe, expect, it } from "vitest";
import { reasonText } from "./reasons.ts";

describe("reasonText", () => {
  it("says the known codes in plain words", () => {
    expect(reasonText("confirm.stopped")).toBe("not parsed: the search was stopped first");
    expect(reasonText("confirm.incomplete")).toBe("the parse did not finish");
    expect(reasonText("deadline")).toBe("the screen ran out of time");
  });

  it("says a parse that failed with any other engine code, and a construct the screen cannot model", () => {
    expect(reasonText("confirm.deadline")).toBe("the parse failed (deadline)");
    expect(reasonText("construct.phonology-rules")).toBe(
      "the screen cannot decide this kind of word (construct.phonology-rules)",
    );
  });

  it("shows an unknown code as it is", () => {
    expect(reasonText("something.new")).toBe("something.new");
  });
});
