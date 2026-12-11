import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ConfigureUi,
  configureVernacular,
  currentMarks,
  type PickItem,
} from "./vernacular-configure.ts";
import { writeProjectMarks } from "./vernacular-project.ts";
import { DEFAULT_MARKS, type MarkLayer, type VernacularMarks } from "./vernacular-style.ts";

/** A scripted UI: answers in order; picks also walk every item as the highlight, to prove the preview moves. */
function ui(answers: unknown[]) {
  const asked: string[] = [];
  const fake: ConfigureUi = {
    async pick<T>(o: {
      title: string;
      items: PickItem<T>[];
      active: T;
      onActive?: (v: T) => void;
    }) {
      asked.push(o.title);
      for (const i of o.items) o.onActive?.(i.value);
      return answers.shift() as T | undefined;
    },
    async pickMany<T>(o: {
      title: string;
      items: PickItem<T>[];
      selected: readonly T[];
      onChange?: (v: readonly T[]) => void;
    }) {
      asked.push(o.title);
      const a = answers.shift() as readonly T[] | undefined;
      if (a) o.onChange?.(a);
      return a;
    },
    async input(o) {
      asked.push(o.title);
      return answers.shift() as string | undefined;
    },
  };
  return { fake, asked };
}

function run(answers: unknown[], targets: MarkLayer[] = ["project", "workspace", "user"]) {
  const { fake, asked } = ui(answers);
  const saved: { target: MarkLayer; marks: VernacularMarks }[] = [];
  const previews: (Partial<VernacularMarks> | undefined)[] = [];
  const result = configureVernacular({
    ui: fake,
    current: DEFAULT_MARKS,
    layers: {},
    targets,
    preview: (m) => void previews.push(m),
    save: async (target, marks) => void saved.push({ target, marks }),
  });
  return { result, saved, previews, asked };
}

describe("Vern: Configure Vernacular Font", () => {
  it("saves every choice to the chosen target and confirms in one line", async () => {
    const r = run(["theme", ["bold", "italic"], "dotted", "name", "Noto Sans Tamil", "workspace"]);
    // the font name input is the 5th answer: pick "name" then input
    expect(await r.result).toBe("Vernacular style saved to workspace settings.");
    expect(r.saved).toEqual([
      {
        target: "workspace",
        marks: {
          color: "theme",
          bold: true,
          italic: true,
          underline: "dotted",
          font: "Noto Sans Tamil",
        },
      },
    ]);
  });

  it("each target is honoured", async () => {
    for (const target of ["project", "workspace", "user"] as const) {
      const r = run(["fern", [], "none", "", target]);
      expect(await r.result).toMatch(/^Vernacular style saved to /);
      expect(r.saved.map((s) => s.target)).toEqual([target]);
      expect(r.saved[0]?.marks).toEqual({ ...DEFAULT_MARKS, font: "" });
    }
  });

  it("a custom colour is asked for and kept lower case", async () => {
    const r = run(["custom", "#AA00BB", [], "none", "off", "user"]);
    await r.result;
    expect(r.saved[0]?.marks).toMatchObject({ color: "#aa00bb", font: "off" });
  });

  it("previews as the highlight moves, and removes the preview at the end", async () => {
    const r = run(["fern", ["bold"], "solid", "", "user"]);
    await r.result;
    expect(r.previews.some((p) => p?.color === "theme")).toBe(true);
    expect(r.previews.some((p) => p?.underline === "dotted")).toBe(true);
    expect(r.previews.some((p) => p?.bold === true)).toBe(true);
    expect(r.previews.at(-1)).toBeUndefined();
  });

  it("dismissing a step saves nothing and removes the preview", async () => {
    const r = run(["theme", ["bold"], undefined]);
    expect(await r.result).toBeUndefined();
    expect(r.saved).toEqual([]);
    expect(r.previews.at(-1)).toBeUndefined();
  });

  it("dismissing at the colour step, in either input box, or at the target step saves nothing", async () => {
    for (const answers of [
      [undefined],
      ["custom", undefined],
      ["fern", [], "none", "name", undefined],
      ["fern", [], "none", "", undefined],
    ]) {
      const r = run(answers);
      expect(await r.result).toBeUndefined();
      expect(r.saved).toEqual([]);
      expect(r.previews.at(-1)).toBeUndefined();
    }
  });

  it("offers only the targets that exist", async () => {
    const { fake } = ui(["fern", [], "none", "", "user"]);
    let items: string[] = [];
    const wrap: ConfigureUi = {
      ...fake,
      async pick(o) {
        if (o.title.includes("save to")) items = o.items.map((i) => String(i.value));
        return fake.pick(o);
      },
    };
    await configureVernacular({
      ui: wrap,
      current: DEFAULT_MARKS,
      layers: {},
      targets: ["workspace", "user"],
      preview: () => undefined,
      save: async () => undefined,
    });
    expect(items).toEqual(["workspace", "user"]);
  });

  it("says when a higher layer still wins", async () => {
    const { fake } = ui(["fern", [], "none", "", "user"]);
    const message = await configureVernacular({
      ui: fake,
      current: DEFAULT_MARKS,
      layers: { project: { color: "theme" } },
      targets: ["project", "user"],
      preview: () => undefined,
      save: async () => undefined,
    });
    expect(message).toBe(
      "Vernacular style saved to user settings; some of these are still overridden by the project file.",
    );
  });

  it("starts from the marks the layers give", () => {
    expect(currentMarks({ user: { bold: true }, project: { color: "none" } })).toMatchObject({
      color: "none",
      bold: true,
    });
  });
});

describe("writeProjectMarks", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "vern-proj-"));

  it("creates .pangloss/pangloss.config.json with the five marks under vernacular", async () => {
    const d = dir();
    const path = await writeProjectMarks(d, { ...DEFAULT_MARKS, color: "theme", bold: true });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 1,
      vernacular: { color: "theme", bold: true, italic: false, underline: "none", font: "off" },
    });
  });

  it("keeps the file's other fields and replaces an older vernacular", async () => {
    const d = dir();
    mkdirSync(join(d, ".pangloss"));
    const f = join(d, ".pangloss", "pangloss.config.json");
    writeFileSync(
      f,
      JSON.stringify({ version: 1, languages: ["ta"], vernacular: { color: "none" } }),
    );
    await writeProjectMarks(d, DEFAULT_MARKS);
    const doc = JSON.parse(readFileSync(f, "utf8"));
    expect(doc.languages).toEqual(["ta"]);
    expect(doc.vernacular.color).toBe("fern");
  });

  it("refuses a file it cannot read as a version 1 object and leaves it as it was", async () => {
    for (const text of ["{not json", "[]", JSON.stringify({ version: 2 })]) {
      const d = dir();
      mkdirSync(join(d, ".pangloss"));
      const f = join(d, ".pangloss", "pangloss.config.json");
      writeFileSync(f, text);
      await expect(writeProjectMarks(d, DEFAULT_MARKS)).rejects.toThrow(/fix it first/);
      expect(readFileSync(f, "utf8")).toBe(text);
    }
  });
});
