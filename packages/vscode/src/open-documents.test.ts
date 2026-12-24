import {
  type BlockFormat,
  blockFormatOf,
  markdownExtractor,
  plainTextExtractor,
  SliceScheduler,
  stringSource,
  type TextSource,
} from "@vern/extract";
import { describe, expect, it, vi } from "vitest";
import {
  type Doc,
  type DocumentView,
  intersectingBlockIndices,
  OpenDocuments,
  visibleLineOffsetRanges,
} from "./open-documents.ts";

class FakeDoc implements DocumentView {
  version = 1;
  languageId = "markdown";
  text: string;
  readonly uri = { toString: () => this.path };
  readonly path: string;
  textCalls = 0;
  sourceCalls = 0;

  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
  }

  get lineCount(): number {
    return this.text.split(/\r\n|\r|\n/).length;
  }

  toSource(): TextSource {
    this.sourceCalls++;
    const base = stringSource(this.text);
    return {
      length: base.length,
      lineCount: base.lineCount,
      offsetAt: (line) => base.offsetAt(line),
      lineAt: (offset) => base.lineAt(offset),
      text: (from, to) => {
        this.textCalls++;
        return base.text(from, to);
      },
    };
  }

  edit(text: string): void {
    this.text = text;
    this.version++;
  }
}

function setup(sourceOverride?: (doc: FakeDoc) => TextSource) {
  const closed: string[] = [];
  const logged: string[] = [];
  const docs = new OpenDocuments<FakeDoc>({
    log: (l) => logged.push(l),
    source: sourceOverride ?? ((d) => d.toSource()),
  });
  docs.onClose((d) => closed.push(`${d.key}@${d.version}`));
  const rec = (key = "a"): Doc<FakeDoc> => docs.get(key) as Doc<FakeDoc>;
  return { docs, closed, logged, rec };
}

const mdFormat: BlockFormat = blockFormatOf(markdownExtractor);
const plainFormat: BlockFormat = blockFormatOf(plainTextExtractor);

