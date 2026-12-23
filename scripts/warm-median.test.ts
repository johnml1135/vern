import { describe, expect, it } from "vitest";
import { warmMedian } from "../packages/vscode/test/fixtures/warm-median.ts";

const from = (times: number[], rest: number) => async () => times.shift() ?? rest;
const now = async () => {};

describe("warmMedian", () => {
  it("takes one burst of three when its median is within the budget", async () => {
    const r = await warmMedian(from([24, 90, 26], 0), 50, now);
    expect(r).toEqual({ median: 26, samples: [24, 90, 26] });
  });

  it("passes a short slow spell, as in the failed run of #609", async () => {
    const r = await warmMedian(from([73.8, 83.8, 75.9], 25), 50, now);
    expect(r.samples).toHaveLength(9);
    expect(r.median).toBe(25);
  });

  it("pauses between the bursts only", async () => {
    const order: string[] = [];
    await warmMedian(
      async () => {
        order.push("s");
        return 76;
      },
      50,
      async () => order.push("p"),
    );
    expect(order.join("")).toBe("ssspssspsss");
  });

  it("still fails a search that stays slow", async () => {
    const r = await warmMedian(from([], 76), 50, now);
    expect(r.median).toBe(76);
  });

  it("still fails a search that is slow when it follows another one", async () => {
    let inBurst = 0;
    const r = await warmMedian(
      async () => (inBurst++ === 0 ? 10 : 150),
      50,
      async () => {
        inBurst = 0;
      },
    );
    expect(r.median).toBe(150);
  });
});
