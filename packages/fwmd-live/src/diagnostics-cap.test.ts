import { describe, expect, it } from "vitest";
import { capDiagnostics, findingsNote, MAX_PAGE_DIAGNOSTICS } from "./diagnostics-cap.ts";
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
    expect(capDiagnostics(items)).toEqual({ items, guideTotal: 0, otherTotal: 2 });
  });
  it("sends at most the cap, errors first then document order, with the full count", () => {
    const items: WireDiagnostic[] = [];
    for (let i = 0; i < 47_592; i++) items.push(d(i, i === 40_000 ? 1 : 3));
    const out = capDiagnostics(items);
    expect(out.otherTotal).toBe(47_592);
    expect(out.items).toHaveLength(MAX_PAGE_DIAGNOSTICS);
    expect(out.items[0]?.start.line).toBe(40_000);
    expect(out.items[1]?.start.line).toBe(0);
    expect(JSON.stringify(out).length).toBeLessThan(1_000_000);
  });
});

const guide = (line: number): WireDiagnostic => ({ ...d(line, 3), source: "fwmd" });

describe("the findings count by source", () => {
  it("counts the Guide's findings the host left out, apart from the other sources", () => {
    const items = [
      ...Array.from({ length: 2000 }, (_, i) => guide(i)),
      ...Array.from({ length: 1299 }, (_, i) => d(i, 3)),
    ];
    const out = capDiagnostics(items, 2000, 1000);
    expect(out.guideTotal).toBe(3000);
    expect(out.otherTotal).toBe(1299);
    expect(findingsNote(out.items, out.guideTotal, out.otherTotal)).toBe(
      "2,000 of 3,000 Guide findings shown (errors first), plus 1,299 other",
    );
  });
  it("says nothing when the page shows all of them, and names the other sources when only they are cut", () => {
    expect(findingsNote([guide(0)], 1, 0)).toBeUndefined();
    const others = Array.from({ length: 2500 }, (_, i) => d(i, 3));
    const out = capDiagnostics(others);
    expect(findingsNote(out.items, out.guideTotal, out.otherTotal)).toBe(
      "2,000 of 2,500 other findings shown (errors first)",
    );
  });
});
