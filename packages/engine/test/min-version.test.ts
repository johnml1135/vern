import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeEngine, versionRefusal } from "../src/index.ts";

// A PanGloss older than the pin is refused once at start (`pangloss_too_old`), whatever the feature that asked.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const dirs: string[] = [];
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function serve(engine: object | undefined, log: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "vern-minver-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
    {
      type: "ready",
      schema: "pangloss.serve",
      schemaVersion: 4,
      loadMs: 1,
      diagnostics: [],
      grammarId: "pg1:aa:bb:0.42.0+0123456789ab",
      configHash: "cc",
      capabilities: ["parse", "check", "suggest", "queryWords", "segment"],
      ...(engine ? { engine } : {}),
    },
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
    minVersion: "0.43.2",
    onLog: (l) => log.push(l),
  });
  engines.push(e);
  return { e, path };
}

describe("versionRefusal", () => {
  it("accepts the minimum and anything later, with or without a suffix", () => {
    for (const v of ["0.43.2", "v0.43.2", "0.43.2+102f76fe1d2a", "0.43.10", "0.44.0-dev", "1.0.0"])
      expect(versionRefusal(v, "0.43.2"), v).toBeUndefined();
  });

  it("refuses an older or unreadable version, naming both versions and the setting", () => {
    for (const v of ["0.43.1", "0.42.9", "0.9.99"]) {
      const m = versionRefusal(v, "0.43.2");
      expect(m, v).toContain(`PanGloss ${v}`);
      expect(m).toContain("0.43.2");
      expect(m).toContain("vern.pangloss.path");
    }
    expect(versionRefusal(undefined, "0.43.2")).toContain("reports no version");
    expect(versionRefusal("dev", "0.43.2")).toContain("reports no version");
  });
});

describe("a PanGloss older than Vern needs", () => {
  it("stops at start with one clear error, and every feature says the same without starting it again", async () => {
    const log: string[] = [];
    const { e, path } = await serve({ version: "0.42.0", build: "pangloss/0.42.0+abc" }, log);
    const r = await e.loadProject(path);
    expect(r).toMatchObject({ ok: false, error: { code: "pangloss_too_old" } });
    expect(!r.ok && r.error.message).toContain("PanGloss 0.42.0 is older than the 0.43.2");
    expect(e.state).toMatchObject({ kind: "error", error: { code: "pangloss_too_old" } });
    const seg = await e.segment({ mode: "words", text: "a-b\n", hyphens: "join" });
    expect(seg).toMatchObject({ ok: false, error: { code: "pangloss_too_old" } });
    expect(await e.check(["a"])).toMatchObject({ ok: false, error: { code: "pangloss_too_old" } });
    expect(log.filter((l) => l.startsWith("serve: start"))).toHaveLength(1);
  });

  it("refuses a serve that reports no version", async () => {
    const { e, path } = await serve(undefined);
    expect(await e.loadProject(path)).toMatchObject({
      ok: false,
      error: { code: "pangloss_too_old" },
    });
  });

  it("starts the pinned version and later ones", async () => {
    for (const version of ["0.43.2", "0.44.0"]) {
      const { e, path } = await serve({ version });
      expect(await e.loadProject(path), version).toEqual({ ok: true, value: undefined });
    }
  });
});
