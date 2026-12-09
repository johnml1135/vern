// The two commands that write a Guide working copy into the workspace (host side of guide-working-copy.ts).
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Guide } from "@vern/fieldworks";
import type { Project } from "@vern/fwmd";
import * as vscode from "vscode";
import type { GuideNode } from "./guide-source.ts";
import { sha256 } from "./guide-source.ts";
import {
  planFromSection,
  planFromTemplate,
  type WorkingCopyPlan,
  workingCopyFolder,
} from "./guide-working-copy.ts";

export interface WorkingCopyHost {
  guide(): Guide | undefined;
  nodes(): GuideNode[];
  project(): Project;
  projectPath(): string | undefined;
}

const folder = (): string | undefined =>
  workingCopyFolder(
    vscode.workspace.getConfiguration("vern").get<string>("guide.workingCopyFolder"),
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  );

/** Writes a plan unless the file exists (then it is opened as it is), and shows it. Returns the file. */
async function write(plan: WorkingCopyPlan): Promise<string> {
  if (existsSync(plan.file)) {
    void vscode.window.showWarningMessage(
      `Vern: ${plan.file} already exists; opening it instead of overwriting.`,
    );
  } else {
    await mkdir(dirname(plan.file), { recursive: true });
    await writeFile(plan.file, plan.text, "utf8");
    await writeFile(
      `${plan.file}.json`,
      `${JSON.stringify({ ...plan.sidecar, baseHash: sha256(plan.text) }, null, 2)}\n`,
      "utf8",
    );
  }
  await vscode.window.showTextDocument(vscode.Uri.file(plan.file));
  return plan.file;
}

const idOf = (arg: unknown): string | undefined =>
  typeof arg === "object" && arg !== null && "id" in arg
    ? String((arg as { id: unknown }).id)
    : undefined;

export function registerWorkingCopyCommands(host: WorkingCopyHost): vscode.Disposable[] {
  async function startWorkingCopy(arg: unknown): Promise<string | undefined> {
    const guide = host.guide();
    const nodes = host.nodes();
    const node = nodes.find((x) => x.id === idOf(arg));
    if (!guide || !node) {
      void vscode.window.showWarningMessage(
        "Vern: pick a project with a Grammar Guide and a section first.",
      );
      return undefined;
    }
    const dir = folder();
    if (!dir) {
      void vscode.window.showWarningMessage("Vern: open a folder to hold the Guide working copy.");
      return undefined;
    }
    const plan = planFromSection({
      guide,
      nodes,
      node,
      project: host.project(),
      folder: dir,
      projectPath: host.projectPath(),
    });
    return plan && write(plan);
  }

  async function newWorkingCopy(arg?: {
    title?: string;
    kind?: "section" | "frame";
  }): Promise<string | undefined> {
    const dir = folder();
    if (!dir) {
      void vscode.window.showWarningMessage("Vern: open a folder to hold the Guide working copy.");
      return undefined;
    }
    let kind = arg?.kind;
    if (!kind) {
      const pick = await vscode.window.showQuickPick(
        [
          { label: "Part with one section", template: "section" as const },
          { label: "Frame (the names the grammar may use)", template: "frame" as const },
        ],
        { placeHolder: "What kind of Guide working copy do you want?" },
      );
      kind = pick?.template;
    }
    if (!kind) return undefined;
    let title = arg?.title;
    if (kind === "section" && title === undefined)
      title = await vscode.window.showInputBox({
        prompt: "Title of the new Guide part",
        value: "New part",
      });
    const plan = planFromTemplate({
      kind,
      title,
      project: host.project(),
      folder: dir,
      projectPath: host.projectPath(),
    });
    return plan && write(plan);
  }

  return [
    vscode.commands.registerCommand("vern.guide.startWorkingCopy", startWorkingCopy),
    vscode.commands.registerCommand("vern.guide.newWorkingCopy", newWorkingCopy),
  ];
}
