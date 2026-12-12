// Which project a Guide block belongs to (#95): the one rule the example checks, the live queries and "Run checks"
// (which starts the engines they will use) share, so they cannot drift apart. No `vscode` import.
import { type CatalogProject, chooseGrammar } from "@vern/engine";
import { exampleLanguages, type FwmdDocument } from "@vern/fwmd";

/** The languages a block is written in: an example's word line (else the Guide's vernacular), a query's Guide vernacular. */
export function blockLanguages(
  doc: FwmdDocument,
  block: FwmdDocument["blocks"][number],
): readonly string[] | undefined {
  if (block.kind === "interlinear") return exampleLanguages(doc, block);
  if (block.kind === "fence" && block.fence === "motif-query") return [doc.vernacular];
  return undefined;
}

/** The project whose grammar covers `languages`, or undefined when none does (never the open project by default). */
export function projectFor(
  languages: readonly string[],
  catalog: readonly CatalogProject[],
  defaultProject: string | undefined,
): string | undefined {
  return chooseGrammar(languages, catalog, defaultProject)?.project;
}
