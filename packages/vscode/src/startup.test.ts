import { describe, expect, it } from "vitest";
import { ProjectScoped, projectChosen } from "./startup.ts";

/** What the set starts, counted: watchers, timers, status items, processes. */
function fakeWorld() {
  const live = { watchers: 0, timers: 0, items: 0, processes: 0 };
  const started = { total: 0 };
  const make = (kind: keyof typeof live) => {
    live[kind]++;
    started.total++;
    return { dispose: () => void live[kind]-- };
  };
  const set = new ProjectScoped((add) => {
    for (const kind of ["watchers", "watchers", "timers", "items", "processes"] as const)
      add(make(kind));
  });
  return { live, started, set };
}

describe("projectChosen", () => {
  it("counts the saved project and any listed grammar project, and nothing else", () => {
    expect(projectChosen(undefined, undefined)).toBe(false);
    expect(projectChosen("", [])).toBe(false);
    expect(projectChosen(undefined, ["", "  "])).toBe(false);
    expect(projectChosen("/p/a.fwdata", [])).toBe(true);
    expect(projectChosen(undefined, ["/p/b.fwdata"])).toBe(true);
  });
});

describe("ProjectScoped", () => {
  it("starts nothing with no project, also in a window with no folder", () => {
    const w = fakeWorld();
    w.set.update(projectChosen(undefined, []));
    expect(w.started.total).toBe(0);
    expect(w.live).toEqual({ watchers: 0, timers: 0, items: 0, processes: 0 });
    expect(w.set.running).toBe(false);
  });

  it("choosing starts everything once; choosing again changes nothing", () => {
    const w = fakeWorld();
    w.set.update(true);
    w.set.update(true);
    expect(w.live).toEqual({ watchers: 2, timers: 1, items: 1, processes: 1 });
    expect(w.started.total).toBe(5);
  });

  it("removing the last project stops it all, and choosing again starts a fresh set", () => {
    const w = fakeWorld();
    w.set.update(true);
    w.set.update(false);
    expect(w.live).toEqual({ watchers: 0, timers: 0, items: 0, processes: 0 });
    w.set.update(false);
    w.set.update(true);
    expect(w.live).toEqual({ watchers: 2, timers: 1, items: 1, processes: 1 });
    expect(w.started.total).toBe(10);
    w.set.dispose();
    expect(w.live.watchers).toBe(0);
  });

  it("after dispose a late choice starts nothing", () => {
    const w = fakeWorld();
    w.set.update(true);
    w.set.dispose();
    w.set.update(true);
    expect(w.live).toEqual({ watchers: 0, timers: 0, items: 0, processes: 0 });
    expect(w.set.running).toBe(false);
    expect(w.started.total).toBe(5);
  });

  it("no project stops the set but does not end it: a later choice starts again", () => {
    const w = fakeWorld();
    w.set.update(true);
    w.set.update(false);
    w.set.update(true);
    expect(w.set.running).toBe(true);
    expect(w.live.watchers).toBe(2);
  });

  it("a start that throws part-way disposes what it made, rethrows, and can start again", () => {
    const live = { n: 0 };
    let fail = true;
    const set = new ProjectScoped((add) => {
      for (let i = 0; i < 3; i++) {
        if (fail && i === 2) throw new Error("watcher failed");
        live.n++;
        add({ dispose: () => void live.n-- });
      }
    });
    expect(() => set.update(true)).toThrow("watcher failed");
    expect(live.n).toBe(0);
    expect(set.running).toBe(false);
    fail = false;
    set.update(true);
    expect(live.n).toBe(3);
  });
});

describe("projectChosen after a close (#494)", () => {
  it("is false for a closed workspace even when the setting lists projects", () => {
    expect(projectChosen("a.fwdata", ["b.fwdata"], true)).toBe(false);
    expect(projectChosen(undefined, ["b.fwdata"], true)).toBe(false);
  });
  it("is unchanged when not closed", () => {
    expect(projectChosen("a.fwdata", [], false)).toBe(true);
    expect(projectChosen(undefined, ["b.fwdata"])).toBe(true);
    expect(projectChosen(undefined, [])).toBe(false);
  });
});
