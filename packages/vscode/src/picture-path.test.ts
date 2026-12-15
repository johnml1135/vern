import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OUTSIDE_NOTE, resolvePicture } from "./picture-path.ts";

let root: string;
let ws: string;
let guideDir: string;
let outside: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "vern-pic-"));
  ws = join(root, "ws");
  guideDir = join(ws, "guide");
  outside = join(root, "outside");
  mkdirSync(guideDir, { recursive: true });
  mkdirSync(join(ws, "shared"));
  mkdirSync(outside);
  writeFileSync(join(guideDir, "hut.png"), "x");
  writeFileSync(join(ws, "shared", "river.png"), "x");
  writeFileSync(join(outside, "secret.png"), "x");
  symlinkSync(join(outside, "secret.png"), join(guideDir, "link.png"));
  symlinkSync(outside, join(guideDir, "outdir"));
  symlinkSync(join(ws, "shared", "river.png"), join(guideDir, "inlink.png"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const show = (p: string) => resolvePicture(p, guideDir, [ws]);

describe("picture paths", () => {
  it("shows a file next to the Guide", async () => {
    expect(await show("hut.png")).toEqual({ ok: true, file: expect.stringContaining("hut.png") });
  });
  it("shows a `..` that stays inside the workspace", async () => {
    expect((await show("../shared/river.png")).ok).toBe(true);
  });
  it("refuses a `..` that leaves the workspace", async () => {
    expect(await show("../../outside/secret.png")).toEqual({ ok: false, note: OUTSIDE_NOTE });
  });
  it.skipIf(process.platform === "win32")("refuses a symlink that points outside", async () => {
    expect(await show("link.png")).toEqual({ ok: false, note: OUTSIDE_NOTE });
    expect(await show("outdir/secret.png")).toEqual({ ok: false, note: OUTSIDE_NOTE });
  });
  it.skipIf(process.platform === "win32")("shows a symlink that stays inside", async () => {
    expect((await show("inlink.png")).ok).toBe(true);
  });
  it("reads a leading slash from the workspace folder, and refuses a `..` through the slash that leaves it", async () => {
    expect((await show("/shared/river.png")).ok).toBe(true);
    expect(await show(`/${join("..", "outside", "secret.png")}`)).toEqual({
      ok: false,
      note: OUTSIDE_NOTE,
    });
  });
  it("says a missing file is not found", async () => {
    expect(await show("gone.png")).toEqual({ ok: false, note: "Picture not found: gone.png" });
  });
  it("bounds a Guide outside any workspace folder by its own folder", async () => {
    expect((await resolvePicture("hut.png", guideDir, [])).ok).toBe(true);
    expect(await resolvePicture("../shared/river.png", guideDir, [])).toEqual({
      ok: false,
      note: OUTSIDE_NOTE,
    });
  });
});
