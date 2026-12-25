import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeEngine, TextPolicyError, textPolicyPath } from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPolicySync,
  type Refusal,
  restorePolicyFile,
  syncTextPolicy,
  writePolicyPatch,
} from "./text-policy-sync.ts";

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

describe("writePolicyPatch", () => {
  it("delegates to patchTextPolicy, omits document when missing, omits language when present, and removes bare files", async () => {
    const root = tmp();
    const e = await loaded(["swh"]);
    const seen: unknown[] = [];
    const patch = (req: Parameters<FakeEngine["patchTextPolicy"]>[0]) => {
      seen.push(req);
      return e.patchTextPolicy(req);
    };
    const path = textPolicyPath(root, "swh");
    expect(
      (
        await writePolicyPatch(
          root,
          "swh",
          [{ op: "setNonWordRule", key: "urls", value: true }],
          patch,
        )
      ).result,
    ).toBe("written");
    expect(seen[0]).toEqual({
      language: "swh",
      edits: [{ op: "setNonWordRule", key: "urls", value: true }],
    });
    expect(readFileSync(path, "utf8")).toBe(doc("urls = true\n"));
    expect(
      (
        await writePolicyPatch(
          root,
          "swh",
          [{ op: "setNonWordRule", key: "urls", value: true }],
          patch,
        )
      ).result,
    ).toBe("unchanged");
    expect(seen[1]).toEqual({
      document: doc("urls = true\n"),
      edits: [{ op: "setNonWordRule", key: "urls", value: true }],
    });
    expect(
      (
        await writePolicyPatch(
          root,
          "swh",
          [{ op: "setNonWordRule", key: "urls", value: null }],
          patch,
        )
      ).result,
    ).toBe("removed");
    expect(existsSync(path)).toBe(false);
    expect(
      (
        await writePolicyPatch(
          root,
          "swh",
          [{ op: "setNonWordRule", key: "urls", value: null }],
          patch,
        )
      ).result,
    ).toBe("unchanged");
  });

  it("keeps comments, BOM, CRLF, and other keys, and refuses invalid TOML with TextPolicyError", async () => {
    const root = tmp();
    const e = await loaded(["swh"]);
    const patch = (req: Parameters<FakeEngine["patchTextPolicy"]>[0]) => e.patchTextPolicy(req);
    const path = textPolicyPath(root, "swh");
    mkdirSync(join(root, ".pangloss"));
    const text = `\uFEFF# mine\r\n${doc("# web\nurls = false  # off for now\n").replaceAll("\n", "\r\n")}\r\n[segmentation]\r\njoiners = ["'"]\r\n`;
    writeFileSync(path, text);
    await writePolicyPatch(
      root,
      "swh",
      [{ op: "setNonWordRule", key: "urls", value: true }],
      patch,
    );
    await writePolicyPatch(
      root,
      "swh",
      [{ op: "setNonWordRule", key: "emails", value: true }],
      patch,
    );
    expect(readFileSync(path, "utf8")).toBe(
      `\uFEFF# mine\r\n${doc("# web\nurls = true  # off for now\nemails = true\n").replaceAll("\n", "\r\n")}\r\n[segmentation]\r\njoiners = ["'"]\r\n`,
    );
    writeFileSync(path, "this is not toml = =");
    await expect(
      writePolicyPatch(root, "swh", [{ op: "setNonWordRule", key: "urls", value: true }], patch),
    ).rejects.toBeInstanceOf(TextPolicyError);
    expect(readFileSync(path, "utf8")).toBe("this is not toml = =");
  });

  it("surfaces non-bad_request patch failures as plain Error without modifying disk", async () => {
    const root = tmp();
    await expect(
      writePolicyPatch(
        root,
        "swh",
        [{ op: "setNonWordRule", key: "urls", value: true }],
        async () => ({
          ok: false,
          error: { code: "unavailable", message: "No PanGloss engine is available." },
        }),
      ),
    ).rejects.toThrow("No PanGloss engine is available.");
    expect(existsSync(textPolicyPath(root, "swh"))).toBe(false);
  });

  it("refuses a malformed reply lacking patchedDocument when removed is false, keeping the existing file", async () => {
    const root = tmp();
    mkdirSync(join(root, ".pangloss"));
    const path = textPolicyPath(root, "swh");
    const initial = doc("urls = true\n");
    writeFileSync(path, initial);
    await expect(
      writePolicyPatch(
        root,
        "swh",
        [{ op: "setNonWordRule", key: "urls", value: false }],
        async () => ({
          ok: true,
          value: {
            changed: false,
            documentChanged: true,
            removed: false,
          } as never,
        }),
      ),
    ).rejects.toThrow("no patchedDocument");
    expect(readFileSync(path, "utf8")).toBe(initial);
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
    // Said once when the policy changed, never for a repeat.
    expect(log).toEqual([
      "Vern text policy: the project now holds the workspace text policy.",
      "Vern text policy: the project no longer has a workspace text policy.",
    ]);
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
    const refusals = log.filter((l) => l.includes("did not take"));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("(language)");
    expect(refusals[0]).toContain("p1");
    const got = await e.textPolicy({});
    expect(got.ok && got.value.policy.nonWordRules).toMatchObject({ urls: true, emails: false });
  });

  it("clears a layer left by a file that was deleted when only a refused file for another language remains", async () => {
    const e = await loaded(["xx"]);
    const log: string[] = [];
    const xx = { mode: "set", document: doc("urls = true\n", "xx") } as const;
    const yy = { mode: "set", document: doc("emails = true\n", "yy") } as const;
    await syncTextPolicy(e, [yy, xx], (l) => log.push(l));
    const both = await e.textPolicy({});
    expect(both.ok && both.value.policy.nonWordRules.urls).toBe(true);
    // The xx file is deleted; yy (refused) remains.
    await syncTextPolicy(e, [yy], (l) => log.push(l));
    const after = await e.textPolicy({});
    expect(after.ok && after.value.hasWorkspaceOverride).toBe(false);
    expect(after.ok && after.value.policy.nonWordRules.urls).toBe(false);
  });

  it("says false for an engine without textPolicy and for a PanGloss that lacks the op", async () => {
    const noOp = new FakeEngine({ known: [], analyses: {}, noTextPolicy: true });
    await noOp.loadProject("/p");
    expect(await syncTextPolicy(noOp, [{ mode: "clear" }], () => {})).toBe(false);
    const bare = { ...(await loaded()), textPolicy: undefined } as unknown as FakeEngine;
    expect(await syncTextPolicy(bare, [], () => {})).toBe(false);
  });
});

