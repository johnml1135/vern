import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  DEFAULT_MARKS,
  decorationSpec,
  isBlank,
  resolveMarks,
  shadowedBy,
  type VernacularMarks,
} from "./vernacular-style.ts";

const marks = (m: Partial<VernacularMarks> = {}): VernacularMarks => ({ ...DEFAULT_MARKS, ...m });

describe("precedence: project > workspace > user > default", () => {
  it("is the default with no layer: fern and nothing else", () => {
    expect(resolveMarks([])).toEqual({
      color: "fern",
      bold: false,
      italic: false,
      underline: "none",
      font: "off",
    });
  });

  it("a higher layer wins field by field, and a field it leaves out comes from the next", () => {
    const project = { color: "theme" };
    const workspace = { color: "#112233", bold: true };
    const user = { color: "none", bold: false, italic: true, underline: "dotted" as const };
    expect(resolveMarks([project, workspace, user])).toEqual({
      color: "theme",
      bold: true,
      italic: true,
      underline: "dotted",
      font: "off",
    });
    expect(resolveMarks([{}, workspace, user]).color).toBe("#112233");
    expect(resolveMarks([{}, {}, user]).color).toBe("none");
  });

  it("an explicit false in a higher layer beats a true below it", () => {
    expect(resolveMarks([{ bold: false }, { bold: true }]).bold).toBe(false);
  });

  it("says which higher layers still win over a save", () => {
    const layers = { project: { color: "theme" }, workspace: { bold: true } };
    expect(shadowedBy("user", ["color", "bold", "italic"], layers)).toEqual([
      "project",
      "workspace",
    ]);
    expect(shadowedBy("workspace", ["bold", "italic"], layers)).toEqual([]);
    expect(shadowedBy("workspace", ["color"], layers)).toEqual(["project"]);
    expect(shadowedBy("project", ["color"], layers)).toEqual([]);
  });
});

describe("each mark maps to its decoration option", () => {
  it("the default is the fern theme colour and nothing else", () => {
    expect(decorationSpec(marks())).toEqual({ themeColor: "vern.vernacularForeground" });
  });
  it("colour modes", () => {
    expect(decorationSpec(marks({ color: "theme" }))).toEqual({
      themeColor: "vern.vernacularThemeForeground",
    });
    expect(decorationSpec(marks({ color: "#aa00bb" }))).toEqual({ color: "#aa00bb" });
    expect(isBlank(decorationSpec(marks({ color: "none" })))).toBe(true);
  });
  it("bold and italic", () => {
    expect(decorationSpec(marks({ color: "none", bold: true }))).toEqual({ fontWeight: "bold" });
    expect(decorationSpec(marks({ color: "none", italic: true }))).toEqual({ fontStyle: "italic" });
  });
  it("underline is dotted or solid", () => {
    expect(decorationSpec(marks({ color: "none", underline: "dotted" })).textDecoration).toBe(
      "underline dotted",
    );
    expect(decorationSpec(marks({ color: "none", underline: "solid" })).textDecoration).toBe(
      "underline",
    );
  });
  it("the font is injected after a semicolon in textDecoration, with or without an underline", () => {
    expect(decorationSpec(marks({ color: "none" }), "Noto Sans Tamil").textDecoration).toBe(
      "none; font-family: 'Noto Sans Tamil'",
    );
    expect(
      decorationSpec(marks({ color: "none", underline: "dotted" }), "Noto Sans Tamil")
        .textDecoration,
    ).toBe("underline dotted; font-family: 'Noto Sans Tamil'");
  });
  it("all marks together", () => {
    expect(
      decorationSpec(marks({ color: "theme", bold: true, italic: true, underline: "solid" }), "X"),
    ).toEqual({
      themeColor: "vern.vernacularThemeForeground",
      fontWeight: "bold",
      fontStyle: "italic",
      textDecoration: "underline; font-family: 'X'",
    });
  });
});

describe("contrast of the contributed colour defaults (WCAG AA is 4.5:1)", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    contributes: { colors: { id: string; defaults: Record<string, string> }[] };
  };
  const fern = pkg.contributes.colors.find((c) => c.id === "vern.vernacularForeground");
  // The default editor backgrounds: Dark+, Dark Modern, Light+ and Light Modern, High Contrast, High Contrast Light.
  const backgrounds: Record<string, string[]> = {
    dark: ["#1e1e1e", "#1f1f1f"],
    light: ["#ffffff"],
    highContrast: ["#000000"],
    highContrastLight: ["#ffffff"],
  };

  it("the contrast function matches known values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  for (const [kind, bgs] of Object.entries(backgrounds)) {
    for (const bg of bgs) {
      it(`fern ${kind} default passes AA on ${bg}`, () => {
        const hex = fern?.defaults[kind] as string;
        expect(hex).toMatch(/^#[0-9A-Fa-f]{6}$/);
        expect(contrastRatio(hex, bg)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("the theme colour defaults to the theme's own added-file green in every kind", () => {
    const theme = pkg.contributes.colors.find((c) => c.id === "vern.vernacularThemeForeground");
    expect(Object.values(theme?.defaults ?? {})).toEqual(
      Array(4).fill("gitDecoration.addedResourceForeground"),
    );
  });

  it("the theme token's own VS Code defaults pass AA too (so the fallback is legible)", () => {
    const added: Record<string, string> = {
      dark: "#81b88b",
      light: "#587c0c",
      highContrast: "#a1e3ad",
      highContrastLight: "#374e06",
    };
    for (const [kind, bgs] of Object.entries(backgrounds))
      for (const bg of bgs)
        expect(contrastRatio(added[kind] as string, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the manifest", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    contributes: {
      commands: { command: string; title: string }[];
      configuration: { properties: Record<string, { default?: unknown; enum?: string[] }> };
    };
  };
  const props = pkg.contributes.configuration.properties;

  it("has the five independent settings with the default of fern and nothing else, and no vern.vernacular.style", () => {
    expect(
      ["color", "bold", "italic", "underline", "font"].map(
        (k) => props[`vern.vernacular.${k}`]?.default,
      ),
    ).toEqual(["fern", false, false, "none", "off"]);
    expect(props["vern.vernacular.style"]).toBeUndefined();
  });

  it("offers no wavy underline (that is the spell squiggle)", () => {
    expect(props["vern.vernacular.underline"]?.enum).toEqual(["none", "dotted", "solid"]);
  });

  it("contributes the Configure command", () => {
    expect(
      pkg.contributes.commands.find((c) => c.command === "vern.vernacular.configure")?.title,
    ).toBe("Vern: Configure Vernacular Font");
  });
});
