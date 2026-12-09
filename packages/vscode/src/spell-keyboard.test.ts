import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureKmp } from "../../engine/test/keyboard/make-kmp.ts";
import { SpellKeyboard } from "./spell-keyboard.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const make = (setting?: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "vern-spell-kbd-"));
  dirs.push(dir);
  const log: string[] = [];
  return {
    log,
    kb: new SpellKeyboard({ storageDir: dir, setting: () => setting, log: (l) => log.push(l) }),
  };
};

describe("SpellKeyboard", () => {
  it("labels the resolved keyboard", () => {
    const { kb } = make();
    expect(kb.label("fr").text).toContain("French");
    expect(kb.label("sw").tooltip).toContain("default");
  });

  it("imports a .kmp and uses it through a keyman: setting", () => {
    const { kb, log } = make({ sw: "keyman:test_az" });
    expect(kb.costTable("p", "sw").source).toBe("cldr:en-t-k0-windows"); // not imported yet: skipped, with a log line
    expect(log.join()).toContain("not imported");
    expect(kb.importKmp(fixtureKmp())).toEqual({ id: "keyman:test_az", name: "Test AZ" });
    const t = kb.costTable("p", "sw");
    expect(t.source).toBe("keyman:test_az@1.2");
    expect(t.sub.a?.z).toBe(0.5);
  });
});
