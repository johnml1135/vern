import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import { createLanguageHost } from "./language-host.ts";

const index = (
  ws = [
    { id: "id", kind: "vern", isDefault: true },
    { id: "en", kind: "analysis", isDefault: true },
  ],
) => ({ ws: () => ws }) as unknown as ProjectIndex;

function folder(map: object): string {
  const dir = mkdtempSync(join(tmpdir(), "vern-lh-"));
  mkdirSync(join(dir, ".pangloss"));
  writeFileSync(
    join(dir, ".pangloss", "pangloss.config.json"),
    JSON.stringify({ version: 1, languageMap: map }),
  );
  return dir;
}
const empty = () => mkdtempSync(join(tmpdir(), "vern-user-"));
const none = { languages: undefined };

describe("LanguageHost", () => {
  it("resolves config per owning workspace folder, not the first folder's", async () => {
    const a = folder({ docs: ["fr"] });
    const b = folder({ docs: ["sw"], "docs/x": ["de"] });
    const host = createLanguageHost({ index, folders: () => [a, b], userRoot: empty() });
    const r = (p: string) => host.resolve({ path: p, text: "" }, none);
    expect(await r(join(a, "docs", "f.txt"))).toEqual({ languages: ["fr"], source: "folder" });
    expect(await r(join(b, "docs", "f.txt"))).toEqual({ languages: ["sw"], source: "folder" });
    expect(await r(join(b, "docs", "x", "f.txt"))).toEqual({ languages: ["de"], source: "folder" });
    // Not in either folder: no map applies, so the project default.
    expect(await r(join(tmpdir(), "docs", "f.txt"))).toEqual({
      languages: ["id"],
      source: "default",
    });
  });

  it("is undefined without a project vernacular writing system", async () => {
    const host = createLanguageHost({
      index: () => index([{ id: "en", kind: "analysis", isDefault: true }]),
      folders: () => [],
      userRoot: empty(),
    });
    expect(await host.sourcesResolver()).toBeUndefined();
  });

  it("an unreadable config file is skipped, not fatal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-lh-"));
    mkdirSync(join(dir, ".pangloss", "pangloss.config.json"), { recursive: true }); // a directory: EISDIR
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    expect(await host.resolve({ path: join(dir, "x.txt"), text: "" }, none)).toEqual({
      languages: ["id"],
      source: "default",
    });
  });

  it("an fwmd file's unmarked text is the project's analysis language", async () => {
    const dir = folder({});
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    expect(await host.resolve({ path: join(dir, "g.fw.md"), text: "x" }, none)).toEqual({
      languages: ["en"],
      source: "file",
    });
  });
});
