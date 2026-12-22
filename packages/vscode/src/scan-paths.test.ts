import { describe, expect, it } from "vitest";
import { isScannedPath } from "./scan-paths.ts";

describe("isScannedPath", () => {
  it("takes searchable files and ignores excluded folders and other file types", () => {
    expect(isScannedPath("texts/a.md")).toBe(true);
    expect(isScannedPath("src\\deep\\a.md")).toBe(true);
    expect(isScannedPath("node_modules/pkg/readme.md")).toBe(false);
    expect(isScannedPath(".git/COMMIT_EDITMSG")).toBe(false);
    expect(isScannedPath("out/build/a.md")).toBe(false);
    expect(isScannedPath("pic.png")).toBe(false);
    expect(isScannedPath("notes.json")).toBe(true);
    expect(isScannedPath("guide-working-copies/phonology.fw.md.json")).toBe(false);
  });
  it("takes a folder by its name alone, unless excluded", () => {
    expect(isScannedPath("texts", true)).toBe(true);
    expect(isScannedPath("pkg/node_modules", true)).toBe(false);
  });

  it("never reads vern's own files or the editor's settings (vern#565)", () => {
    expect(isScannedPath(".pangloss/roots.ta.json")).toBe(false);
    expect(isScannedPath("sub\\.pangloss\\notes.txt")).toBe(false);
    expect(isScannedPath(".pangloss", true)).toBe(false);
    expect(isScannedPath(".vscode/settings.json")).toBe(false);
  });
});
