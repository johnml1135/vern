import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalize } from "@vern/fwmd";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OUTSIDE_NOTE, pictureMarkup, pictureRef, resolvePicture } from "./picture-path.ts";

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

describe("insert picture: the text written for a picked file", () => {
  const pick = (file: string) => pictureRef(file, guideDir, [ws]);
  it("writes the path relative to the Guide's folder, with the file name as the alt text", async () => {
    const a = await pick(join(guideDir, "hut.png"));
    expect(a).toEqual({ ok: true, path: "hut.png", alt: "hut" });
    const b = await pick(join(ws, "shared", "river.png"));
    expect(b).toEqual({ ok: true, path: "../shared/river.png", alt: "river" });
    if (a.ok) expect(pictureMarkup(a.path, a.alt)).toBe("![hut](hut.png)");
    if (b.ok) expect(pictureMarkup(b.path, "The river")).toBe("![The river](../shared/river.png)");
  });
  it("refuses what a drawn picture would be refused: outside the workspace, or a symlink out of it", async () => {
    expect(await pick(join(outside, "secret.png"))).toEqual({ ok: false, note: OUTSIDE_NOTE });
    expect(await pick(join(guideDir, "link.png"))).toEqual({ ok: false, note: OUTSIDE_NOTE });
  });
  it("refuses a file that is not a picture, and never touches the file", async () => {
    writeFileSync(join(guideDir, "notes.txt"), "x");
    const r = await pick(join(guideDir, "notes.txt"));
    expect(r.ok).toBe(false);
    expect(readFileSync(join(guideDir, "notes.txt"), "utf8")).toBe("x");
  });
  it("accepts any of the picture extensions in either case", async () => {
    writeFileSync(join(guideDir, "Map.JPG"), "x");
    expect(await pick(join(guideDir, "Map.JPG"))).toEqual({
      ok: true,
      path: "Map.JPG",
      alt: "Map",
    });
  });
  it("puts a path with spaces or parentheses in angle brackets, and escapes the alt text", () => {
    expect(pictureMarkup("my hut (1).png", "a [b] *c*_d_ \\ `e`")).toBe(
      "![a \\[b\\] \\*c\\*\\_d\\_ \\\\ \\`e\\`](<my hut (1).png>)",
    );
    expect(pictureMarkup("a.png", "")).toBe("![](a.png)");
    expect(pictureMarkup("a.png", "two\nlines")).toBe("![two lines](a.png)");
  });
  it("refuses a name with a character a picture path cannot hold", async () => {
    writeFileSync(join(guideDir, "a>b.png"), "x");
    const r = await pick(join(guideDir, "a>b.png"));
    expect(r.ok).toBe(false);
  });
  it("what is written is read back by fwmd and kept by canonicalize: path, caption and all", () => {
    const fm = "---\nfwmd: 1\nanalysis: en\nvernacular: ta\n---\n\n";
    for (const [path, alt] of [
      ["hut.png", "A hut"],
      ["my hut (1) \u00e9.png", "A [hut] *on* a_hill"],
      ["../shared/river.png", ""],
    ] as const) {
      const text = `${fm}First ${pictureMarkup(path, alt)} last.\n`;
      const out = canonicalize(text);
      expect(out).toContain(`](${/[\s()]/.test(path) ? `<${path}>` : path})`);
      expect(out).not.toContain("&#xFFFC;");
      expect(canonicalize(out)).toBe(out);
    }
  });
});
