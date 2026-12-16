import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG_FILE,
  type ConfigFileSystem,
  fileLanguages,
  findWordforms,
  type LanguageSettings,
  languageSourcesFor,
  lookupFolderLanguages,
  projectDefaultLanguage,
  resolveConfig,
  resolveSpanLanguages,
  vernacularFilter,
} from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

const FWMD = `---
fwmd: 1
vernacular: swh
analysis: en
writing-systems:
  swh:
    font: Charis SIL
  en:
    font: Charis SIL
---

Kitabu kizuri.
`;
const MD_LANGS = "---\nlanguages: [swh, en]\n---\n\nKitabu kizuri.\n";
const MD_LANG = "---\nlang: swh\n---\n\nKitabu.\n";
const resolveFileSpanLanguages = (
  s: LanguageSettings,
  file: { path: string; text: string },
  span: { languages?: string[] | undefined },
) => resolveSpanLanguages(span as { languages?: string[] }, languageSourcesFor(s, file));
const settings = (over: Partial<LanguageSettings> = {}): LanguageSettings => ({
  projectDefault: "id",
  ...over,
});

describe("file-level language (front matter)", () => {
  it("gives an fwmd file no file-level language: unmarked FWMD text is in no language", () => {
    expect(fileLanguages("a/x.fw.md", FWMD)).toBeUndefined();
    expect(fileLanguages("x.fw.md", "---\nfwmd: 1\nanalysis: qaa\n---\n\nx\n")).toBeUndefined();
  });
  it("reads a block-style languages list", () => {
    expect(fileLanguages("x.md", "---\nlanguages:\n  - swh\n  - 'en'\n---\nx\n")).toEqual([
      "swh",
      "en",
    ]);
  });
  it("does not read a `language:` key", () => {
    expect(fileLanguages("x.md", "---\nlanguage: sw\n---\nx\n")).toBeUndefined();
  });
  it("reads ordered `languages` or a single `lang` from Markdown front matter", () => {
    expect(fileLanguages("x.md", MD_LANGS)).toEqual(["swh", "en"]);
    expect(fileLanguages("x.md", MD_LANG)).toEqual(["swh"]);
  });
  it("is undeclared without front matter, without the key, or in another format", () => {
    expect(fileLanguages("x.md", "Kitabu\n")).toBeUndefined();
    expect(fileLanguages("x.md", "---\ntitle: t\n---\nx\n")).toBeUndefined();
    expect(fileLanguages("x.txt", MD_LANGS)).toBeUndefined();
    expect(fileLanguages("x.fw.md", "---\nfwmd: 1\n---\nx\n")).toBeUndefined();
  });
});

describe("languageSourcesFor and precedence", () => {
  const config = {
    languages: ["en"],
    languageMap: { notes: ["fr"], "notes/sw": ["sw", "en"] },
  };
  const none = { languages: undefined };
  const at = (path: string, text = "plain\n", s: LanguageSettings = settings({ config })) =>
    resolveFileSpanLanguages(s, { path, text }, none);

  it("default: the project default when nothing else is declared", () => {
    expect(at("a/x.txt", "x", settings())).toEqual({ languages: ["id"], source: "default" });
  });
  it("config languages beat the default", () => {
    expect(at("a/x.txt")).toEqual({ languages: ["en"], source: "config" });
  });
  it("the folder map beats config, longest whole-segment prefix first", () => {
    expect(at("notes/x.txt")).toEqual({ languages: ["fr"], source: "folder" });
    expect(at("notes/sw/x.txt")).toEqual({ languages: ["sw", "en"], source: "folder" });
    expect(at("notesy/x.txt").source).toBe("config");
    expect(at("./notes/x.txt").source).toBe("folder");
    expect(lookupFolderLanguages({ "./notes/": ["fr"] }, "notes\\x.txt")).toEqual(["fr"]);
    expect(lookupFolderLanguages({ ".": ["fr"] }, "any/x.txt")).toEqual(["fr"]);
    expect(lookupFolderLanguages({ Notes: ["fr"] }, "notes/x.txt", true)).toEqual(["fr"]);
    expect(lookupFolderLanguages({ Notes: ["fr"] }, "notes/x.txt", false)).toBeUndefined();
    expect(at("notes\\sw\\x.txt").languages).toEqual(["sw", "en"]);
  });
  it("file front matter beats the folder map", () => {
    expect(at("notes/x.md", MD_LANGS)).toEqual({ languages: ["swh", "en"], source: "file" });
    // An fwmd file declares no file level: unmarked text falls through to the folder map.
    expect(at("notes/x.fw.md", FWMD)).toEqual({ languages: ["fr"], source: "folder" });
  });
  it("span markup beats everything", () => {
    const r = resolveFileSpanLanguages(
      settings({ config }),
      { path: "notes/x.md", text: MD_LANGS },
      { languages: ["ar"] },
    );
    expect(r).toEqual({ languages: ["ar"], source: "markup" });
  });
  it("an fwmd file declares no file level, whatever the project's analysis language is", () => {
    expect(languageSourcesFor(settings(), { path: "x.fw.md", text: FWMD })).toEqual({});
    expect(
      resolveSpanLanguages({}, languageSourcesFor(settings(), { path: "x.fw.md", text: FWMD })),
    ).toEqual({
      languages: [],
      source: "none",
    });
  });
  it("sources without a merged config are file and default only", () => {
    expect(languageSourcesFor(settings(), { path: "x.md", text: MD_LANG })).toEqual({
      file: ["swh"],
      default: "id",
    });
  });
});

