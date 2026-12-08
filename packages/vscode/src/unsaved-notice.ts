/** Vern reads the .fwdata as last saved; FieldWorks may hold edits it has not written yet. */
export const UNSAVED_NOTICE =
  "Vern read the project as last saved. If FieldWorks has unsaved edits, save there, then run Reload Project.";

/** Shows the notice through `show` (vscode's showInformationMessage); the caller does not wait on it. */
export function notifyUnsaved(show: (message: string) => unknown): void {
  void show(UNSAVED_NOTICE);
}
