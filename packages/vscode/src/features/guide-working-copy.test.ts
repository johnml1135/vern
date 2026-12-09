import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, test } from "vitest";
import { guideNodes, itemText, projectOf, sha256 } from "./guide-source.ts";
import { planFromSection, planFromTemplate, workingCopyFolder } from "./guide-working-copy.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fieldworks/test/fixtures/guide/Guide.fwdata.xml",
);

async function indexOf(): Promise<ProjectIndex> {
  const dir = mkdtempSync(join(tmpdir(), "vern-gwc-"));
  mkdirSync(join(dir, "WritingSystemStore"));
  const fwdata = join(dir, "P.fwdata");
  cpSync(fixture, fwdata);
  return ProjectIndex.build(fwdata);
}

describe("workingCopyFolder", () => {
  test("defaults under the workspace root, honours an absolute path, needs a root otherwise", () => {
    expect(workingCopyFolder(undefined, "/w")).toBe(join("/w", "guide-working-copies"));
    expect(workingCopyFolder("notes/wc", "/w")).toBe(join("/w", "notes/wc"));
    expect(workingCopyFolder("/abs/wc", undefined)).toBe("/abs/wc");
    expect(workingCopyFolder("", undefined)).toBeUndefined();
  });
});

describe("planFromSection", () => {
  test("a part covers itself and its sections; a section covers itself; hashes are of the item text", async () => {
    const ix = await indexOf();
    const guide = ix.guide();
    if (!guide) throw new Error("no guide");
    const project = projectOf(ix);
    const nodes = guideNodes(guide, project.analysis);
    const part = nodes.find((n) => n.level === 1);
    const section = nodes.find((n) => n.level !== 1);
    if (!part || !section) throw new Error("fixture needs a part and a section");
    const base = { guide, nodes, project, folder: "/wc", projectPath: "/p/P.fwdata" };

    const p = planFromSection({ ...base, node: part });
    expect(p?.file.startsWith(join("/wc"))).toBe(true);
    expect(p?.file.endsWith(".fw.md")).toBe(true);
    const items = (p?.sidecar.items ?? []) as { guid: string; baseHash: string }[];
    const covered = nodes.filter((x) => x.id === part.id || x.parentId === part.id);
    expect(items.map((i) => i.guid)).toEqual(covered.map((c) => c.id));
    expect(items[0]?.baseHash).toBe(sha256(itemText(guide, part.id, project) ?? ""));
    expect(p?.sidecar).toMatchObject({ vern: 1, project: "/p/P.fwdata", from: "project" });

    const s = planFromSection({ ...base, node: section });
    expect(p?.file).toBe(join("/wc", "phonology.fw.md"));
    expect(s?.file).toBe(join("/wc", "phonology-gdr-2.fw.md"));
    expect(s).toBeDefined();
    expect((s?.sidecar.items as unknown[] | undefined)?.length).toBe(1);
    expect(s?.text).toContain(section.title);

    // A node the Guide has no text for gives no plan.
    expect(planFromSection({ ...base, node: { ...section, id: "no-such-item" } })).toBeUndefined();
  });
});

describe("planFromTemplate", () => {
  const base = {
    project: { analysis: "en", vernacular: "qaa", writingSystems: {} },
    folder: "/wc",
    projectPath: undefined,
  };
  test("a section is named by its title, a frame is frame.fw.md, both have an empty item list", () => {
    const s = planFromTemplate({ ...base, kind: "section", title: "Nasal Harmony" });
    expect(s?.file).toBe(join("/wc", "nasal-harmony.fw.md"));
    expect(s?.sidecar).toMatchObject({ from: "template", items: [] });
    expect(s?.text).toContain("Nasal Harmony");
    expect(planFromTemplate({ ...base, kind: "frame", title: undefined })?.file).toBe(
      join("/wc", "frame.fw.md"),
    );
  });
  test("a section without a title is no plan", () => {
    expect(planFromTemplate({ ...base, kind: "section", title: "" })).toBeUndefined();
  });
});
