import { describe, expect, it } from "vitest";
import { statusView } from "./status.ts";

describe("statusView", () => {
  it("shows each engine state", () => {
    expect(statusView({ kind: "idle" }, undefined).text).toContain("no project");
    expect(statusView({ kind: "idle" }, "/p/Demo/Demo.fwdata").text).toBe("$(book) Vern: Demo");
    expect(statusView({ kind: "loading", project: "C:\\P\\Demo.fwdata" }, undefined).text).toBe(
      "$(sync~spin) Vern: loading Demo",
    );
    expect(
      statusView({ kind: "ready", project: "/p/Demo.fwdata", loadMs: 89 }, undefined).text,
    ).toBe("$(check) Vern: ready (89 ms)");
    const err = statusView(
      { kind: "error", error: { code: "exited", message: "gone" } },
      undefined,
    );
    expect(err.text).toBe("$(error) Vern: error");
    expect(err.tooltip).toBe("exited: gone");
  });
});
