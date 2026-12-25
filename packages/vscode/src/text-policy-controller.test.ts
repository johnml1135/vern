import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FakeEngine,
  type RequestOptions,
  type Result,
  type TextPolicyOutcome,
  type TextPolicyRequest,
  textPolicyPath,
  textPolicyRequests,
} from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  policyTagChoices,
  readPolicyFileState,
  TextPolicyController,
  TextPolicyPickerState,
} from "./text-policy-controller.ts";
import { WorkspaceInputs } from "./workspace-inputs.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "vern-tp-ctrl-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const policy = (tag = "swh", rest = "") =>
  `format = "pangloss-text-policy/v1"\nlanguage = "${tag}"\n${rest}`;

describe("policyTagChoices", () => {
  it("dedupes tags and filters empty and 'default'", () => {
    expect(policyTagChoices("swh", ["", "default", "swh", "ngq"])).toEqual(["swh", "ngq"]);
    expect(policyTagChoices("default", ["swh"])).toEqual(["swh"]);
  });
});

describe("readPolicyFileState", () => {
  it("treats ENOENT as absent and reports unreadable or invalid TOML as a problem", async () => {
    const root = tmp();
    expect(await readPolicyFileState(root, "swh")).toEqual({
      rules: {},
      deltas: {
        joiners: { add: [], remove: [] },
        contactLanguages: { add: [], remove: [] },
        equivalences: { add: [], remove: [] },
      },
      has: false,
    });
    mkdirSync(join(root, ".pangloss"));
    writeFileSync(textPolicyPath(root, "swh"), "not = [toml");
    const bad = await readPolicyFileState(root, "swh");
    expect(bad.has).toBe(true);
    expect(bad.problem).toContain("fix .pangloss/text-policy.swh.toml");

    writeFileSync(textPolicyPath(root, "swh"), policy("swh", "\n[non_word_rules]\nurls = true\n"));
    const good = await readPolicyFileState(root, "swh");
    expect(good.has).toBe(true);
    expect(good.problem).toBeUndefined();
    expect(good.rules.urls).toBe(true);
  });
});

