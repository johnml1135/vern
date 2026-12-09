import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { debounced, queryRefresher } from "./guide-query-refresh.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("debounced", () => {
  it("fires once, 150 ms after the last call of a short burst", () => {
    const fn = vi.fn();
    const d = debounced(fn);
    d();
    vi.advanceTimersByTime(100);
    d();
    vi.advanceTimersByTime(149);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("fires within the maximum wait while writes never pause", () => {
    const fn = vi.fn();
    const d = debounced(fn);
    for (let ms = 0; ms < 2000; ms += 50) {
      d();
      vi.advanceTimersByTime(50);
    }
    expect(fn).toHaveBeenCalledTimes(1);
    d();
    vi.advanceTimersByTime(150);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("queryRefresher", () => {
  const settings = (...on: string[]) => ({ affectsConfiguration: (s: string) => on.includes(s) });

  it("a settings change drops results and runs the same debounced refresh as a file change", () => {
    const runs = { workspaceChanged: vi.fn() };
    const refresh = vi.fn();
    const q = queryRefresher(runs, refresh);
    q.configurationChanged(settings("vern"));
    expect(runs.workspaceChanged).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("dispose with a refresh pending: it never runs", () => {
    const refresh = vi.fn();
    const q = queryRefresher({ workspaceChanged: vi.fn() }, refresh);
    q.workspaceChanged();
    q.dispose();
    vi.advanceTimersByTime(5000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("an unrelated setting does nothing", () => {
    const runs = { workspaceChanged: vi.fn() };
    const refresh = vi.fn();
    queryRefresher(runs, refresh).configurationChanged(settings("editor"));
    vi.advanceTimersByTime(1000);
    expect(runs.workspaceChanged).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
