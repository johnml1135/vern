import { afterEach, describe, expect, it, vi } from "vitest";
import { LexiconNotices } from "./lexicon-notices.ts";

afterEach(() => vi.useRealTimers());

describe("LexiconNotices", () => {
  it("forgets a project's refusal at once and tells the listeners (#327)", () => {
    const n = new LexiconNotices();
    n.set("old", "fingerprint mismatch");
    let changes = 0;
    n.onChange(() => changes++);
    n.forget("old");
    expect(n.get("old")).toBeUndefined();
    expect(changes).toBe(1);
  });

  it("does not flicker when PanGloss shuts down and the roots are refused again", () => {
    vi.useFakeTimers();
    const n = new LexiconNotices();
    n.set("p", "fingerprint mismatch");
    let changes = 0;
    n.onChange(() => changes++);
    n.set("p", undefined); // dispose
    n.set("p", "fingerprint mismatch"); // resend
    vi.advanceTimersByTime(5000);
    expect(changes).toBe(0);
    expect(n.get("p")).toBe("fingerprint mismatch");
  });

  it("clears the notice after a quiet period when the roots were taken", () => {
    vi.useFakeTimers();
    const n = new LexiconNotices();
    n.set("p", "fingerprint mismatch");
    let changes = 0;
    n.onChange(() => changes++);
    n.set("p", undefined);
    vi.advanceTimersByTime(5000);
    expect(changes).toBe(1);
    expect(n.get("p")).toBeUndefined();
  });
});

describe("LexiconNotices dispose", () => {
  it("drops a pending clear, so no timer fires after teardown", () => {
    vi.useFakeTimers();
    const n = new LexiconNotices();
    n.set("p", "x");
    let changes = 0;
    n.onChange(() => changes++);
    n.set("p", undefined);
    n.dispose();
    vi.advanceTimersByTime(5000);
    expect(changes).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
