import { describe, expect, it } from "vitest";
import { publishAfterRead } from "./guide-publish.ts";

describe("publishAfterRead (#391)", () => {
  it("publishes when the document stays open at the same version", async () => {
    const doc = { isClosed: false, version: 1 };
    const out: string[] = [];
    expect(await publishAfterRead(doc, Promise.resolve("found"), (r) => out.push(r))).toBe(true);
    expect(out).toEqual(["found"]);
  });
  it("publishes nothing when the document closes while the read is awaited", async () => {
    const doc = { isClosed: false, version: 1 };
    const out: string[] = [];
    const read = new Promise<string>((resolve) => {
      // The close lands between the start of the read and its answer.
      queueMicrotask(() => {
        doc.isClosed = true;
        resolve("late");
      });
    });
    expect(await publishAfterRead(doc, read, (r) => out.push(r))).toBe(false);
    expect(out).toEqual([]);
  });
  it("publishes nothing when the document changed meanwhile or the read gave nothing", async () => {
    const doc = { isClosed: false, version: 1 };
    const out: string[] = [];
    const read = new Promise<string>((resolve) =>
      queueMicrotask(() => {
        doc.version = 2;
        resolve("stale");
      }),
    );
    expect(await publishAfterRead(doc, read, (r) => out.push(r))).toBe(false);
    expect(
      await publishAfterRead(doc, Promise.resolve<string | undefined>(undefined), (r) =>
        out.push(r),
      ),
    ).toBe(false);
    expect(out).toEqual([]);
  });
});
