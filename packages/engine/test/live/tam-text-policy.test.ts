import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ServeEngine } from "../../src/index.ts";

// Integration (vern#523): a real PanGloss refuses a text-policy file whose `language` is not the session's, with
// `bad_request` and `reason: "language"`, and takes one that matches. Vern's `syncTextPolicy` and the serve's start-up read
// both depend on that refusal, which FakeEngine only imitates. The session language is the tam sample's, read from the
// first accepted file, never assumed. VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or
// PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

const doc = (language: string, rules: string) =>
  `format = "pangloss-text-policy/v1"\nlanguage = "${language}"\n\n[non_word_rules]\n${rules}`;

describe.skipIf(!bin || !tam)("textPolicy language check on the tam sample grammar (#523)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vern-tam-policy-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function load() {
    const source = tam as string;
    const copy = join(dir, "tam.fwdata");
    copyFileSync(source, copy);
    try {
      cpSync(join(source, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
        recursive: true,
      });
    } catch {
      // Optional: PanGloss reads the store beside the project when it exists.
    }
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 120_000,
      guess: false,
    });
    const loaded = await engine.loadProject(copy);
    if (!loaded.ok) throw new Error(loaded.error.message);
    return engine;
  }

  it("refuses a file for another language with reason language, takes the matching one, and clears", async () => {
    const engine = await load();
    try {
      const wrong = await engine.textPolicy({ mode: "set", document: doc("xx", "urls = true\n") });
      expect(wrong).toMatchObject({
        ok: false,
        error: { code: "bad_request", reason: "language" },
      });
      const untouched = await engine.textPolicy({});
      expect(untouched.ok && untouched.value.hasWorkspaceOverride).toBe(false);

      // The sample is Tamil: PanGloss holds the session language `ta`.
      const right = await engine.textPolicy({ mode: "set", document: doc("ta", "urls = true\n") });
      expect(right).toMatchObject({
        ok: true,
        value: { changed: true, hasWorkspaceOverride: true },
      });
      const held = await engine.textPolicy({});
      expect(held.ok && held.value.policy.nonWordRules.urls).toBe(true);
      expect(held.ok && held.value.provenance.nonWordRules.urls).toBe("workspace");

      // A refused file after an accepted one leaves the accepted layer as it was.
      const again = await engine.textPolicy({
        mode: "set",
        document: doc("xx", "emails = true\n"),
      });
      expect(again).toMatchObject({ ok: false, error: { reason: "language" } });
      const still = await engine.textPolicy({});
      expect(still.ok && still.value.policy.nonWordRules.emails).toBe(false);
      expect(still.ok && still.value.policy.nonWordRules.urls).toBe(true);

      const cleared = await engine.textPolicy({ mode: "clear" });
      expect(cleared.ok && cleared.value.hasWorkspaceOverride).toBe(false);
    } finally {
      await engine.dispose?.();
    }
  }, 180_000);

  it("a serve that starts with a refused file and a matching one reads only the matching one", async () => {
    const source = tam as string;
    const copy = join(dir, "tam2.fwdata");
    copyFileSync(source, copy);
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 120_000,
      guess: false,
      textPolicy: () => [
        { mode: "set", document: doc("xx", "emails = true\n") },
        { mode: "set", document: doc("ta", "hashtags = true\n") },
      ],
    });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const got = await engine.textPolicy({});
      expect(got.ok && got.value.policy.nonWordRules).toMatchObject({
        hashtags: true,
        emails: false,
      });
    } finally {
      await engine.dispose?.();
    }
  }, 180_000);

  it("takes a sparse joiner, equivalence and mixed-in-language delta written by Vern, with source workspace (#533)", async () => {
    const source = tam as string;
    const copy = join(dir, "tam3.fwdata");
    copyFileSync(source, copy);
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 120_000,
      guess: false,
    });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const patched = await engine.patchTextPolicy({
        language: "ta",
        edits: [
          { op: "listAdd", list: "joiners", value: "'" },
          {
            op: "equivalenceAdd",
            rule: { id: "saltillo", from: "ʼ", to: "'", note: "epenthetic glottal" },
          },
          { op: "listAdd", list: "contactLanguages", value: "en" },
        ],
      });
      if (!patched.ok) throw new Error(patched.error.message);
      const text = patched.value.patchedDocument as string;
      const set = await engine.textPolicy({ mode: "set", document: text });
      expect(set).toMatchObject({ ok: true, value: { changed: true, hasWorkspaceOverride: true } });
      const got = await engine.textPolicy({});
      if (!got.ok) throw new Error(got.error.message);
      expect(got.value.policy.segmentation.joiners).toContain("'");
      expect(got.value.provenance.segmentation.joiners).toBe("workspace");
      expect(got.value.policy.contactLanguages.ordered).toContain("en");
      expect(got.value.provenance.contactLanguages.ordered).toBe("workspace");
      expect(got.value.policy.normalization.equivalences).toEqual([
        { id: "saltillo", from: "ʼ", to: "'", note: "epenthetic glottal" },
      ]);
      expect(got.value.provenance.normalization.equivalences).toBe("workspace");

      // A second rule with the same id is refused by PanGloss, in its own words.
      const dup = await engine.patchTextPolicy({
        document: text,
        edits: [
          {
            op: "equivalenceAdd",
            rule: { id: "saltillo", from: "x", to: "y" },
          },
        ],
      });
      if (dup.ok) {
        const refused = await engine.textPolicy({
          mode: "set",
          document: dup.value.patchedDocument as string,
        });
        expect(refused).toMatchObject({ ok: false, error: { code: "bad_request" } });
        expect(!refused.ok && refused.error.message).toMatch(/saltillo|duplicate/i);
      } else {
        expect(dup.error.code).toBe("bad_request");
        expect(dup.error.message).toMatch(/saltillo|duplicate/i);
      }
    } finally {
      await engine.dispose?.();
    }
  }, 180_000);
});