describe("OpenDocuments (slim ADR 0005 record)", () => {
  it("tracks open, change, close, get, of, all, and look", () => {
    const { docs, closed, rec } = setup();
    const doc = new FakeDoc("a", "alpha\n\nbeta");
    docs.open(doc);
    expect(docs.all().map((d) => d.key)).toEqual(["a"]);
    expect(docs.of(doc)).toBe(rec());
    expect(rec().version).toBe(1);
    expect(rec().lineCount).toBe(3);
    expect(rec().look).toEqual({ shown: false, active: false });

    docs.look("a", { shown: true, active: true, visible: [{ start: 0, end: 2 }] });
    expect(rec().look).toEqual({ shown: true, active: true, visible: [{ start: 0, end: 2 }] });

    doc.edit("gamma");
    docs.change(doc);
    expect(rec().version).toBe(2);
    expect(rec().lineCount).toBe(1);

    docs.close(doc);
    expect(docs.get("a")).toBeUndefined();
    expect(docs.of(doc)).toBeUndefined();
    expect(docs.all()).toEqual([]);
    expect(closed).toEqual(["a@2"]);
  });

  it("gives the scan of an edited document the last outline, to search only around the edit", async () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", `${"- zorp blento quix\n".repeat(2000)}`);
    docs.open(doc);
    const first = await rec().outline(mdFormat);
    doc.edit(doc.text);
    docs.change(doc);
    const second = await rec().outline(mdFormat);
    // The same text's cuts are taken over, not searched for again.
    expect(second).not.toBe(first);
    expect(second?.runs?.[0]?.cuts).toBe(first?.runs?.[0]?.cuts);
    expect(second?.runs?.[0]?.cuts.length).toBeGreaterThan(100);
  });

  it("aborts record.signal on change and on close", () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const first = rec().signal;
    expect(first.aborted).toBe(false);
    doc.edit("two");
    docs.change(doc);
    expect(first.aborted).toBe(true);
    const second = rec().signal;
    expect(second.aborted).toBe(false);
    docs.close(doc);
    expect(second.aborted).toBe(true);
  });

  it("scope links extra signal or CancellationLike and disposes the token listener cleanly", () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();

    const plain = r.scope();
    expect(plain.signal).toBe(r.signal);
    plain.dispose();

    const extra = new AbortController();
    const withSignal = r.scope(extra.signal);
    expect(withSignal.signal.aborted).toBe(false);
    extra.abort();
    expect(withSignal.signal.aborted).toBe(true);
    withSignal.dispose();

    let cancel = () => {};
    const disposeSpy = vi.fn();
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        cancel = fn;
        return { dispose: disposeSpy };
      },
    };
    const withToken = r.scope(token);
    expect(withToken.signal.aborted).toBe(false);
    withToken.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    const withTokenCancelled = r.scope({
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        cancel = fn;
        return { dispose: disposeSpy };
      },
    });
    cancel();
    expect(withTokenCancelled.signal.aborted).toBe(true);
    withTokenCancelled.dispose();

    expect(r.scope({ ...token, isCancellationRequested: true }).signal.aborted).toBe(true);

    const byEdit = r.scope(new AbortController().signal);
    doc.edit("two");
    docs.change(doc);
    expect(byEdit.signal.aborted).toBe(true);
  });

  it("isCurrent and publish gate stale versions and contain throws", () => {
    const { docs, logged, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    expect(r.isCurrent(1)).toBe(true);
    const ran: string[] = [];
    expect(r.publish(1, () => ran.push("ok"))).toBe(true);
    expect(
      r.publish(1, () => {
        throw new Error("boom");
      }),
    ).toBe(true);
    expect(logged.join("\n")).toContain("boom");

    doc.edit("two");
    docs.change(doc);
    expect(r.isCurrent(1)).toBe(false);
    expect(r.isCurrent(2)).toBe(true);
    expect(r.publish(1, () => ran.push("stale"))).toBe(false);
    expect(ran).toEqual(["ok"]);
  });

  it("caches source() per version and clears it on change", () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    const s1 = r.source();
    const s2 = r.source();
    expect(s1).toBe(s2);
    expect(doc.sourceCalls).toBe(1);

    doc.edit("two");
    docs.change(doc);
    const s3 = r.source();
    expect(s3).not.toBe(s1);
    expect(doc.sourceCalls).toBe(2);
  });

  it("outline() is lazy, deduplicates concurrent scans, and caches per (version, format)", async () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "alpha\n\nbeta");
    docs.open(doc);
    const r = rec();
    // Strictly lazy on open: zero text reads before outline() is called.
    expect(doc.sourceCalls).toBe(0);
    expect(doc.textCalls).toBe(0);

    const p1 = r.outline(mdFormat);
    const p2 = r.outline(mdFormat);
    const [o1, o2] = await Promise.all([p1, p2]);
    expect(o1).toBeDefined();
    expect(o1).toBe(o2);
    const callsAfterFirst = doc.textCalls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Repeated call on same version + format hits cache with zero extra text reads.
    const o3 = await r.outline(mdFormat);
    expect(o3).toBe(o1);
    expect(doc.textCalls).toBe(callsAfterFirst);

    // Different format key scans separately.
    const oPlain = await r.outline(plainFormat);
    expect(oPlain).toBeDefined();
    expect(oPlain).not.toBe(o1);
    expect(oPlain?.format.kind).toBe("plain");
  });

  it("outline() isolates caller signal abort from other callers and caches the completed scan", async () => {
    const yieldReads = true;
    const { docs, rec } = setup((d) => {
      const base = d.toSource();
      return {
        length: base.length,
        lineCount: base.lineCount,
        offsetAt: (l) => base.offsetAt(l),
        lineAt: (o) => base.lineAt(o),
        text: (from, to) => {
          void yieldReads;
          return base.text(from, to);
        },
      };
    });
    // Build a multi-chunk document (>32 KB) so drive yields between slices.
    const para = `${"word ".repeat(80)}\n\n`;
    const big = para.repeat(120);
    const doc = new FakeDoc("a", big);
    docs.open(doc);
    const r = rec();

    const callerA = new AbortController();
    const callerB = new AbortController();
    const pA = r.outline(mdFormat, callerA.signal);
    const pB = r.outline(mdFormat, callerB.signal);
    callerA.abort();

    expect(await pA).toBeUndefined();
    const outB = await pB;
    expect(outB).toBeDefined();
    expect(outB?.blocks.length).toBeGreaterThan(1);
    // Cached for future callers too.
    expect(await r.outline(mdFormat)).toBe(outB);
  });

  it("outline() handles empty documents cleanly (indexAt returns -1)", async () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "");
    docs.open(doc);
    const outline = await rec().outline(mdFormat);
    expect(outline).toBeDefined();
    expect(outline?.blocks).toEqual([]);
    expect(outline?.indexAt(0)).toBe(-1);
  });

  it("change, close, invalidate, and dispose clear cached outlines and abort shared scans", async () => {
    const { docs, rec } = setup();
    const para = `${"word ".repeat(80)}\n\n`;
    const doc = new FakeDoc("a", para.repeat(120));
    docs.open(doc);
    const r = rec();

    // 1. invalidate clears cached outline and fires onInvalidate.
    const invalidations: number[] = [];
    docs.onInvalidate(() => invalidations.push(1));
    const o1 = await r.outline(mdFormat);
    expect(o1).toBeDefined();
    docs.invalidate();
    expect(invalidations).toEqual([1]);
    const o2 = await r.outline(mdFormat);
    expect(o2).toBeDefined();
    expect(o2).not.toBe(o1);

    // 2. edit mid-scan aborts the shared scan and returns undefined.
    const midEdit = r.outline(plainFormat);
    doc.edit("short");
    docs.change(doc);
    expect(await midEdit).toBeUndefined();
    const o3 = await r.outline(plainFormat);
    expect(o3?.length).toBe(5);

    // 3. invalidate mid-scan aborts the shared scan and returns undefined.
    doc.edit(para.repeat(120));
    docs.change(doc);
    const midInvalidate = r.outline(mdFormat);
    docs.invalidate();
    expect(await midInvalidate).toBeUndefined();

    // 4. close mid-scan aborts and returns undefined.
    const midClose = r.outline(mdFormat);
    docs.close(doc);
    expect(await midClose).toBeUndefined();

    // 5. dispose drops all records and ignores subsequent events.
    const doc2 = new FakeDoc("b", "hello");
    docs.open(doc2);
    docs.dispose();
    expect(docs.all()).toEqual([]);
    docs.open(new FakeDoc("c", "ignored"));
    expect(docs.all()).toEqual([]);
  });

  it("ignores late events from a previous open of the same URI", () => {
    const { docs, rec } = setup();
    const first = new FakeDoc("a", "one");
    docs.open(first);
    const old = rec();
    docs.close(first);

    const second = new FakeDoc("a", "two");
    docs.open(second);
    expect(rec()).not.toBe(old);
    expect(docs.of(first)).toBeUndefined();
    expect(docs.of(second)).toBe(rec());

    first.edit("stale");
    docs.change(first);
    docs.close(first);
    expect(docs.get("a")).toBe(rec());
    expect(rec().version).toBe(1);
  });

  it("notifies onChange handlers with changes after updating version", () => {
    const { docs } = setup();
    const heard: string[] = [];
    docs.onChange((d, changes) => heard.push(`${d.version}:${changes.length}`));
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("two");
    docs.change(doc, [
      { start: { line: 0, character: 0 }, end: { line: 0, character: 3 }, text: "two" },
    ]);
    expect(heard).toEqual(["2:1"]);
  });

  it("computes visibleLineOffsetRanges, intersectingBlockIndices, and doc.visibleBlocks()", async () => {
    const { docs } = setup();
    const pad = "\n".repeat(45);
    const doc = new FakeDoc("a", `alpha${pad}\nbeta${pad}\ngamma${pad}\ndelta`);
    docs.open(doc);
    const rec = docs.ensure(doc);
    if (!rec) throw new Error("expected record");
    const outline = await rec.outline(mdFormat);
    if (!outline) throw new Error("expected outline");
    expect(outline.blocks.length).toBeGreaterThanOrEqual(4);

    // Explicit offset range touching only block 0.
    const b0 = outline.blocks[0] as (typeof outline.blocks)[number];
    expect(intersectingBlockIndices(outline, [[b0.start, b0.end]])).toEqual([0]);
    // End sitting exactly on nextBlock.start must not pull in nextBlock.
    const b1 = outline.blocks[1] as (typeof outline.blocks)[number];
    expect(intersectingBlockIndices(outline, [[b0.start, b1.start]])).toEqual([0]);
    // Deduplicates and sorts overlapping ranges.
    expect(
      intersectingBlockIndices(outline, [
        [b1.start, b1.end],
        [b0.start, b1.end],
      ]),
    ).toEqual([0, 1]);

    // A margin of 5 lines covers nearby lines without pulling in distant blocks.
    const nearRanges = visibleLineOffsetRanges(rec.source(), [{ start: 0, end: 0 }], 5);
    expect(intersectingBlockIndices(outline, nearRanges)).toEqual([0]);

    docs.look("a", { shown: true, active: true, visible: [{ start: 0, end: 0 }] });
    expect(rec.visibleBlocks(outline, undefined, 5)).toEqual([0]);
  });

  it("ensure() rejects closed docs, keeps newer opens, and clear() keeps the instance reusable", () => {
    const { docs, closed } = setup();
    const closedDoc = Object.assign(new FakeDoc("closed", "gone"), { isClosed: true });
    expect(docs.ensure(closedDoc)).toBeUndefined();
    expect(docs.all()).toEqual([]);

    const first = new FakeDoc("a", "one");
    const rec1 = docs.ensure(first);
    expect(rec1).toBeDefined();
    expect(docs.ensure(first)).toBe(rec1);

    // Newer open replaces `first`; ensure(first) must NOT replace `second`.
    const second = new FakeDoc("a", "two");
    docs.open(second);
    expect(docs.ensure(first)).toBeUndefined();
    expect(docs.of(second)).toBeDefined();

    // clear() drops records and fires onClose, while keeping OpenDocuments reusable.
    docs.clear();
    expect(docs.all()).toEqual([]);
    expect(closed.length).toBe(2);

    const third = new FakeDoc("b", "three");
    const rec3 = docs.ensure(third);
    expect(rec3).toBeDefined();
    expect(docs.get("b")).toBe(rec3);
  });

  it("promotes an in-flight background outline scan when an interactive caller joins it", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      sliceMs: 4.5,
      now: () => clock.now,
      yieldTurn: async () => {},
    });
    const docs = new OpenDocuments<FakeDoc>({
      log: () => {},
      source: (d) => {
        const base = d.toSource();
        return {
          ...base,
          text: (from, to) => {
            log.push(`scan:${d.path}`);
            return base.text(from, to);
          },
        };
      },
      scheduler,
    });

    // Queue a background blocker task first, then a background outline scan behind it.
    const blocker = scheduler.run(
      (function* () {
        for (let i = 0; i < 3; i++) {
          log.push(`blocker:${i}`);
          clock.now += 1;
          yield;
        }
        return "done";
      })(),
      { priority: "background" },
    );

    const doc = new FakeDoc("promoted", "alpha\n\nbeta\n\ngamma");
    const rec = docs.ensure(doc);
    if (!rec) throw new Error("expected record");
    const bgOutline = rec.outline(mdFormat, undefined, "background");
    const fgOutline = rec.outline(mdFormat, undefined, "interactive");

    const [b, oBg, oFg] = await Promise.all([blocker, bgOutline, fgOutline]);
    expect(b).toBe("done");
    expect(oBg).toBeDefined();
    expect(oFg).toBe(oBg);
    // Promoting the outline scan must run it ahead of the queued background blocker.
    expect(log.indexOf("scan:promoted")).toBeLessThan(log.indexOf("blocker:0"));
  });

  it("shares one SliceScheduler across outline() and readBlock()", async () => {
    const scheduler = new SliceScheduler({ yieldTurn: async () => {} });
    const docs = new OpenDocuments<FakeDoc>({
      log: () => {},
      source: (d) => d.toSource(),
      scheduler,
    });
    expect(docs.scheduler).toBe(scheduler);
    const doc = new FakeDoc("a", "alpha\n\nbeta\n\ngamma");
    const rec = docs.ensure(doc);
    if (!rec) throw new Error("expected record");
    const outline = await rec.outline(mdFormat, undefined, "interactive");
    if (!outline) throw new Error("expected outline");
    const reading = await rec.readBlock(outline, 1, { checkAnyway: false, priority: "background" });
    expect(reading).toBeDefined();
    expect(reading?.skipped).toBeUndefined();
  });
});
