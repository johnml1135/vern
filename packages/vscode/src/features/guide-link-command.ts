// The Guide link picker and the `vern.guide.insertLink` command: inserts `guid=` markup at the selections.
import type { ProjectIndex } from "@vern/fieldworks";
import { GUIDE_EXTENSION, type Project } from "@vern/fwmd";
import * as vscode from "vscode";
import { type LinkCandidate, linkCandidates, linkMarkup } from "./guide-link.ts";

export interface LinkHost {
  index(): ProjectIndex | undefined;
  project(): Project;
}

// ---- link picker ----
const quickLabel = (c: LinkCandidate) => ({ label: c.name, description: c.description, c });

// The list is searched as the user types and capped, so a large lexicon never fills the pick.
function pickCandidate(ix: ProjectIndex, proj: Project): Promise<LinkCandidate | undefined> {
  const qp = vscode.window.createQuickPick<ReturnType<typeof quickLabel>>();
  qp.placeholder = "Link to a Guide section, text or lexicon entry (type to search)";
  const refresh = () => {
    qp.items = linkCandidates(ix, proj, qp.value).map((c) => ({
      ...quickLabel(c),
      // The list is already filtered; VS Code must not filter it again by its own rules.
      alwaysShow: true,
    }));
  };
  refresh();
  return new Promise((resolve) => {
    qp.onDidChangeValue(refresh);
    qp.onDidAccept(() => {
      resolve(qp.selectedItems[0]?.c);
      qp.hide();
    });
    qp.onDidHide(() => {
      resolve(undefined);
      qp.dispose();
    });
    qp.show();
  });
}

export async function insertLink(
  host: LinkHost,
  arg?: { guid?: string },
): Promise<string | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.languageId !== "fwmd") {
    void vscode.window.showInformationMessage(
      `Vern: open a Guide working copy (*${GUIDE_EXTENSION}) first.`,
    );
    return undefined;
  }
  const ix = host.index();
  if (!ix) {
    void vscode.window.showWarningMessage("Vern: pick a FieldWorks project to link into first.");
    return undefined;
  }
  const proj = host.project();
  const chosen = arg?.guid
    ? linkCandidates(ix, proj, "", Number.POSITIVE_INFINITY).find((c) => c.guid === arg.guid)
    : await pickCandidate(ix, proj);
  if (!chosen) return undefined;
  const markup = linkMarkup(chosen, proj);
  await editor.edit((b) => {
    for (const s of editor.selections) b.replace(s, markup);
  });
  return markup;
}