describe("createPolicySync", () => {
  it("asks for each project's files with that project's own tags and default tag", async () => {
    const a = await loaded();
    const b = await loaded();
    const asked: [readonly string[], string | undefined][] = [];
    const sync = createPolicySync({
      engines: () => [
        { project: "a", engine: a, vernacular: ["swh"], defaultTag: "swh" },
        { project: "b", engine: b, vernacular: ["tam", "ta"], defaultTag: "ta" },
      ],
      requestsFor: (tags, def) => {
        asked.push([tags, def]);
        return [];
      },
      log: () => {},
    });
    await sync();
    expect(asked).toEqual([
      [["swh"], "swh"],
      [["tam", "ta"], "ta"],
    ]);
  });

  it("serialises one project's syncs and runs once more for the calls that came meanwhile", async () => {
    const e = await loaded();
    let release: () => void = () => {};
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    const original = e.textPolicy.bind(e);
    let inFlight = 0;
    let maxInFlight = 0;
    let first = true;
    e.textPolicy = (async (req) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (first) {
        first = false;
        await gate;
      }
      const r = await original(req);
      inFlight--;
      return r;
    }) as typeof e.textPolicy;
    const reads = vi.fn(() => [{ mode: "set", document: doc("urls = true\n") } as const]);
    const sync = createPolicySync({
      engines: () => [{ project: "a", engine: e, vernacular: ["swh"], defaultTag: "swh" }],
      requestsFor: reads,
      log: () => {},
    });
    const one = sync();
    const two = sync();
    const three = sync();
    release();
    await Promise.all([one, two, three]);
    // The first run, plus one more run for the two that arrived while it ran (not three).
    expect(reads).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(1);
  });

  it("goes on with the next project when one engine throws", async () => {
    const bad = await loaded();
    bad.textPolicy = (async () => {
      throw new Error("boom");
    }) as typeof bad.textPolicy;
    const good = await loaded();
    const log: string[] = [];
    const sync = createPolicySync({
      engines: () => [
        { project: "bad", engine: bad, vernacular: [], defaultTag: undefined },
        { project: "good", engine: good, vernacular: [], defaultTag: undefined },
      ],
      requestsFor: () => [{ mode: "set", document: doc("urls = true\n") }],
      log: (l) => log.push(l),
    });
    await sync();
    expect(log.filter((l) => l.includes("could not send"))).toHaveLength(1);
    expect(log.find((l) => l.includes("could not send"))).toContain("bad");
    const got = await good.textPolicy({});
    expect(got.ok && got.value.policy.nonWordRules.urls).toBe(true);
  });
});

