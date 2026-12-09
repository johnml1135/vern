import { describe, expect, it } from "vitest";
import { statusView } from "./status.ts";

describe("statusView lexicon notices", () => {
  it("marks the status bar and names the refusal in the tooltip", () => {
    const v = statusView([], "/p/Demo/Demo.fwdata", [
      { project: "/p/Demo.fwdata", message: "fingerprint mismatch" },
    ]);
    expect(v.text).toBe("$(book) Vern: Demo $(warning)");
    expect(v.tooltip).toContain("Demo: PanGloss refused the roots: fingerprint mismatch");
    expect(statusView([], undefined, []).text).not.toContain("warning");
  });
});

describe("statusView", () => {
  it("shows the picked project while nothing is loaded", () => {
    expect(statusView([], undefined).text).toContain("no project");
    expect(statusView([], "/p/Demo/Demo.fwdata").text).toBe("$(book) Vern: Demo");
  });

  it("shows a single loaded project's state", () => {
    expect(
      statusView(
        [{ project: "C:\\P\\Demo.fwdata", state: { kind: "loading", project: "x" } }],
        undefined,
      ).text,
    ).toBe("$(sync~spin) Vern: Demo loading");
    expect(
      statusView(
        [
          {
            project: "/p/Demo.fwdata",
            state: { kind: "ready", project: "/p/Demo.fwdata", loadMs: 89 },
          },
        ],
        undefined,
      ).text,
    ).toBe("$(check) Vern: Demo ready (89 ms)");
    const err = statusView(
      [
        {
          project: "/p/Demo.fwdata",
          state: { kind: "error", error: { code: "exited", message: "gone" } },
        },
      ],
      undefined,
    );
    expect(err.text).toBe("$(error) Vern: Demo error");
    expect(err.tooltip).toContain("Demo: exited: gone");
  });

  it("shows every loaded project, each with its own state", () => {
    const v = statusView(
      [
        { project: "/p/A.fwdata", state: { kind: "ready", project: "/p/A.fwdata", loadMs: 90 } },
        { project: "/p/B.fwdata", state: { kind: "loading", project: "/p/B.fwdata" } },
      ],
      "/p/B.fwdata",
    );
    expect(v.text).toBe("$(check) Vern: A ready (90 ms), $(sync~spin) B loading");
    expect(v.tooltip).toContain("A: loaded in 90 ms");
    expect(v.tooltip).toContain("B: loading");
  });
});