describe("TextPolicyPickerState", () => {
  it("transitions main -> list -> ask (value, rule, drop) and handles byHand and back", () => {
    const edits: unknown[] = [];
    const picker = new TextPolicyPickerState(async (e) => void edits.push(e));
    expect(picker.view.kind).toBe("main");
    expect(picker.openList("joiners", true)).toBe("byHand");
    expect(picker.view.kind).toBe("main");
    expect(picker.openList("joiners", false)).toBe("opened");
    expect(picker.view).toEqual({ kind: "list", id: "joiners" });

    expect(picker.acceptListMenu({ label: "Add", action: "add" })).toBe("render");
    expect(picker.view.kind).toBe("ask");
    expect(picker.askItems("")).toEqual([{ kind: "back", label: "$(arrow-left) Back" }]);
    expect(picker.askItems("'")[0]).toEqual({
      kind: "use",
      label: "$(check) Use '",
      alwaysShow: true,
    });
    expect(picker.acceptAsk("back", "'")).toBe(true);
    expect(picker.view).toEqual({ kind: "list", id: "joiners" });

    expect(picker.acceptListMenu({ label: "Add", action: "add" })).toBe("render");
    expect(picker.acceptAsk("use", "'")).toBe(false);
    expect(picker.view).toEqual({ kind: "list", id: "joiners" });
    expect(edits).toEqual([{ list: "joiners", op: "add", value: "'" }]);

    expect(picker.acceptListMenu({ label: "Back", action: "back" })).toBe("render");
    expect(picker.view).toEqual({ kind: "main" });

    // 4-step equivalence rule chain with optional empty note.
    picker.openList("equivalences", false);
    picker.acceptListMenu({ label: "Add", action: "add" });
    picker.acceptAsk("use", "saltillo");
    picker.acceptAsk("use", "ʼ");
    picker.acceptAsk("use", "'");
    expect(picker.askItems("")[0]?.label).toContain("empty");
    picker.acceptAsk("use", "");
    expect(edits[1]).toEqual({
      list: "equivalences",
      op: "add",
      rule: { id: "saltillo", from: "ʼ", to: "'" },
    });

    picker.acceptListMenu({ label: "Drop", action: "drop" });
    picker.acceptAsk("use", "saltillo");
    expect(edits[2]).toEqual({ list: "equivalences", op: "remove", id: "saltillo" });
  });

  it("handles Edit button on an equivalence with pre-populated to/note and Move button on contactLanguages (#551, #552)", () => {
    const edits: unknown[] = [];
    const picker = new TextPolicyPickerState(async (e) => void edits.push(e));
    const rule = { id: "saltillo", from: "ʼ", to: "'", note: "glottal" };

    picker.openList("equivalences", false);
    expect(
      picker.triggerListButton({
        icon: "edit",
        tooltip: "Edit equivalent spelling",
        action: "editRule",
        rule,
      }),
    ).toBe("render");
    expect(picker.view.kind).toBe("ask");
    expect(picker.view.kind === "ask" && picker.view.initial).toBe("'");
    picker.acceptAsk("use", "ʔ");
    expect(picker.view.kind).toBe("ask");
    expect(picker.view.kind === "ask" && picker.view.initial).toBe("glottal");
    picker.acceptAsk("use", "stop");
    expect(picker.view).toEqual({ kind: "list", id: "equivalences" });
    expect(edits[0]).toEqual({
      list: "equivalences",
      op: "update",
      rule: { id: "saltillo", from: "ʼ", to: "ʔ", note: "stop" },
    });

    // Clearing the note omits it from the rule.
    picker.askEditRule(rule);
    picker.acceptAsk("use", "ʔ");
    picker.acceptAsk("use", "");
    expect(edits[1]).toEqual({
      list: "equivalences",
      op: "update",
      rule: { id: "saltillo", from: "ʼ", to: "ʔ" },
    });

    // Move button applies the replace edit directly.
    picker.openList("contactLanguages", false);
    expect(
      picker.triggerListButton({
        icon: "arrow-down",
        tooltip: "Move down (replaces the pack's list)",
        action: "edit",
        edit: { list: "contactLanguages", op: "replace", values: ["ta", "en"] },
      }),
    ).toBe("ignore");
    expect(edits[2]).toEqual({
      list: "contactLanguages",
      op: "replace",
      values: ["ta", "en"],
    });
  });
});

class RefusingEngine extends FakeEngine {
  refuseSubstr: string;
  constructor(refuseSubstr: string) {
    super({ known: [], analyses: {} });
    this.refuseSubstr = refuseSubstr;
  }
  override async textPolicy(
    request: TextPolicyRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    const doc = (request as { document?: string }).document;
    if (doc?.includes(this.refuseSubstr)) {
      return {
        ok: false,
        error: { code: "bad_request", message: "bad policy", line: 4, column: 2 },
      };
    }
    return super.textPolicy(request, opts);
  }
}

