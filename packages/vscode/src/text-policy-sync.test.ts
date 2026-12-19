import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, TextPolicyError, textPolicyPath } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { syncTextPolicy, writeNonWordRule } from "./text-policy-sync.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "vern-policy-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const doc = (rules: string, language = "swh") =>
  `format = "pangloss-text-policy/v1"\nlanguage = "${language}"\n\n[non_word_rules]\n${rules}`;

async function loaded(held?: string[]): Promise<FakeEngine> {
  const e = new FakeEngine({ known: [], analyses: {}, ...(held ? { heldLanguages: held } : {}) });
  await e.loadProject("/p");
  return e;
}

describe("writeNonWordRule", () => {
  it("makes the file with only the format, the language and the key, then removes it when the key goes", async () => {
    const root = tmp();
    expect(await writeNonWordRule(root, "swh", "urls", true)).toBe("written");
    expect(readFileSync(textPolicyPath(root, "swh"), "utf8")).toBe(doc("urls = true\n"));
    expect(await writeNonWordRule(root, "swh", "urls", true)).toBe("unchanged");
    expect(await writeNonWordRule(root, "swh", "urls", undefined)).toBe("removed");
    expect(existsSync(textPolicyPath(root, "swh"))).toBe(false);
    expect(await writeNonWordRule(root, "swh", "urls", undefined)).toBe("unchanged");
  });

  it("keeps comments and other keys of a hand-written file, and refuses one it cannot rewrite", async () => {
    const root = tmp();
    const path = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"));
    const text = `# mine\n${doc("# web\nurls = false  # off for now\n")}\n[segmentation]\njoiners = ["'"]\n`;
    writeFileSync(path, text);
    await writeNonWordRule(root, "swh", "urls", true);
    await writeNonWordRule(root, "swh", "emails", true);
    expect(readFileSync(path, "utf8")).toBe(
      `# mine\n${doc("# web\nurls = true  # off for now\nemails = true\n")}\n[segmentation]\njoiners = ["'"]\n`,
    );
    writeFileSync(path, "this is not toml = =");
    await expect(writeNonWordRule(root, "swh", "urls", true)).rejects.toBeInstanceOf(
      TextPolicyError,
    );
    expect(readFileSync(path, "utf8")).toBe("this is not toml = =");
  });
});

describe("syncTextPolicy", () => {
  it("sends each file and clears when none is left; an unchanged file is no change", async () => {
    const e = await loaded();
    const log: string[] = [];
    const set = { mode: "set", document: doc("urls = true\n") } as const;
    expect(await syncTextPolicy(e, [set], (l) => log.push(l))).toBe(true);
    const first = await e.textPolicy({});
    expect(first.ok && first.value.policy.nonWordRules.urls).toBe(true);
    const again = await e.textPolicy(set);
    expect(again.ok && again.value.changed).toBe(false);
    await syncTextPolicy(e, [], (l) => log.push(l));
    const cleared = await e.textPolicy({});
    expect(cleared.ok && cleared.value.hasWorkspaceOverride).toBe(false);
    expect(log).toEqual([]);
  });

  it("logs a file for another language and goes on with the next, so one language never blocks another", async () => {
    const e = await loaded(["swh"]);
    const log: string[] = [];
    await syncTextPolicy(
      e,
      [
        { mode: "set", document: doc("emails = true\n", "xx") },
        { mode: "set", document: doc("urls = true\n", "swh") },
      ],
      (l) => log.push(l),
      "p1",
    );
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("(language)");
    expect(log[0]).toContain("p1");
    const got = await e.textPolicy({});
    expect(got.ok && got.value.policy.nonWordRules).toMatchObject({ urls: true, emails: false });
  });

  it("says false for an engine without textPolicy and for a PanGloss that lacks the op", async () => {
    const noOp = new FakeEngine({ known: [], analyses: {}, noTextPolicy: true });
    await noOp.loadProject("/p");
    expect(await syncTextPolicy(noOp, [{ mode: "clear" }], () => {})).toBe(false);
    const bare = { ...(await loaded()), textPolicy: undefined } as unknown as FakeEngine;
    expect(await syncTextPolicy(bare, [], () => {})).toBe(false);
  });
});