describe("restorePolicyFile", () => {
  it("writes a sparse delta atomically, keeps what was there, and hands back the old text to restore", async () => {
    const root = tmp();
    const e = await loaded(["swh"]);
    const patch = (req: Parameters<FakeEngine["patchTextPolicy"]>[0]) => e.patchTextPolicy(req);
    const path = textPolicyPath(root, "swh");
    const first = await writePolicyPatch(
      root,
      "swh",
      [{ op: "listAdd", list: "joiners", value: "'" }],
      patch,
    );
    expect(first).toMatchObject({ result: "written", before: undefined });
    expect(readFileSync(path, "utf8")).toBe(
      'format = "pangloss-text-policy/v1"\nlanguage = "swh"\n\n[segmentation.joiners]\nadd = ["\'"]\n',
    );
    const second = await writePolicyPatch(
      root,
      "swh",
      [{ op: "listRemove", list: "contactLanguages", value: "fr" }],
      patch,
    );
    expect(second.before).toContain("[segmentation.joiners]");
    expect(readFileSync(path, "utf8")).toContain('[contact_languages.ordered]\nremove = ["fr"]');
    expect(await restorePolicyFile(root, "swh", second.before, second.after)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(second.before);
    expect(await restorePolicyFile(root, "swh", undefined, second.before)).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it("restores only while the file still holds what Vern wrote", async () => {
    const root = tmp();
    const e = await loaded(["swh"]);
    const patch = (req: Parameters<FakeEngine["patchTextPolicy"]>[0]) => e.patchTextPolicy(req);
    const path = textPolicyPath(root, "swh");
    const w = await writePolicyPatch(
      root,
      "swh",
      [{ op: "listAdd", list: "joiners", value: "'" }],
      patch,
    );
    writeFileSync(path, `${w.after}# edited by hand\n`);
    expect(await restorePolicyFile(root, "swh", w.before, w.after)).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(`${w.after}# edited by hand\n`);
    rmSync(path);
    expect(await restorePolicyFile(root, "swh", w.before, w.after)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a file it cannot rewrite and writes nothing", async () => {
    const root = tmp();
    const e = await loaded(["swh"]);
    const patch = (req: Parameters<FakeEngine["patchTextPolicy"]>[0]) => e.patchTextPolicy(req);
    mkdirSync(join(root, ".pangloss"));
    const path = textPolicyPath(root, "swh");
    writeFileSync(path, "this is not toml = =");
    await expect(
      writePolicyPatch(root, "swh", [{ op: "listAdd", list: "joiners", value: "'" }], patch),
    ).rejects.toBeInstanceOf(TextPolicyError);
    expect(readFileSync(path, "utf8")).toBe("this is not toml = =");
  });
});

describe("a refusal from PanGloss", () => {
  it("is logged, and handed back by the sync and by syncTextPolicy so the picker can show it", async () => {
    const engine = await loaded(["ta"]);
    const log: string[] = [];
    const refused: Refusal[] = [];
    await syncTextPolicy(
      engine,
      [{ mode: "set", document: doc("urls = true\n", "xx") }],
      (l) => log.push(l),
      "p",
      refused,
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.message).toContain("not this session's language");
    expect(refused[0]?.document).toBe(doc("urls = true\n", "xx"));
    expect(log[0]).toContain(refused[0]?.message as string);
    const run = createPolicySync({
      engines: () => [{ project: "p", engine, vernacular: ["ta"], defaultTag: "ta" }],
      requestsFor: () => [{ mode: "set", document: doc("urls = true\n", "xx") }],
      log: () => {},
    });
    expect((await run())[0]?.message).toContain("not this session's language");
    const ok = createPolicySync({
      engines: () => [{ project: "p", engine, vernacular: ["ta"], defaultTag: "ta" }],
      requestsFor: () => [{ mode: "set", document: doc("urls = true\n", "ta") }],
      log: () => {},
    });
    expect(await ok()).toEqual([]);
  });

  it("preserves structured line/column on refused text policy docs (#587)", async () => {
    const e = await loaded(["ta"]);
    const refused: Refusal[] = [];
    await syncTextPolicy(
      e,
      [{ mode: "set", document: 'a = "😀" bad = 1\n' }],
      () => {},
      "p",
      refused,
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.line).toBe(1);
    expect(refused[0]?.column).toBe(9);
  });
});
