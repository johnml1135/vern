import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { RUN_PREFIX, startRunTmp, sweepStale } from "./test-tmp.mjs";

// The run folder that keeps the tests' temporary folders from piling up (#484).
describe("test-tmp", () => {
  let base: string;
  const keys = ["TMPDIR", "TMP", "TEMP", "VERN_TEST_RUN_TMP"];
  const saved = keys.map((k) => process.env[k]);
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "vern-test-tmp-helper-"));
    delete process.env.VERN_TEST_RUN_TMP;
  });
  afterEach(() => {
    keys.forEach((k, i) => {
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
    });
    rmSync(base, { recursive: true, force: true });
  });

  it("makes a run folder that TMPDIR points at, and removes it at the end", () => {
    const run = startRunTmp(base);
    expect(run.dir.includes(RUN_PREFIX)).toBe(true);
    expect(process.env.TMPDIR).toBe(run.dir);
    expect(process.env.TEMP).toBe(run.dir);
    writeFileSync(join(run.dir, "leftover.txt"), "x");
    run.finish();
    expect(existsSync(run.dir)).toBe(false);
  });

  it("removes a stale run folder and keeps a fresh one from another run", () => {
    const stale = join(base, `${RUN_PREFIX}stale`);
    const fresh = join(base, `${RUN_PREFIX}fresh`);
    const other = join(base, "vern-other-old");
    for (const d of [stale, fresh, other]) mkdirSync(d);
    const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    utimesSync(stale, old, old);
    utimesSync(other, old, old);
    expect(sweepStale(base)).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it("does not follow a symlink: the target survives", () => {
    const target = join(base, "target");
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "keep");
    const run = startRunTmp(base);
    symlinkSync(target, join(run.dir, "link"), "dir");
    run.finish();
    expect(existsSync(run.dir)).toBe(false);
    expect(existsSync(join(target, "keep.txt"))).toBe(true);
  });
});
