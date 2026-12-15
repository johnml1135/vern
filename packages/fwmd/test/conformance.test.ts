import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type FwmdDocument,
  fromParagraphs,
  type Paragraph,
  type ParseOptions,
  parse,
  serialize,
  styleNames,
  toParagraphs,
  type WriteOptions,
} from "../src/index.ts";
import { type Case, loadCases, projectOf, projects, wholeFile } from "./fixtures.ts";

const cases = loadCases();

/**
 * Motif's fixtures encode the profile before FWMD: runs carry writing-system ids, `ws=` marks a language, `.v` is a bare
 * class and the front matter has `writingSystems`. FWMD L1 replaced all of that (unmarked text is in no language,
 * `lang=` takes a BCP 47 tag, `ws=` has no alias). Until Motif re-records them (sillsdev/motif#1597-1600) the cases
 * listed BY NAME in conformance-gaps.json test a profile this reader no longer has, each with its reason. The FWMD
 * fixtures that replace them are in fwmd-l1.test.ts. Every other case runs.
 */
const OLD_PROFILE = new Map<string, string>(
  Object.entries(
    JSON.parse(readFileSync(new URL("./conformance-gaps.json", import.meta.url), "utf8")),
  ),
);

/**
 * Other cases the reader no longer passes by design, each with its own reason. The FWMD owner ruling of 2026-12-14:
 * attributes FWMD does not define are kept verbatim (`Run.extraAttrs`, written back as they were) and never reported
 * under `fwmd.*`.
 */
const KEPT =
  "FWMD owner ruling 2026-12-14: attributes FWMD does not define are kept and never reported under fwmd.*";
const KNOWN_GAPS = new Map<string, string>();
const RECORD_KEY =
  "Motif rule R-9 (owner decision): a record file (`record:` key) is not read as FieldWorks Markdown, reported as fwmd.record.record-file. FWMD R-L1-12 (spec 59e02a4) makes `record:` an extension key, kept and never reported under fwmd.*; Vern reads it as one (fwmd-l1.test.ts)";
for (const name of [
  "a record file is not read as FieldWorks Markdown: one finding on its record line, and nothing else (owner decision R-9)",
  "a record file whose record key is quoted is a record file",
  "a record file whose record key is followed by a tab is a record file",
  "a record file whose front matter is one flow mapping is a record file",
]) {
  KNOWN_GAPS.set(`06-front-matter.json | ${name}`, RECORD_KEY);
}
KNOWN_GAPS.set(
  "02-attributes.json | a value that does not fit its key is malformed",
  "Motif's value check is reported as vern.attribute.malformed, outside fwmd.* (FWMD owner ruling 2026-12-14); the attribute is kept",
);

for (const [name, reason] of OLD_PROFILE) KNOWN_GAPS.set(name, reason);
{
  const names = new Set(loadCases().map((c) => `${c.file} | ${c.name}`));
  for (const name of KNOWN_GAPS.keys()) {
    if (!names.has(name)) throw new Error(`KNOWN_GAPS names a case that does not exist: ${name}`);
  }
}

/**
 * The fixtures spell unmarked text with the project's analysis id; FWMD says unmarked text is in no language, so the
 * reader's "" is that id here and the other way round.
 */
const mapWs = (paras: Paragraph[], from: string, to: string): Paragraph[] =>
  paras.map((p) => ({
    ...p,
    ...(p.runs ? { runs: p.runs.map((r) => ({ ...r, ws: r.ws === from ? to : r.ws })) } : {}),
    ...(p.typingWs === from ? { typingWs: to } : {}),
  }));

const key = (c: Case) => `${c.file} | ${c.name}`;
for (const [name, reason] of [
  [
    "an unknown key is an error with a hint",
    `\`wss=ceb\` is not a key FWMD defines, so it is kept verbatim as an extra attribute; Motif reported it as fwmd.syntax.unknown-attribute with a hint toward \`ws\`. ${KEPT}`,
  ],
  [
    "an unknown class is an error",
    `\`.vern\` is not a class FWMD defines, so it is kept verbatim as an extra attribute; Motif reported it as fwmd.syntax.unknown-attribute. ${KEPT}`,
  ],
  [
    "a bare word of the old spelling is an error that names the class",
    `The bare word \`v\` (the old spelling of \`.v\`) is kept verbatim as an extra attribute and the language is not set; Motif reported it as fwmd.syntax.unknown-attribute and named the class. ${KEPT}`,
  ],
  [
    "a key written as a class is an error",
    `\`.ws\` is an unknown class to FWMD (\`ws\` has no alias), so it is kept verbatim as an extra attribute; Motif reported it as fwmd.syntax.unknown-attribute. ${KEPT}`,
  ],
  [
    "an identifier is not part of the notation",
    `\`#id\` is kept verbatim as an extra attribute (Pandoc reads it as the span's identifier); Motif reported it as fwmd.syntax.malformed-attribute. ${KEPT}`,
  ],
] as const) {
  KNOWN_GAPS.set(`02-attributes.json | ${name}`, reason);
}
const clean = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (k, x) =>
      k === "props" && x && Object.keys(x).length === 0 ? undefined : x,
    ),
  );

