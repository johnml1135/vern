// Loads Motif's language-neutral conformance fixtures (vendored under test/conformance).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Paragraph, Project } from "../src/model.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const conformanceDir = join(here, "conformance");

export interface ExpectedFinding {
  id: string;
  severity?: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  fix?: string | null;
  choices?: string[];
  nearest?: string[];
}

export interface Case {
  file: string;
  name: string;
  markdown?: string;
  frontMatter?: string;
  mode?: string;
  paragraphs?: Paragraph[];
  findings?: ExpectedFinding[];
  canonical?: string | null;
  project?: string | Project;
  options?: Record<string, unknown>;
  pandoc?: boolean | string;
}

export const projects: Record<string, Project> = JSON.parse(
  readFileSync(join(conformanceDir, "projects.json"), "utf8"),
);

export function loadCases(): Case[] {
  const out: Case[] = [];
  for (const f of readdirSync(conformanceDir)
    .filter((x) => /^\d.*\.json$/.test(x))
    .sort()) {
    const list = JSON.parse(readFileSync(join(conformanceDir, f), "utf8")) as Omit<Case, "file">[];
    for (const c of list) out.push({ ...c, file: f });
  }
  return out;
}

export function projectOf(c: Case): Project | undefined {
  if (!c.project) return undefined;
  return typeof c.project === "string" ? projects[c.project] : c.project;
}

/** The front matter the runner puts before a case that has none of its own (README: frontMatter). */
export const STANDARD_FRONT_MATTER = '---\nfwmd: 1\nanalysis: "en"\nvernacular: "ceb"\n---\n\n';
export const STANDARD_LINES = STANDARD_FRONT_MATTER.split("\n").length - 1;

export function wholeFile(c: Case, body: string): { text: string; lineShift: number } {
  const whole = c.frontMatter === "explicit" || body.startsWith("---") || c.mode === "inline";
  return whole
    ? { text: body, lineShift: 0 }
    : { text: STANDARD_FRONT_MATTER + body, lineShift: STANDARD_LINES };
}