describe("TextPolicyController", () => {
  it("rolls back a refused write, warns once, and records project-scoped lastSent via WorkspaceInputs", async () => {
    const root = tmp();
    const engine = new RefusingEngine("joiners");
    await engine.loadProject("/p");
    const inputs = new WorkspaceInputs();
    const warnings: string[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [{ project: "/p", engine, vernacular: ["swh"], defaultTag: "swh" }],
      requestsFor: (tags, def) => textPolicyRequests(root, tags, def, () => {}),
      patchPolicy: (req) => engine.patchTextPolicy(req),
      warn: (m) => warnings.push(m),
      log: () => {},
      inputs,
    });
    const hooks = { setBusy: vi.fn(), show: vi.fn(async () => {}) };
    await ctrl.applyList(root, "swh", { list: "joiners", op: "add", value: "'" }, hooks);
    expect(existsSync(textPolicyPath(root, "swh"))).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("PanGloss did not take that change: bad policy");
    expect(hooks.setBusy).toHaveBeenNthCalledWith(1, true);
    expect(hooks.setBusy).toHaveBeenLastCalledWith(false);
    expect(inputs.has("text-policy", "/p|swh|swh", false)).toBe(true);
    inputs.clearProject("/other");
    expect(inputs.has("text-policy", "/p|swh|swh", false)).toBe(true);
    inputs.clearProject("/p");
    expect(inputs.has("text-policy", "/p|swh|swh", false)).toBe(false);
  });

  it("deduplicates repeated refusals, forgets them after a fix, and watches swap-backs", async () => {
    const root = tmp();
    const engine = new RefusingEngine("joiners");
    await engine.loadProject("/p");
    const inputs = new WorkspaceInputs();
    const warnings: string[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [{ project: "/p", engine, vernacular: ["swh"], defaultTag: "swh" }],
      requestsFor: (tags, def) => textPolicyRequests(root, tags, def, () => {}),
      patchPolicy: (req) => engine.patchTextPolicy(req),
      warn: (m) => warnings.push(m),
      log: () => {},
      inputs,
    });

    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const bad = policy("swh", '\n[segmentation.joiners]\nadd = ["\'"]\n');
    writeFileSync(textPolicyPath(root, "swh"), bad);
    await ctrl.send();
    await ctrl.idle;
    await ctrl.send();
    await ctrl.idle;
    expect(warnings).toHaveLength(1);

    // Fix the file, send, then put bad text back: warns again.
    const good = policy("swh", "\n[non_word_rules]\nemails = true\n");
    writeFileSync(textPolicyPath(root, "swh"), good);
    await ctrl.send();
    await ctrl.idle;
    const watchOpts = ctrl.watchOptions();
    expect(watchOpts.differs?.("", undefined)).toBe(false);
    writeFileSync(textPolicyPath(root, "swh"), bad);
    expect(watchOpts.differs?.("", undefined)).toBe(true);
    await ctrl.send();
    await ctrl.idle;
    expect(warnings).toHaveLength(2);
  });

  it("warns when readPolicy receives unsupported op or error", async () => {
    const warnings: string[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => undefined,
      loadedEngines: () => [],
      requestsFor: () => [],
      patchPolicy: async () => ({
        ok: false,
        error: { code: "unavailable", message: "no engine" },
      }),
      warn: (m) => warnings.push(m),
      log: () => {},
    });
    expect(await ctrl.readPolicy({} as unknown as FakeEngine)).toBeUndefined();
    expect(warnings[0]).toContain("cannot show a text policy");
    expect(
      await ctrl.readPolicy({
        textPolicy: async () => ({ ok: false, error: { code: "internal", message: "boom" } }),
      } as unknown as FakeEngine),
    ).toBeUndefined();
    expect(warnings[1]).toBe("Vern: boom");
  });

  it("ignores otherLanguage refusals and starts sync on engineReady only when files exist", async () => {
    const root = tmp();
    const engine = new FakeEngine({ known: [], analyses: {}, heldLanguages: ["swh"] });
    await engine.loadProject("/p");
    const inputs = new WorkspaceInputs();
    const warnings: string[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [
        { project: "/p", engine, vernacular: ["swh", "ngq"], defaultTag: "swh" },
      ],
      requestsFor: (tags, def) => textPolicyRequests(root, tags, def, () => {}),
      patchPolicy: (req) => engine.patchTextPolicy(req),
      warn: (m) => warnings.push(m),
      log: () => {},
      inputs,
    });

    ctrl.started();
    await ctrl.idle;
    expect(engine.textPolicyCalls).toEqual([]);

    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(textPolicyPath(root, "ngq"), policy("ngq"));
    ctrl.started();
    await ctrl.idle;
    expect(warnings).toEqual([]);
    expect(engine.textPolicyCalls[0]).toMatchObject({
      mode: "set",
      document: expect.stringContaining('language = "ngq"'),
    });
    // `markOtherLanguages` must not pollute `lastSent` with an extra `${defaultTag}|${defaultTag}` entry.
    expect(inputs.trackedKeys("text-policy")).toEqual(["/p|swh,ngq|swh"]);
  });

  it("passes structured line/column target to warn and readFileState (#587)", async () => {
    const root = tmp();
    const engine = new RefusingEngine("joiners");
    await engine.loadProject("/p");
    const warnings: {
      message: string;
      target?: { path: string; location?: { line: number; column?: number } };
    }[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [{ project: "/p", engine, vernacular: ["swh"], defaultTag: "swh" }],
      requestsFor: (tags, def) => textPolicyRequests(root, tags, def, () => {}),
      patchPolicy: (req) => engine.patchTextPolicy(req),
      warn: (message, target) => warnings.push({ message, ...(target ? { target } : {}) }),
      log: () => {},
    });

    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const bad = policy("swh", '\n[segmentation.joiners]\nadd = ["\'"]\n');
    const path = textPolicyPath(root, "swh");
    writeFileSync(path, bad);
    await ctrl.send();
    await ctrl.idle;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.target).toEqual({ path, location: { line: 4, column: 2 } });
    expect((await ctrl.readFileState(root, "swh")).problemLocation).toEqual({
      line: 4,
      column: 2,
    });

    // Editing the file invalidates the cached problemLocation immediately.
    writeFileSync(path, policy("swh", "\n[non_word_rules]\nemails = true\n"));
    expect((await ctrl.readFileState(root, "swh")).problemLocation).toBeUndefined();
  });

  it("omits stale location on rolled-back write and preserves existing location when re-refusal omits it", async () => {
    const root = tmp();
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    const path = textPolicyPath(root, "swh");
    writeFileSync(path, policy("swh", "\n[non_word_rules]\nemails = true\n"));
    const engine = new RefusingEngine("joiners");
    await engine.loadProject("/p");
    const warnings: {
      message: string;
      target?: { path: string; location?: { line: number; column?: number } };
    }[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [{ project: "/p", engine, vernacular: ["swh"], defaultTag: "swh" }],
      requestsFor: (tags, def) => textPolicyRequests(root, tags, def, () => {}),
      patchPolicy: (req) => engine.patchTextPolicy(req),
      warn: (message, target) => warnings.push({ message, ...(target ? { target } : {}) }),
      log: () => {},
    });
    const hooks = { setBusy: vi.fn(), show: vi.fn(async () => {}) };
    await ctrl.applyList(root, "swh", { list: "joiners", op: "add", value: "'" }, hooks);
    // Rolled back to existing file -> target has path, no stale location from the refused write.
    expect(warnings[0]?.target).toEqual({ path });

    // Direct settle: first refusal has line/col, second refusal for same doc omits them -> preserves first location.
    const doc = policy("swh", "\n[non_word_rules]\nemails = true\n");
    await ctrl.settle([{ document: doc, message: "bad", line: 3, column: 2 }]);
    await ctrl.settle([{ document: doc, message: "bad" }]);
    expect((await ctrl.readFileState(root, "swh")).problemLocation).toEqual({
      line: 3,
      column: 2,
    });
  });

  it("passes TextPolicyError path and line/column location to warn when patchPolicy returns bad_request", async () => {
    const root = tmp();
    const path = textPolicyPath(root, "swh");
    const warnings: {
      message: string;
      target?: { path: string; location?: { line: number; column?: number } };
    }[] = [];
    const ctrl = new TextPolicyController({
      workspaceFolder: () => root,
      loadedEngines: () => [],
      requestsFor: () => [],
      patchPolicy: async () => ({
        ok: false,
        error: { code: "bad_request", message: "unclosed array", line: 3, column: 5 },
      }),
      warn: (message, target) => warnings.push({ message, ...(target ? { target } : {}) }),
      log: () => {},
    });
    const hooks = { setBusy: vi.fn(), show: vi.fn(async () => {}) };
    await ctrl.applyRule(root, "swh", "urls", true, hooks);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("unclosed array");
    expect(warnings[0]?.target).toEqual({ path, location: { line: 3, column: 5 } });
  });
});
