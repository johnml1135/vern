import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type Located,
  type PanGlossError,
  PanGlossLocator,
  parseVersion,
  readPanglossVersion,
} from "./pangloss-locator.ts";

const script = (body: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "vern-loc-")), "pangloss");
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
};
const reasonOf = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(Error);
  return (e as PanGlossError).reason;
};

describe("readPanglossVersion", () => {
  it("reads the version the binary prints", async () => {
    expect(await readPanglossVersion(script('echo "pangloss 0.39.29"'))).toBe("0.39.29");
    expect(parseVersion("pangloss 1.2.3-rc.1\r\nmore")).toBe("1.2.3-rc.1");
  });
  it("accepts a build suffix and returns the semver", () => {
    expect(parseVersion("pangloss 0.39.29 (abc)\n")).toBe("0.39.29");
    expect(parseVersion("pangloss 0.39.29+abc\n")).toBe("0.39.29");
    expect(parseVersion("pangloss 0.39.29-rc.1+abc def\n")).toBe("0.39.29-rc.1");
  });
  it("still rejects garbage", () => {
    for (const bad of [
      "",
      "hello",
      "pangloss",
      "pangloss x.y",
      "pangloss 1.2",
      "other 1.2.3",
      "pangloss 1.2.3x",
    ])
      expect(parseVersion(bad)).toBeUndefined();
  });
  it("rejects output that is not a PanGloss version", async () => {
    const p = script('echo "hello world"');
    expect(await reasonOf(readPanglossVersion(p))).toBe("version-unreadable");
    expect(await reasonOf(readPanglossVersion(script("exit 0")))).toBe("version-unreadable");
  });
  it("rejects a binary that is missing or fails", async () => {
    expect(await reasonOf(readPanglossVersion("/no/such/pangloss"))).toBe("version-unreadable");
    expect(await reasonOf(readPanglossVersion(script("exit 3")))).toBe("version-unreadable");
  });
});

describe("PanGlossLocator", () => {
  const ready = (path: string): Located => ({ kind: "ready", path, source: "downloaded" });

  it("shares one resolution between concurrent callers and runs another after it ends", async () => {
    const bin = script('echo "pangloss 0.1.0"');
    let finish: (l: Located) => void = () => {};
    const resolve = vi.fn(() => new Promise<Located>((r) => (finish = r)));
    const loc = new PanGlossLocator({ resolve });
    const a = loc.get();
    const b = loc.get();
    const c = loc.resolution();
    expect(resolve).toHaveBeenCalledTimes(1);
    finish(ready(bin));
    expect(await a).toEqual({ path: bin, version: "0.1.0", source: "downloaded" });
    expect(await b).toEqual(await a);
    await c;
    resolve.mockImplementationOnce(() => Promise.resolve(ready(bin)));
    await loc.get();
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("does not hand a caller after a setting change the resolution that read the old setting", async () => {
    const old = script('echo "pangloss 1.0.0"');
    const fresh = script('echo "pangloss 2.0.0"');
    let finishOld: (l: Located) => void = () => {};
    const resolve = vi
      .fn<() => Promise<Located>>()
      .mockImplementationOnce(() => new Promise<Located>((r) => (finishOld = r)))
      .mockImplementationOnce(async () => ready(fresh));
    const loc = new PanGlossLocator({ resolve });
    const first = loc.get();
    loc.settingChanged();
    expect((await loc.get()).version).toBe("2.0.0");
    finishOld(ready(old));
    expect((await first).version).toBe("1.0.0");
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("a resolution dropped by a setting change does not move the last path, so the event fires once", async () => {
    const a = script('echo "pangloss 1.0.0"');
    const b = script('echo "pangloss 2.0.0"');
    const finish: Array<(l: Located) => void> = [];
    const onChange = vi.fn();
    const loc = new PanGlossLocator({
      resolve: () => new Promise<Located>((r) => finish.push(r)),
      onChange,
    });
    const old = loc.resolution();
    loc.settingChanged(); // fires once
    const fresh = loc.resolution();
    finish[1]?.(ready(b));
    await fresh;
    finish[0]?.(ready(a)); // late, stale
    await old;
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("reads the version once per binary", async () => {
    const bin = script("echo x");
    const runVersion = vi.fn(async () => "pangloss 9.9.9\n");
    const loc = new PanGlossLocator({ resolve: async () => ready(bin), runVersion });
    await loc.get();
    await loc.get();
    expect(runVersion).toHaveBeenCalledTimes(1);
  });

  it("rejects with the reason of each failure", async () => {
    const cases: [Located, string][] = [
      [{ kind: "unsupported", platform: "x", arch: "y", message: "no build" }, "unsupported"],
      [{ kind: "failed", reason: "download", message: "offline" }, "download"],
      [{ kind: "failed", reason: "hash-mismatch", message: "bad" }, "hash-mismatch"],
      [{ kind: "failed", reason: "write", message: "ro" }, "write"],
      [{ kind: "cancelled", message: "stopped" }, "cancelled"],
    ];
    for (const [r, reason] of cases) {
      const loc = new PanGlossLocator({ resolve: async () => r });
      const e = await loc.get().catch((x: unknown) => x);
      expect((e as PanGlossError).reason).toBe(reason);
      expect((e as Error).message).toBe(r.kind === "ready" ? "" : r.message);
    }
    const missing = new PanGlossLocator({ resolve: async () => ready("/no/such/pangloss") });
    expect(await reasonOf(missing.get())).toBe("version-unreadable");
  });

  it("fires when a resolution replaces the path, and once for a setting change", async () => {
    const a = script('echo "pangloss 1.0.0"');
    const b = script('echo "pangloss 2.0.0"');
    let next = a;
    const onChange = vi.fn();
    const loc = new PanGlossLocator({ resolve: async () => ready(next), onChange });
    await loc.get();
    await loc.get();
    expect(onChange).not.toHaveBeenCalled();
    loc.settingChanged();
    next = b;
    expect((await loc.get()).version).toBe("2.0.0");
    expect(onChange).toHaveBeenCalledTimes(1);
    next = a;
    await loc.get();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
