import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { GUIDE_EXTENSION } from "@vern/fwmd";
import { listProjects } from "./projects.ts";

// What to offer after a sample grammar is installed: use it now, try it on a small text, read its Guide intro.
// Pure of `vscode`: the host passes `SampleUi`, so the whole flow runs in a unit test.

/**
 * A few words of the sample's language for a person who has no text of their own yet, written by vern (the sample
 * ships no corpus). They are word pairs, not sentences, which is enough for a word-level checker. Each word was
 * run through PanGloss v0.39.31 on tam-v0.1.0 and parses (படித்தான் is படி+த்த+ான்; the bare stem படி does not).
 * Never written into the downloaded project.
 */
const SAMPLE_TEXTS: Readonly<Record<string, string>> = {
  tam: "நான் வீடு\nஅவன் பள்ளி\nபுத்தகம் படித்தான்\nதண்ணீர்\n",
};

export interface SampleFiles {
  /** The sample's `.fwdata`, the one named `<lang>.fwdata` if there is more than one. */
  project: string | undefined;
  /** `guide/intro.fw.md`, when the sample has it. */
  intro: string | undefined;
  /** The first `.txt` file of the sample's own `corpus/` folder, when it ships one. */
  corpus: string | undefined;
}

export async function sampleFiles(dir: string, lang: string): Promise<SampleFiles> {
  const projects = await listProjects(join(dir, "project"));
  const project = (projects.find((p) => p.name === lang) ?? projects[0])?.path;
  const intro = join(dir, "guide", `intro${GUIDE_EXTENSION}`);
  let corpus: string | undefined;
  try {
    const names = (await readdir(join(dir, "corpus"))).filter((n) => n.endsWith(".txt")).sort();
    if (names[0]) corpus = join(dir, "corpus", names[0]);
  } catch {
    // No corpus folder: the sample ships no text.
  }
  return { project, intro: existsSync(intro) ? intro : undefined, corpus };
}

/** The few editor actions the flow uses. */
export interface SampleUi {
  /** A message with buttons; the clicked button, or undefined when dismissed. */
  offer(message: string, ...buttons: string[]): Promise<string | undefined>;
  /** Make `path` (a `.fwdata`) the open project; the path when it opened. */
  pickProject(path: string): Promise<string | undefined>;
  openFile(path: string): Promise<void>;
  /** An untitled, unsaved document: nothing is written to disk. */
  openUntitled(content: string): Promise<void>;
  revealFolder(path: string): Promise<void>;
}

export const USE_NOW = "Use this grammar now";
export const OPEN_FOLDER = "Open folder";
export const OPEN_GUIDE = "Open the Guide introduction";

export type SampleOutcome =
  | { kind: "used"; project: string; text: "corpus" | "generated" | "none" }
  | { kind: "not-used" };

/**
 * After an install: offer to use the sample's project now. On a click the project is picked (`vern.pickProject`
 * with its path), then a text to try opens: the sample's own corpus file if it ships one, else a few words of its
 * language in an untitled document. If the sample has a Guide introduction it is offered after that.
 */
export async function offerSample(
  input: { dir: string; lang: string; tag: string },
  ui: SampleUi,
  log: (line: string) => void,
): Promise<SampleOutcome> {
  const files = await sampleFiles(input.dir, input.lang);
  const where = `at ${input.dir}. Its LICENSE and SOURCES.yaml are open.`;
  const buttons = files.project ? [USE_NOW, OPEN_FOLDER] : [OPEN_FOLDER];
  if (!files.project) log(`Vern sample: no .fwdata under ${join(input.dir, "project")}.`);
  const answer = await ui.offer(
    `Vern: installed the ${input.lang} sample grammar (${input.tag}) ${where}`,
    ...buttons,
  );
  if (answer === OPEN_FOLDER) {
    await ui.revealFolder(input.dir);
    return { kind: "not-used" };
  }
  if (answer !== USE_NOW || !files.project) return { kind: "not-used" };
  const picked = await ui.pickProject(files.project);
  // A refused project has already told the person why.
  if (!picked) return { kind: "not-used" };
  let text: "corpus" | "generated" | "none" = "none";
  const generated = SAMPLE_TEXTS[input.lang];
  if (files.corpus) {
    await ui.openFile(files.corpus);
    text = "corpus";
  } else if (generated) {
    await ui.openUntitled(generated);
    text = "generated";
  }
  if (files.intro && (await ui.offer("Vern: this sample has a Guide introduction.", OPEN_GUIDE))) {
    await ui.openFile(files.intro);
  }
  return { kind: "used", project: picked, text };
}
