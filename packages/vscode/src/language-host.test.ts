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

function folder(map: object, dir = mkdtempSync(join(tmpdir(), "vern-lh-"))): string {
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, ".pangloss"), { recursive: true });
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

  it("nested workspace folders: the innermost owning folder wins", async () => {
    const root = mkdtempSync(join(tmpdir(), "vern-lh-"));
    const outer = folder({ docs: ["fr"], "": ["fr"] }, join(root, "ws"));
    const inner = folder({ "": ["sw"] }, join(root, "ws", "sub"));
    // Order must not matter.
    for (const folders of [
      [outer, inner],
      [inner, outer],
    ]) {
      const host = createLanguageHost({ index, folders: () => folders, userRoot: empty() });
      const r = (p: string) => host.resolve({ path: p, text: "" }, none);
      expect(await r(join(inner, "docs", "f.txt"))).toEqual({
        languages: ["sw"],
        source: "folder",
      });
      expect(await r(join(outer, "docs", "f.txt"))).toEqual({
        languages: ["fr"],
        source: "folder",
      });
    }
  });

  it("a sibling folder sharing a name prefix (/ws vs /ws2) does not own the file", async () => {
    const root = mkdtempSync(join(tmpdir(), "vern-lh-"));
    const ws = folder({ "": ["fr"] }, join(root, "ws"));
    const ws2 = join(root, "ws2");
    mkdirSync(ws2);
    const host = createLanguageHost({ index, folders: () => [ws, ws2], userRoot: empty() });
    const r = (p: string) => host.resolve({ path: p, text: "" }, none);
    expect(await r(join(ws, "a.txt"))).toEqual({ languages: ["fr"], source: "folder" });
    expect(await r(join(ws2, "a.txt"))).toEqual({ languages: ["id"], source: "default" });
  });

  it("a file in a sibling that is not a workspace folder (/ws2 with only /ws open) is outside", async () => {
    const root = mkdtempSync(join(tmpdir(), "vern-lh-"));
    const ws = folder({ "": ["fr"] }, join(root, "ws"));
    const host = createLanguageHost({ index, folders: () => [ws], userRoot: empty() });
    expect(await host.resolve({ path: join(root, "ws2", "a.txt"), text: "" }, none)).toEqual({
      languages: ["id"],
      source: "default",
    });
  });

  it("a languageMap key matches whole path segments only (foo vs foobar)", async () => {
    const dir = folder({ foo: ["fr"] });
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    const r = (p: string) => host.resolve({ path: join(dir, p), text: "" }, none);
    expect(await r(join("foo", "a.txt"))).toEqual({ languages: ["fr"], source: "folder" });
    expect(await r(join("foobar", "a.txt"))).toEqual({ languages: ["id"], source: "default" });
  });

  it("a file outside every workspace folder gets the project default, not a folder's config", async () => {
    const dir = folder({ "": ["fr"] });
    const elsewhere = mkdtempSync(join(tmpdir(), "vern-out-"));
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    expect(await host.resolve({ path: join(elsewhere, "a.txt"), text: "" }, none)).toEqual({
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

  it("an fwmd file's unmarked text is in no language: neither analysis nor the project's default (#316)", async () => {
    const dir = folder({});
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    expect(await host.resolve({ path: join(dir, "g.fw.md"), text: "x" }, none)).toEqual({
      languages: [],
      source: "none",
    });
    // The folder map still applies to it.
    const mapped = folder({ ".": ["fr"] });
    const h2 = createLanguageHost({ index, folders: () => [mapped], userRoot: empty() });
    expect(await h2.resolve({ path: join(mapped, "g.fw.md"), text: "x" }, none)).toEqual({
      languages: ["fr"],
      source: "folder",
    });
  });

  it("keeps the sources until invalidate(), then reads the config again", async () => {
    const dir = folder({ docs: ["fr"] });
    const host = createLanguageHost({ index, folders: () => [dir], userRoot: empty() });
    const r = () => host.resolve({ path: join(dir, "docs", "f.txt"), text: "" }, none);
    expect(await r()).toEqual({ languages: ["fr"], source: "folder" });
    folder({ docs: ["sw"] }, dir);
    expect(await r()).toEqual({ languages: ["fr"], source: "folder" });
    host.invalidate();
    expect(await r()).toEqual({ languages: ["sw"], source: "folder" });
  });

  it("does not keep a failed read", async () => {
    const dir = folder({});
    let fail = true;
    const host = createLanguageHost({
      index,
      folders: () => {
        if (fail) throw new Error("no folders yet");
        return [dir];
      },
      userRoot: empty(),
    });
    await expect(host.sourcesResolver()).rejects.toThrow("no folders yet");
    fail = false;
    expect(await host.sourcesResolver()).toBeTypeOf("function");
  });

  it("gives each file its owning folder's vernacular layer and writing-system fonts", async () => {
    const a = mkdtempSync(join(tmpdir(), "vern-lh-"));
    mkdirSync(join(a, ".pangloss"));
    writeFileSync(
      join(a, ".pangloss", "pangloss.config.json"),
      JSON.stringify({
        version: 1,
        vernacular: { color: "theme", italic: true },
        writingSystems: { ta: { font: "Noto Sans Tamil" }, en: {} },
      }),
    );
    const b = folder({});
    const host = createLanguageHost({ index, folders: () => [a, b], userRoot: empty() });
    expect(await host.vernacularFor({ path: join(a, "x.md"), text: "" })).toEqual({
      appearance: { color: "theme", italic: true },
      fonts: { ta: "Noto Sans Tamil" },
    });
    expect(await host.vernacularFor({ path: join(b, "x.md"), text: "" })).toEqual({
      appearance: {},
      fonts: {},
    });
    expect(
      (await host.vernacularFor({ path: join(tmpdir(), "x.md"), text: "" }))?.appearance,
    ).toEqual({});
  });

  it("changed project file is read again after invalidate", async () => {
    const a = folder({});
    const host = createLanguageHost({ index, folders: () => [a], userRoot: empty() });
    expect((await host.vernacularFor({ path: join(a, "x.md"), text: "" }))?.appearance).toEqual({});
    writeFileSync(
      join(a, ".pangloss", "pangloss.config.json"),
      JSON.stringify({ version: 1, vernacular: { bold: true } }),
    );
    host.invalidate();
    expect((await host.vernacularFor({ path: join(a, "x.md"), text: "" }))?.appearance).toEqual({
      bold: true,
    });
  });
});
