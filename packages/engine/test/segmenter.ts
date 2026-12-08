import { FakeEngine } from "../src/index.ts";

/** A loaded FakeEngine, which answers `segment` by the documented rules (see segment.test.ts for the binary's own answers). */
export const segmenter = new FakeEngine({ analyses: {}, entries: {}, known: [] });
await segmenter.loadProject("test");
