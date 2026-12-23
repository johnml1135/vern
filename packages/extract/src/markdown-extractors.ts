/** The Markdown and fwmd extractors: a file read whole, or block by block so a host can get a turn between steps. */
import { blockSteps } from "./blocks/read.ts";
import { scanBlocks } from "./blocks/scan.ts";
import { stringSource } from "./blocks/source.ts";
import { documentContext, readPieceSteps } from "./markdown.ts";
import type { Extraction, Extractor } from "./types.ts";

const nothing = (): Extraction => ({ spans: [], diagnostics: [] });

function run<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Passes on the steps of `steps` as empty parts, so that the caller can give the host a turn, and returns its result. */
function* emptyParts<T>(steps: Generator<void, T>): Generator<Extraction, T> {
  let step = steps.next();
  while (!step.done) {
    yield nothing();
    step = steps.next();
  }
  return step.value;
}

function makeExtractor(kind: "markdown" | "fwmd"): Extractor {
  const fwmd = kind === "fwmd";
  return {
    id: kind,
    kinds: [kind],
    extract: (raw) => run(readPieceSteps(raw, { context: documentContext(raw, fwmd), offset: 0 })),
    *parts(raw) {
      const source = stringSource(raw);
      const outline = yield* emptyParts(scanBlocks(source, { kind }));
      if (outline === undefined) return;
      for (let i = 0; i < outline.blocks.length; i++) {
        const read = yield* emptyParts(blockSteps(source, outline, i, { checkAnyway: true }));
        if (read !== undefined) yield read;
      }
    },
  };
}

/** CommonMark prose: skips code, HTML, autolinks, link targets and front matter. */
export const markdownExtractor: Extractor = makeExtractor("markdown");

/** FieldWorks markdown: markdown plus FWMD's languages. Unmarked text has no language. */
export const fwmdExtractor: Extractor = makeExtractor("fwmd");