describe("the project default", () => {
  it("is the default vernacular writing system, else the first vernacular one", () => {
    const ws = [
      { id: "en", kind: "analysis", isDefault: true },
      { id: "a", kind: "vern", isDefault: false },
      { id: "b", kind: "vern", isDefault: true },
    ];
    expect(projectDefaultLanguage(ws)).toBe("b");
    expect(projectDefaultLanguage(ws.filter((w) => w.id !== "b"))).toBe("a");
    expect(projectDefaultLanguage([{ id: "en", kind: "analysis" }])).toBeUndefined();
  });
});

describe("the language map in pangloss.config", () => {
  const fs = (files: Record<string, string>): ConfigFileSystem => ({
    async readFile(p) {
      return files[p];
    },
  });
  const doc = (o: object) => JSON.stringify({ version: 1, ...o });
  it("merges per folder with the workspace winning, and feeds the resolver", async () => {
    const r = await resolveConfig(
      fs({
        [join("/u", CONFIG_FILE)]: doc({
          languages: ["en"],
          languageMap: { a: ["fr"], b: ["de"] },
        }),
        [join("/w", CONFIG_FILE)]: doc({ languageMap: { a: ["sw", "fr"] } }),
      }),
      { user: "/u", workspace: "/w" },
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.config.languageMap).toEqual({ a: ["sw", "fr"], b: ["de"] });
    expect(
      resolveFileSpanLanguages(
        { config: r.config, projectDefault: "id" },
        { path: "a/x.txt", text: "" },
        {},
      ),
    ).toEqual({ languages: ["sw", "fr"], source: "folder" });
  });
  it("drops a bad folder entry with a warning", async () => {
    const r = await resolveConfig(
      fs({ [join("/w", CONFIG_FILE)]: doc({ languageMap: { a: "fr", b: ["de"] } }) }),
      { workspace: "/w" },
    );
    expect(r.config.languageMap).toEqual({ b: ["de"] });
    expect(r.diagnostics[0]?.message).toContain("languageMap.a");
  });
});

describe("the search's vernacular filter uses every source", () => {
  const find = (path: string, text: string, s: LanguageSettings, vernacular = ["swh"]) =>
    findWordforms([{ path, text }], {
      segmenter,
      vernacular: vernacularFilter(vernacular, (file) => languageSourcesFor(s, file)),
    }).then((r) => [...r.wordforms.keys()]);
  const config = { languages: [], languageMap: { sw: ["swh"], en: ["en"] } };

  it("searches a file whose front matter declares the vernacular, and skips one that does not", async () => {
    expect(await find("a.md", MD_LANGS, settings())).toContain("Kitabu");
    expect(await find("a.md", "---\nlang: en\n---\nHello\n", settings())).toEqual([]);
  });
  it("searches by language map and by config languages", async () => {
    expect(await find("sw/a.txt", "kitabu", settings({ config }))).toEqual(["kitabu"]);
    expect(await find("en/a.txt", "book", settings({ config }))).toEqual([]);
    const cfg = { languages: ["swh"], languageMap: {} };
    expect(await find("a.txt", "kitabu", settings({ config: cfg }))).toEqual(["kitabu"]);
  });
  it("falls to the project default last", async () => {
    expect(await find("a.txt", "kitabu", settings({ projectDefault: "swh" }))).toEqual(["kitabu"]);
    expect(await find("a.txt", "kitabu", settings({ projectDefault: "id" }))).toEqual([]);
  });
  it("markup beats the other sources; unmarked fwmd text is in no language and falls to them (#316)", async () => {
    const fw = `${FWMD.replace("Kitabu kizuri.\n", "")}[kitabu]{.v} [book]{lang=en} unmarked\n`;
    expect(await find("a.fw.md", fw, settings({ projectDefault: "id" }))).toEqual(["kitabu"]);
    // The project default is not guessed for it either.
    expect(await find("a.fw.md", fw, settings({ projectDefault: "swh" }))).toEqual(["kitabu"]);
    const mapped = { languages: [], languageMap: { "": ["swh"] } };
    expect(await find("a.fw.md", fw, settings({ config: mapped }))).toEqual(["kitabu", "unmarked"]);
  });
});

describe("a .fwmd file is the same format as a .fw.md file (#487)", () => {
  const text = readFileSync(join(import.meta.dirname, "fixtures/small.fwmd"), "utf8");
  const find = (path: string) =>
    findWordforms([{ path, text }], {
      segmenter,
      vernacular: vernacularFilter(["swh"], (file) => languageSourcesFor(settings(), file)),
    }).then((r) => [...r.wordforms.keys()]);

  it("sends the vernacular span to the grammar and none of the English prose", async () => {
    expect(await find("guide.fwmd")).toEqual(["kitbau"]);
    expect(await find("GUIDE.FWMD")).toEqual(["kitbau"]);
    expect(await find("guide.fw.md")).toEqual(["kitbau"]);
  });
  it("has no file-level language and no project default, like .fw.md", () => {
    expect(fileLanguages("guide.fwmd", text)).toBeUndefined();
    expect(
      languageSourcesFor(settings({ projectDefault: "swh" }), { path: "g.fwmd", text }),
    ).toEqual({});
  });
});

describe("the language map stays with the host", () => {
  it("is not part of the document sent to PanGloss", async () => {
    const { buildConfigPayload, mergeConfigs } = await import("../src/index.ts");
    const c = mergeConfigs([{ languages: ["id"], languageMap: { a: ["fr"] } }]);
    expect(buildConfigPayload(c)).not.toContain("languageMap");
  });
});
