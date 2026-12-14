import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildConfigPayload,
  CONFIG_FILE,
  type ConfigFileSystem,
  frontMatterFonts,
  mergeConfigs,
  resolveConfig,
} from "../src/index.ts";

function fakeFs(files: Record<string, string | Error>): ConfigFileSystem {
  return {
    async readFile(path) {
      const f = files[path];
      if (f instanceof Error) throw f;
      return f;
    },
  };
}
const at = (root: string) => join(root, CONFIG_FILE);
const doc = (o: object) => JSON.stringify({ version: 1, ...o });
const roots = { machine: "/m", user: "/u", workspace: "/w" };
const project = (cfg: object | Error) => ({
  async derive() {
    if (cfg instanceof Error) throw cfg;
    return cfg;
  },
});

describe("resolveConfig", () => {
  it("merges all four scopes in precedence order", async () => {
    const fs = fakeFs({
      [at("/m")]: doc({
        languages: ["en", "id"],
        packs: ["en-hunspell"],
        limits: { workSteps: 10, timeMs: 100 },
        writingSystems: { id: { casePolicy: "exact", font: "A" } },
      }),
      [at("/u")]: doc({ packs: ["user-words", "en-hunspell"], limits: { timeMs: 200 } }),
      [at("/w")]: doc({
        languages: ["id", "en"],
        packs: ["ws-pack"],
        writingSystems: { id: { font: "B", packs: ["id-grammar"] } },
      }),
    });
    const r = await resolveConfig(
      fs,
      roots,
      project({
        languages: ["xx"],
        packs: ["proj-pack"],
        writingSystems: { id: { casePolicy: "written-then-lower", font: "P", direction: "ltr" } },
      }),
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.used.map((u) => u.scope)).toEqual(["project", "machine", "user", "workspace"]);
    expect(r.config.languages).toEqual(["id", "en"]); // workspace overrides, order kept
    expect(r.config.packs).toEqual(["proj-pack", "en-hunspell", "user-words", "ws-pack"]); // append, first kept
    expect(r.config.limits).toEqual({ workSteps: 10, timeMs: 200 });
    expect(r.config.writingSystems.id).toEqual({
      casePolicy: "exact", // machine beats project-derived
      font: "B", // workspace beats machine
      direction: "ltr", // only project-derived sets it
      packs: ["id-grammar"],
    });
  });

  it("skips a missing scope and an unset root without a diagnostic", async () => {
    const fs = fakeFs({ [at("/u")]: doc({ languages: ["sw"] }) });
    const r = await resolveConfig(fs, { machine: "/m", user: "/u" });
    expect(r.diagnostics).toEqual([]);
    expect(r.used.map((u) => u.scope)).toEqual(["user"]);
    expect(r.config.languages).toEqual(["sw"]);
  });

  it("gives defaults when nothing exists", async () => {
    const r = await resolveConfig(fakeFs({}), roots);
    expect(r.config).toEqual({
      version: 1,
      languages: [],
      languageMap: {},
      writingSystems: {},
      packs: [],
      limits: {},
      vernacular: {},
    });
  });

  it("reports an invalid file and keeps the other scopes", async () => {
    const fs = fakeFs({
      [at("/m")]: doc({ languages: ["en"] }),
      [at("/u")]: "{ not json",
      [at("/w")]: doc({ version: 1 }).replace("1", "2"),
    });
    const r = await resolveConfig(fs, roots, project(new Error("no fwdata")));
    expect(r.config.languages).toEqual(["en"]);
    expect(r.used.map((u) => u.scope)).toEqual(["machine"]);
    expect(r.diagnostics.map((d) => [d.scope, d.severity])).toEqual([
      ["project", "error"],
      ["user", "error"],
      ["workspace", "error"],
    ]);
    expect(r.diagnostics[0]?.message).toMatch(/cannot derive/);
  });

  it("drops a bad field with a warning and keeps the rest of the file", async () => {
    const fs = fakeFs({
      [at("/w")]: doc({ languages: "id", packs: ["a", "a"], extra: 1, limits: { timeMs: -1 } }),
    });
    const r = await resolveConfig(fs, { workspace: "/w" });
    expect(r.config.languages).toEqual([]);
    expect(r.config.packs).toEqual(["a"]);
    expect(r.diagnostics.every((d) => d.severity === "warning")).toBe(true);
    expect(r.diagnostics).toHaveLength(3);
  });
});

