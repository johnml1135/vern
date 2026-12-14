import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The README's pictures are the ones `npm run screenshots` renders (scripts/screenshots.mjs, list in
// scripts/readme-shots.json): none is hand-made, none is missing, and the pipeline takes no picture the README lacks.
const root = resolve(import.meta.dirname, "..");
const { dir, shots } = JSON.parse(
  readFileSync(join(root, "scripts/readme-shots.json"), "utf8"),
) as {
  dir: string;
  shots: string[];
};
const readme = readFileSync(join(root, "README.md"), "utf8");
const referenced = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)]
  .map((m) => m[1] as string)
  .filter((p) => p.startsWith(`${dir}/`));

describe("README pictures", () => {
  it("every picture under docs/images the README shows is rendered by the pipeline", () => {
    expect(referenced.length).toBeGreaterThan(0);
    for (const p of referenced) expect(shots, p).toContain(p.slice(dir.length + 1, -".png".length));
  });
  it("every picture the pipeline renders is committed and shown in the README", () => {
    for (const s of shots) {
      expect(existsSync(join(root, dir, `${s}.png`)), `${dir}/${s}.png exists`).toBe(true);
      expect(referenced, `${s} is in the README`).toContain(`${dir}/${s}.png`);
    }
  });
  it("the pipeline's test only takes listed pictures", () => {
    const src = readFileSync(
      join(root, "packages/vscode/test/integration/readme-screenshots.test.ts"),
      "utf8",
    );
    const taken = [...src.matchAll(/shoot\("([\w-]+)"/g)].map((m) => m[1]);
    expect([...taken].sort()).toEqual([...shots].sort());
  });
});