function setup(c: Case) {
  const project = (projectOf(c) ?? projects.standard) as NonNullable<ReturnType<typeof projectOf>>;
  const whole =
    c.frontMatter === "explicit" ||
    (c.markdown ?? c.canonical ?? "").startsWith("---") ||
    c.mode === "inline";
  const options = {
    ...(project ? { project } : {}),
    ...(c.options as object | undefined),
    ...(project?.tableStyles ? { tableStyles: project.tableStyles } : {}),
    ...(c.mode ? { mode: c.mode } : {}),
  } as ParseOptions & WriteOptions;
  const styles = styleNames(project?.tableStyles);
  return { project, whole, options, styles };
}

const writeOpts = (o: WriteOptions, whole: boolean, c: Case): WriteOptions => ({
  ...o,
  writeFrontMatter: whole && c.mode !== "inline",
});

describe("conformance: read", () => {
  for (const c of cases.filter((x) => x.markdown !== undefined)) {
    const gap = KNOWN_GAPS.get(key(c));
    (gap ? it.skip : it)(key(c), () => {
      const { options, styles, project } = setup(c);
      const { text, lineShift } = wholeFile(c, c.markdown as string);
      const doc = parse(text, options);
      if (c.paragraphs) {
        expect(clean(mapWs(toParagraphs(doc.blocks, "", styles), "", project.analysis))).toEqual(
          clean(c.paragraphs),
        );
      }
      const got = doc.findings.map((f) => ({
        id: f.id,
        severity: f.severity,
        line: f.range.start.line + 1 - lineShift,
        column: f.range.start.character + 1,
        endLine: f.range.end.line + 1 - lineShift,
        endColumn: f.range.end.character + 1,
      }));
      const want = (c.findings ?? []).map((f) => ({
        id: f.id,
        severity: f.severity ?? "error",
        line: f.line,
        column: f.column,
        endLine: f.endLine,
        endColumn: f.endColumn,
      }));
      expect(got).toEqual(want);
      void project;
      (c.findings ?? []).forEach((f, i) => {
        const g = doc.findings[i];
        if ("fix" in f) expect(g?.fix ?? null, `fix of ${f.id}`).toEqual(f.fix ?? null);
        if (f.choices) expect(g?.choices).toEqual(f.choices);
        if (f.nearest) expect(g?.nearest).toEqual(f.nearest);
      });
    });
  }
});

describe("conformance: canonical text, read back, written again", () => {
  for (const c of cases.filter(
    (x) =>
      x.canonical !== undefined &&
      !(x.findings ?? []).some((f) => (f.severity ?? "error") === "error"),
  )) {
    const gap = KNOWN_GAPS.get(key(c));
    (gap ? it.skip : it)(key(c), () => {
      const { options, styles, project, whole } = setup(c);
      const wo = writeOpts(options, whole, c);
      let doc: FwmdDocument;
      let want: string;
      if (c.markdown === undefined) {
        doc = {
          frontMatter: null,
          analysis: project.analysis,
          vernacular: project.vernacular,
          blocks: fromParagraphs(mapWs(c.paragraphs ?? [], project.analysis, ""), "", styles),
          findings: [],
        };
        want = c.canonical as string;
      } else {
        doc = parse(wholeFile(c, c.markdown).text, options);
        want = c.canonical === null ? c.markdown : (c.canonical as string);
      }
      const got = serialize(doc, { ...wo, canonical: true });
      expect(got).toBe(want);
      const again = parse(whole ? got : wholeFile(c, got).text, options);
      expect(clean(toParagraphs(again.blocks, "", styles))).toEqual(
        clean(toParagraphs(doc.blocks, "", styles)),
      );
      expect(serialize(again, { ...wo, canonical: true })).toBe(got);
      const hard = again.findings.filter(
        (f) =>
          f.severity === "error" && f.id !== "fwmd.style.unknown" && f.id !== "fwmd.ws.unknown",
      );
      expect(hard).toEqual([]);
    });
  }
});

describe("conformance: the fixtures themselves", () => {
  it("has the cases of the vendored sha", () => {
    expect(cases.length).toBeGreaterThan(300);
  });
  it("names no case twice in a file", () => {
    const seen = new Set<string>();
    for (const c of cases) {
      expect(seen.has(key(c)), key(c)).toBe(false);
      seen.add(key(c));
    }
  });
});