describe("precedence and safety", () => {
  it("workspace beats user beats machine beats project", async () => {
    const fs = fakeFs({
      [at("/m")]: doc({ limits: { timeMs: 2, memMib: 2 } }),
      [at("/u")]: doc({ limits: { timeMs: 3, memMib: 0 } }),
      [at("/w")]: doc({ limits: { timeMs: 4 } }),
    });
    const r = await resolveConfig(fs, roots, project({ limits: { timeMs: 1, workSteps: 1 } }));
    expect(r.config.limits).toEqual({ timeMs: 4, memMib: 0, workSteps: 1 });
  });

  it("validates provider output and never throws", async () => {
    const r = await resolveConfig(
      fakeFs({}),
      roots,
      project({ languages: 5, limits: { maxItems: 1 } }),
    );
    expect(r.config.languages).toEqual([]);
    expect(r.diagnostics.map((d) => d.scope)).toEqual(["project", "project"]);
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    const r2 = await resolveConfig(fakeFs({}), roots, project(cyc));
    expect(r2.diagnostics[0]?.severity).toBe("error");
  });

  it("keeps a __proto__ writing-system key as data", async () => {
    const fs = fakeFs({ [at("/w")]: '{"version":1,"writingSystems":{"__proto__":{"font":"x"}}}' });
    const r = await resolveConfig(fs, roots);
    expect(Object.keys(r.config.writingSystems)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(r.config.writingSystems)).toBeNull();
    expect(buildConfigPayload(r.config)).toContain('"__proto__":{"font":"x"}');
  });
});

describe("canonical serialisation", () => {
  it("contains no undefined", () => {
    const c = mergeConfigs([{ writingSystems: { id: { font: undefined, casePolicy: "exact" } } }]);
    expect(buildConfigPayload(c)).not.toContain("undefined");
    expect(buildConfigPayload(c)).toContain('"id":{"casePolicy":"exact"}');
  });

  it("is stable under key reordering but keeps array order", () => {
    const a = mergeConfigs([
      {
        languages: ["id", "en"],
        writingSystems: { id: { font: "x", casePolicy: "exact" }, en: {} },
      },
    ]);
    const b = {
      languageMap: {},
      vernacular: {},
      limits: {},
      packs: [],
      writingSystems: { en: {}, id: { casePolicy: "exact", font: "x" } },
      languages: ["id", "en"],
      version: 1,
    } as typeof a;
    expect(buildConfigPayload(a)).toBe(buildConfigPayload(b));
    expect(buildConfigPayload({ ...a, languages: ["en", "id"] })).not.toBe(buildConfigPayload(a));
  });

  it("has no whitespace and sorted keys", () => {
    const c = mergeConfigs([{ languages: ["id"], packs: ["p"] }]);
    expect(buildConfigPayload(c)).toBe(
      '{"languages":["id"],"limits":{},"packs":["p"],"version":1,"writingSystems":{}}',
    );
  });
});

describe("vernacular appearance", () => {
  it("is read from a file, merged per field with the later scope winning, and checked", async () => {
    const r = await resolveConfig(
      fakeFs({
        [at("/u")]: doc({ vernacular: { color: "theme", bold: true, italic: true } }),
        [at("/w")]: doc({
          vernacular: { color: "#AABBCC", underline: "dotted", font: "off", bold: "yes", wavy: 1 },
        }),
      }),
      roots,
    );
    expect(r.config.vernacular).toEqual({
      color: "#aabbcc",
      bold: true,
      italic: true,
      underline: "dotted",
      font: "off",
    });
    expect(r.diagnostics.map((d) => d.message).sort()).toEqual([
      "vernacular.bold is unknown or invalid; ignored",
      "vernacular.wavy is unknown or invalid; ignored",
    ]);
  });

  it("refuses a wavy underline, a colour that is not a name or #rrggbb, and a font with CSS in it", async () => {
    const r = await resolveConfig(
      fakeFs({
        [at("/w")]: doc({
          vernacular: { underline: "wavy", color: "red", font: "A'; color: red", italic: true },
        }),
      }),
      roots,
    );
    expect(r.config.vernacular).toEqual({ italic: true });
    expect(r.diagnostics).toHaveLength(3);
  });

  it("is host-only: the payload sent to PanGloss never carries it", () => {
    const c = mergeConfigs([{ languages: ["id"], vernacular: { color: "theme" } }]);
    expect(buildConfigPayload(c)).not.toContain("vernacular");
    expect(buildConfigPayload(c)).toBe(buildConfigPayload(mergeConfigs([{ languages: ["id"] }])));
  });
});

describe("front-matter fonts", () => {
  const FM =
    '---\nfwmd: 1\nanalysis: en\nvernacular: ta-Taml\nwriting-systems:\n  ta-Taml:\n    font: Noto Sans Tamil\n  en:\n    font: ""\n---\n\nx\n';
  it("maps a writing system's font by its tag; an empty font is none; other formats have none", () => {
    expect(frontMatterFonts("a.fw.md", FM)).toEqual({ "ta-Taml": "Noto Sans Tamil" });
    // A plain .md file is FWMD when its front matter says `fwmd: 1`, and has no writing systems otherwise.
    expect(frontMatterFonts("a.md", FM)).toEqual({ "ta-Taml": "Noto Sans Tamil" });
    expect(frontMatterFonts("a.md", FM.replace("fwmd: 1\n", ""))).toEqual({});
    expect(frontMatterFonts("a.fw.md", "no front matter")).toEqual({});
  });
});
