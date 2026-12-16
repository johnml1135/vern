import { check } from "markdown-it-fwmd/check";
import { describe, expect, it } from "vitest";
import { type CheckWorkerLike, StandardChecker } from "./fwmd-standard-check.ts";
import { type CheckReply, type CheckRequest, newFindings } from "./fwmd-standard-findings.ts";

/** A worker that answers when told to, with what the real one answers. */
class FakeWorker implements CheckWorkerLike {
  handlers: Record<string, (x: never) => void> = {};
  pending: CheckRequest[] = [];
  terminated = false;
  postMessage(m: CheckRequest) {
    this.pending.push(m);
  }
  on(event: string, fn: (x: never) => void) {
    this.handlers[event] = fn;
    return this;
  }
  terminate() {
    this.terminated = true;
  }
  answer(m: CheckRequest) {
    const all = check(m.text);
    const reply: CheckReply = { id: m.id, ok: true, findings: newFindings(all), total: all.length };
    (this.handlers.message as (r: CheckReply) => void)(reply);
  }
}

const BAD = "---\nfwmd: 1\nwriting-systems:\n  tam:\n    keyboard: tamil99\n---\n\nx\n";

describe("StandardChecker", () => {
  it("answers with the findings vern does not report", async () => {
    const made: FakeWorker[] = [];
    const c = new StandardChecker(() => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    const run = c.check(BAD);
    made[0]?.answer(made[0].pending[0] as CheckRequest);
    const r = await run;
    expect(r?.findings.map((f) => f.code)).toEqual(["fwmd.ws.bad-keyboard"]);
    expect(r?.findings[0]?.line).toBe(5);
    expect(r?.total).toBeGreaterThanOrEqual(1);
  });

  it("ends the run in progress when a newer text arrives: the old worker is stopped", async () => {
    const made: FakeWorker[] = [];
    const c = new StandardChecker(() => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    const first = c.check("one\n");
    const second = c.check(BAD);
    expect(await first).toBeUndefined();
    expect(made[0]?.terminated).toBe(true);
    expect(made).toHaveLength(2);
    made[1]?.answer(made[1].pending[0] as CheckRequest);
    expect((await second)?.findings).toHaveLength(1);
    expect(c.workers).toBe(2);
  });

  it("is not ended by the exit of the worker it stopped (the real worker's exit arrives after the new run starts)", async () => {
    const made: FakeWorker[] = [];
    const c = new StandardChecker(() => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    const first = c.check("one\n");
    const second = c.check(BAD);
    (made[0]?.handlers.exit as ((code: number) => void) | undefined)?.(1);
    expect(await first).toBeUndefined();
    made[1]?.answer(made[1].pending[0] as CheckRequest);
    expect((await second)?.findings).toHaveLength(1);
  });

  it("gives nothing for an aborted signal and for a crash, and says why", async () => {
    const made: FakeWorker[] = [];
    const c = new StandardChecker(() => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    const ac = new AbortController();
    const run = c.check("x\n", ac.signal);
    ac.abort();
    expect(await run).toBeUndefined();
    const crash = c.check("y\n");
    const onError = made[1]?.handlers.error as ((e: Error) => void) | undefined;
    onError?.(new Error("boom"));
    expect(await crash).toBeUndefined();
    expect(c.failures).toEqual(["boom"]);
    expect(await c.check("z\n", ac.signal)).toBeUndefined();
  });
});
