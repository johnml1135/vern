import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { RUN_PREFIX, startRunTmp, sweepStale, tmpBase } from "./test-tmp.mjs";

// The run folder that keeps the tests' temporary folders from piling up (#484).
describe("test-tmp", () => {
  let base: string;
  const keys = ["TMPDIR", "TMP", "TEMP", "VERN_TEST_RUN_TMP"];
  const saved = keys.map((k) => process.env[k]);
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "vern-test-tmp-helper-"));
    delete process.env.VERN_TEST_RUN_TMP;
  });
  const started: ChildProcess[] = [];
  /** A process that starts a run in `base`, prints its folder and then does `then`. */
  async function otherRun(then = "setInterval(() => {}, 1000)") {
    const helper = new URL("./test-tmp.mjs", import.meta.url).href;
    const code = `const { startRunTmp } = await import(${JSON.stringify(helper)});
      console.log(startRunTmp(${JSON.stringify(base)}).dir); ${then};`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    started.push(child);
    const ended = new Promise((done) => child.once("close", (_, signal) => done(signal)));
    const dir = await new Promise<string>((done) =>
      child.stdout?.once("data", (d) => done(String(d).trim())),
    );
    return { child, dir, ended };
  }

  afterEach(() => {
    for (const c of started.splice(0)) c.kill("SIGKILL");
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

  it("puts run folders in the RAM folder when it has room, else the normal one", () => {
    const ram = join(base, "shm");
    const normal = join(base, "tmp");
    mkdirSync(ram);
    expect(tmpBase({ ram, normal, minFree: 1 })).toBe(ram);
    expect(tmpBase({ ram, normal, minFree: Number.MAX_SAFE_INTEGER })).toBe(normal);
    expect(tmpBase({ ram: join(base, "none"), normal, minFree: 1 })).toBe(normal);
    writeFileSync(join(base, "file"), "x");
    expect(tmpBase({ ram: join(base, "file"), normal, minFree: 0 })).toBe(normal);
  });

  it("starts a run where the rule says, and removes it at the end", () => {
    const run = startRunTmp();
    expect(dirname(run.dir)).toBe(realpathSync(tmpBase()));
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

  it("keeps a new folder with no marker yet, and sweeps an old one whose run is gone", () => {
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    // A live run: started by startRunTmp (marker holds this process's pid), then aged as if idle for days.
    const live = startRunTmp(base);
    utimesSync(live.dir, old, old);
    // A dead run: the same marker naming a process that has ended.
    const dead = join(base, `${RUN_PREFIX}dead`);
    mkdirSync(dead);
    const gone = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(join(dead, ".run-owner"), String(gone.pid));
    utimesSync(dead, old, old);
    expect(sweepStale(base)).toBe(1);
    expect(existsSync(live.dir)).toBe(true);
    expect(existsSync(dead)).toBe(false);
    live.finish();
  });

  it("keeps a living run's folder, however old", async () => {
    const other = await otherRun();
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    utimesSync(other.dir, old, old);
    startRunTmp(base).finish();
    expect(existsSync(other.dir)).toBe(true);
  });

  it("removes a killed run's folder when the next run starts", async () => {
    const other = await otherRun();
    other.child.kill("SIGKILL");
    await other.ended;
    expect(existsSync(other.dir)).toBe(true);
    startRunTmp(base).finish();
    expect(existsSync(other.dir)).toBe(false);
  });

  it.skipIf(process.platform !== "linux")("is not fooled by a reused pid", () => {
    const run = startRunTmp(base);
    const [pid, , space] = readFileSync(join(run.dir, ".run-owner"), "utf8").split(" ");
    const gone = join(base, `${RUN_PREFIX}reused`);
    mkdirSync(gone);
    writeFileSync(join(gone, ".run-owner"), `${pid} 1 ${space}`);
    expect(sweepStale(base)).toBe(1);
    expect(existsSync(run.dir)).toBe(true);
    run.finish();
  });

  // Windows has no signals to send.
  it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "removes its own folder on %s, and still ends by it",
    async (signal) => {
      const other = await otherRun();
      other.child.kill(signal);
      expect(await other.ended).toBe(signal);
      expect(existsSync(other.dir)).toBe(false);
    },
  );

  it("removes its own folder when the run throws", async () => {
    const other = await otherRun('throw new Error("boom")');
    await other.ended;
    expect(readdirSync(base)).toEqual([]);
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
