import { describe, expect, it } from "vitest";
import { RevealFocus } from "./reveal-focus.ts";

describe("RevealFocus", () => {
  it("posts a focus message each time the view is revealed", () => {
    let posted = 0;
    const r = new RevealFocus(() => posted++);
    r.revealed();
    r.revealed();
    expect(posted).toBe(2);
  });

  it("stays quiet for a reveal the search command makes, then posts again", async () => {
    let posted = 0;
    const r = new RevealFocus(() => posted++);
    await r.quietly(async () => {
      r.revealed(); // the reveal the command asked for
    });
    expect(posted).toBe(0);
    r.revealed(); // the person clicks the icon later
    expect(posted).toBe(1);
  });

  it("stays quiet when VS Code reports the reveal just after the command's call returns", async () => {
    let posted = 0;
    const r = new RevealFocus(() => posted++);
    await r.quietly(async () => {
      setTimeout(() => r.revealed(), 3);
    });
    expect(posted).toBe(0);
    r.revealed();
    expect(posted).toBe(1);
  });
});
