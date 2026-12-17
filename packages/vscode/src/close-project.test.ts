import { describe, expect, it } from "vitest";
import { type CloseSteps, ProjectLifecycle } from "./close-project.ts";

function harness(opts: { chosen?: boolean; fail?: string } = {}) {
  const log: string[] = [];
  let chosen = opts.chosen ?? true;
  const gate: { open?: () => void } = {};
  const step = (name: string) => async (): Promise<void> => {
    log.push(name);
    if (opts.fail === name) throw new Error(`${name} failed`);
  };
  const steps: CloseSteps = {
    remember: async () => {
      log.push("remember");
      chosen = false;
    },
    stopScoped: () => void log.push("stopScoped"),
    releaseOpen: () => void log.push("releaseOpen"),
    releaseExtras: step("releaseExtras"),
    resumeEngines: () => void log.push("resumeEngines"),
    stopEngines: async () => {
      log.push("stopEngines");
      await new Promise<void>((r) => {
        gate.open = r;
        if (opts.fail !== "hold") r();
      });
    },
    forgetAnswers: step("forgetAnswers"),
  };
  return {
    life: new ProjectLifecycle(steps, () => chosen),
    log,
    gate,
    choose: () => (chosen = true),
  };
}

describe("ProjectLifecycle.close", () => {
  it("runs the steps in order, saving the close first", async () => {
    const h = harness();
    expect(await h.life.close()).toBe(true);
    expect(h.log).toEqual([
      "remember",
      "stopScoped",
      "releaseOpen",
      "releaseExtras",
      "stopEngines",
      "forgetAnswers",
    ]);
  });

  it("does nothing when no project is chosen", async () => {
    const h = harness({ chosen: false });
    expect(await h.life.close()).toBe(false);
    expect(h.log).toEqual([]);
  });

  it("a second click while closing waits, then does nothing", async () => {
    const h = harness({ fail: "hold" });
    const first = h.life.close();
    const second = h.life.close();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.log.filter((l) => l === "remember")).toHaveLength(1);
    h.gate.open?.();
    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(h.log.filter((l) => l === "remember")).toHaveLength(1);
  });

  it("a pick that comes while closing runs after it, and a close after the pick closes again", async () => {
    const h = harness({ fail: "hold" });
    const closing = h.life.close();
    let picked = false;
    const pick = h.life.serial(async () => {
      picked = true;
      h.choose();
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(picked).toBe(false);
    h.gate.open?.();
    await closing;
    await pick;
    expect(picked).toBe(true);
    const again = h.life.close();
    await new Promise((r) => setTimeout(r, 10));
    h.gate.open?.();
    expect(await again).toBe(true);
  });

  it("still runs the later steps when one fails, then says so", async () => {
    const h = harness({ fail: "releaseExtras" });
    await expect(h.life.close()).rejects.toThrow("releaseExtras failed");
    expect(h.log).toContain("stopEngines");
    expect(h.log).toContain("forgetAnswers");
  });

  it("a failed close does not block the next one", async () => {
    const h = harness({ fail: "releaseExtras" });
    await expect(h.life.close()).rejects.toThrow();
    h.choose();
    await expect(h.life.close()).rejects.toThrow();
    expect(h.log.filter((l) => l === "remember")).toHaveLength(2);
  });
});

describe("ProjectLifecycle.choose", () => {
  it("lets PanGloss start before the project opens, and leaves it running when the pick works", async () => {
    const h = harness({ chosen: false });
    expect(await h.life.choose(async () => (h.log.push("open"), h.choose(), true))).toBe(true);
    expect(h.log).toEqual(["resumeEngines", "open"]);
  });

  it("a pick right after a close waits for it, then resumes", async () => {
    const h = harness({ fail: "hold" });
    const closing = h.life.close();
    const picking = h.life.choose(async () => (h.log.push("open"), h.choose(), true));
    await new Promise((r) => setTimeout(r, 10));
    expect(h.log).not.toContain("open");
    h.gate.open?.();
    await closing;
    await picking;
    expect(h.log.slice(-2)).toEqual(["resumeEngines", "open"]);
    expect(h.log.lastIndexOf("stopEngines")).toBeLessThan(h.log.lastIndexOf("resumeEngines"));
  });

  it("a pick that fails with no project chosen stops PanGloss again", async () => {
    const h = harness({ chosen: false });
    expect(await h.life.choose(async () => false)).toBe(false);
    expect(h.log).toEqual(["resumeEngines", "stopEngines"]);
  });

  it("a pick that fails while a project is still chosen leaves PanGloss alone", async () => {
    const h = harness({ chosen: true });
    expect(await h.life.choose(async () => false)).toBe(false);
    expect(h.log).toEqual(["resumeEngines"]);
  });
});
