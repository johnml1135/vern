import { describe, expect, it } from "vitest";
import {
  type FwmdDocument,
  fromParagraphs,
  type ParseOptions,
  parse,
  serialize,
  styleNames,
  toParagraphs,
  type WriteOptions,
} from "../src/index.ts";
import { type Case, loadCases, projectOf, projects, wholeFile } from "./fixtures.ts";

const cases = loadCases();

/** Cases the library does not yet pass, with the reason. Empty: every vendored case passes. */
const KNOWN_GAPS = new Map<string, string>();

const key = (c: Case) => `${c.file} | ${c.name}`;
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
        expect(clean(toParagraphs(doc.blocks, doc.analysis, styles))).toEqual(clean(c.paragraphs));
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
          blocks: fromParagraphs(c.paragraphs ?? [], project.analysis, styles),
          findings: [],
        };
        want = c.canonical as string;
      } else {
        doc = parse(wholeFile(c, c.markdown).text, options);
        want = c.canonical === null ? c.markdown : (c.canonical as string);
      }
      const got = serialize(doc, wo);
      expect(got).toBe(want);
      const again = parse(whole ? got : wholeFile(c, got).text, options);
      expect(clean(toParagraphs(again.blocks, again.analysis, styles))).toEqual(
        clean(toParagraphs(doc.blocks, doc.analysis, styles)),
      );
      expect(serialize(again, wo)).toBe(got);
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
