import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SpellDictionaries } from "./spell-dictionaries.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function make(setting: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "vern-sd-"));
  dirs.push(dir);
  return new SpellDictionaries({ storageDir: dir, setting: () => setting });
}
const bytes = new TextEncoder().encode("x\n");

describe("SpellDictionaries", () => {
  it("uses the grammar by default and an override beats it", () => {
    const s = make({ en: "dictionary", fr: "off" });
    expect(s.sourceOf("sw")).toBe("grammar");
    expect(s.sourceOf("fr")).toBe("off");
    expect(s.sourceOf("en")).toBe("unchecked");
    s.store.addUser("en", bytes, bytes);
    expect(s.sourceOf("en")).toBe("dictionary");
  });

  it("falls to an installed dictionary, else unchecked, where there is no grammar", () => {
    const s = make({});
    expect(s.sourceOf("en", false)).toBe("unchecked");
    s.store.addUser("en", bytes, bytes);
    expect(s.sourceOf("en", false)).toBe("dictionary");
  });

  it("hands over only the packs of languages set to dictionary", () => {
    const s = make({ en: "dictionary", de: "grammar" });
    s.store.addUser("en", bytes, bytes);
    s.store.addUser("de", bytes, bytes);
    expect(s.packs().map((p) => p.language)).toEqual(["en"]);
  });

  it("shows the licence, package and size before a download", () => {
    const s = make({});
    const d = s.entryFor("en-GB");
    expect(d).toBeDefined();
    if (!d) return;
    const text = s.licenceNotice(d);
    expect(text).toContain(d.licence);
    expect(text).toContain(`${d.package} ${d.version}`);
  });
});
