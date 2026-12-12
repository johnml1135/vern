// What a Guide working copy is: the workspace file vern writes from a Guide section (or a template) so a person can
// edit it with fwmd checks. Pure planning, no `vscode` and no file system: names, text and the sidecar are decided
// here and the host only writes them. Nothing is ever written to FieldWorks (O2).
import { isAbsolute, join } from "node:path";
import type { Guide } from "@vern/fieldworks";
import {
  canonicalize,
  frameSkeleton,
  GDR_TABLE_STYLES,
  GUIDE_EXTENSION,
  type Project,
  sectionSkeleton,
} from "@vern/fwmd";
import {
  type GuideNode,
  itemText,
  partOf,
  partText,
  sectionInPartText,
  sha256,
  slug,
} from "./guide-source.ts";

export const DEFAULT_WORKING_COPY_FOLDER = "guide-working-copies";

/** What the host writes: the file, its text and the sidecar `<file>.json` (the base hashes a later hand-off needs). */
export interface WorkingCopyPlan {
  file: string;
  text: string;
  sidecar: Record<string, unknown>;
}

/** The folder working copies go in: `configured` if absolute, else under the workspace root; undefined without a root. */
export function workingCopyFolder(
  configured: string | undefined,
  workspaceRoot: string | undefined,
): string | undefined {
  const c = configured || DEFAULT_WORKING_COPY_FOLDER;
  if (isAbsolute(c)) return c;
  return workspaceRoot ? join(workspaceRoot, c) : undefined;
}

/**
 * The working copy of a Guide section, or of a whole part (a part carries its sections). Its covered items are the
 * section itself, or the part and its direct children, each with the hash of its text at copy time.
 * Undefined when the text cannot be produced.
 */
export function planFromSection(input: {
  guide: Guide;
  nodes: readonly GuideNode[];
  node: GuideNode;
  project: Project;
  folder: string;
  projectPath: string | undefined;
}): WorkingCopyPlan | undefined {
  const { guide, nodes, node: n, project, folder } = input;
  const part = partOf(guide, n.id);
  const partTitle = nodes.find((x) => x.id === part?.id)?.title ?? n.title;
  const text =
    n.level === 1 ? partText(guide, n.id, project) : sectionInPartText(guide, n.id, project);
  if (text === undefined) return undefined;
  const name =
    n.level === 1 ? slug(partTitle) : `${slug(partTitle)}-${slug(n.abbreviation || n.title)}`;
  const covered = nodes.filter((x) => x.id === n.id || (n.level === 1 && x.parentId === n.id));
  return {
    file: join(folder, `${name}${GUIDE_EXTENSION}`),
    text,
    sidecar: {
      vern: 1,
      project: input.projectPath,
      from: "project",
      items: covered.map((x) => ({
        guid: x.id,
        id: x.abbreviation,
        baseHash: sha256(itemText(guide, x.id, project) ?? ""),
      })),
    },
  };
}

/** A working copy from the template: a part with one section (needs `title`) or a frame. */
export function planFromTemplate(input: {
  kind: "section" | "frame";
  title: string | undefined;
  project: Project;
  folder: string;
  projectPath: string | undefined;
}): WorkingCopyPlan | undefined {
  const { kind, title, project } = input;
  if (kind === "section" && !title) return undefined;
  const skeleton =
    kind === "frame" ? frameSkeleton() : sectionSkeleton(title as string, "New section");
  const text = canonicalize(`${skeleton}\n`, {
    normalize: false,
    tableStyles: GDR_TABLE_STYLES,
    project: { ...project, tableStyles: GDR_TABLE_STYLES },
    analysis: project.analysis,
    vernacular: project.vernacular,
  });
  return {
    file: join(
      input.folder,
      `${kind === "frame" ? "frame" : slug(title as string)}${GUIDE_EXTENSION}`,
    ),
    text,
    sidecar: { vern: 1, project: input.projectPath, from: "template", items: [] },
  };
}
