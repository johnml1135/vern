import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The README pictures are the ones `npm run screenshots` renders (scripts/screenshots.mjs, list in
// scripts/readme-shots.json): none is hand-made, none is missing, and the pipeline takes no picture no README shows.
// Both READMEs are checked: the repository's and the extension's (the Marketplace page).
const root = resolve(import.meta.dirname, "..");
const { dir, shots } = JSON.parse(
  readFileSync(join(root, "scripts/readme-shots.json"), "utf8"),
) as {
  dir: string;
  shots: { name: string; crop: string; mask?: string[] }[];
};
const names = shots.map((s) => s.name);
const picturesOf = (file: string): string[] =>
  [...readFileSync(join(root, file), "utf8").matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)]
    .map((m) => m[1] as string)
    .filter((p) => p.includes(`${dir}/`))
    .map((p) => p.slice(p.indexOf(`${dir}/`) + dir.length + 1, -".png".length));
const READMES = ["README.md", "packages/vscode/README.md"];

describe("README pictures", () => {
  for (const readme of READMES) {
    it(`every picture ${readme} shows from ${dir} is rendered by the pipeline`, () => {
      const shown = picturesOf(readme);
      expect(shown.length).toBeGreaterThan(0);
      for (const n of shown) expect(names, `${readme}: ${n}`).toContain(n);
    });
  }
  it("every picture the pipeline renders is committed, and shown in the repository README", () => {
    const shown = picturesOf("README.md");
    for (const n of names) {
      expect(existsSync(join(root, dir, `${n}.png`)), `${dir}/${n}.png exists`).toBe(true);
      expect(shown, `${n} is in the README`).toContain(n);
    }
  });
  it("every shot has a crop geometry", () => {
    for (const s of shots) expect(s.crop, s.name).toMatch(/^\d+x\d+\+\d+\+\d+$/);
    for (const s of shots)
      for (const m of s.mask ?? []) expect(m, s.name).toMatch(/^\d+x\d+\+\d+\+\d+$/);
  });
  it("the pipeline's test only takes listed pictures", () => {
    const src = readFileSync(
      join(root, "packages/vscode/test/integration/readme-screenshots.test.ts"),
      "utf8",
    );
    const taken = [...src.matchAll(/shoot\("([\w-]+)"/g)].map((m) => m[1]);
    expect([...taken].sort()).toEqual([...names].sort());
  });
});
