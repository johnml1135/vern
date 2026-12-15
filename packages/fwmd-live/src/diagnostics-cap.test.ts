import { describe, expect, it } from "vitest";
import { capDiagnostics, MAX_PAGE_DIAGNOSTICS } from "./diagnostics-cap.ts";
import type { WireDiagnostic } from "./protocol.ts";

const d = (line: number, severity: 1 | 2 | 3 | 4): WireDiagnostic => ({
  start: { line, character: 0 },
  end: { line, character: 1 },
  severity,
  message: "m",
});

describe("capDiagnostics", () => {
  it("sends everything when it fits", () => {
    const items = [d(1, 2), d(0, 1)];
    expect(capDiagnostics(items)).toEqual({ items, total: 2 });
  });
  it("sends at most the cap, errors first then document order, with the full count", () => {
    const items: WireDiagnostic[] = [];
    for (let i = 0; i < 47_592; i++) items.push(d(i, i === 40_000 ? 1 : 3));
    const out = capDiagnostics(items);
    expect(out.total).toBe(47_592);
    expect(out.items).toHaveLength(MAX_PAGE_DIAGNOSTICS);
    expect(out.items[0]?.start.line).toBe(40_000);
    expect(out.items[1]?.start.line).toBe(0);
    expect(JSON.stringify(out).length).toBeLessThan(1_000_000);
  });
});
