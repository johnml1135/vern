import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { describe, expect, it } from "vitest";

// packages/ui must stay host-agnostic (issue #16). The Biome override bans Node built-ins by
// bare name; this fails when a Node version adds one the list does not name.
describe("biome.json packages/ui restricted imports", () => {
  const config = JSON.parse(readFileSync(new URL("../biome.json", import.meta.url), "utf8"));
  const override = config.overrides.find((o: { includes: string[] }) =>
    o.includes.includes("packages/ui/**"),
  );
  const options = override.linter.rules.style.noRestrictedImports.options;

  it("bans vscode and every node: import", () => {
    expect(Object.keys(options.paths)).toContain("vscode");
    expect(options.patterns[0].group).toContain("node:*");
  });

  it("bans every Node built-in, bare and subpath", () => {
    const banned = new Set(Object.keys(options.paths));
    const missing = builtinModules.filter((m) => !m.startsWith("node:") && !banned.has(m));
    expect(missing).toEqual([]);
  });
});
