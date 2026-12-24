import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routedWordsOfText, ServeEngine } from "../../src/index.ts";

// #701 with the pinned PanGloss on the witness copy. A private-use letter is part of a word only where the project's
// writing system lists it (PanGloss's rule), so the copy gets a writing system that does.
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;

const ldml = `<?xml version="1.0" encoding="utf-8"?>
<ldml>
  <identity><language type="en" /></identity>
  <characters><exemplarCharacters>[a-z \ue000 \uf8ff]</exemplarCharacters></characters>
</ldml>
`;

describe.skipIf(!bin || !witness)("a FWMD word with a private-use letter (#701)", () => {
  it("is one word, whole and in place, in the words spell check reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fwmd-pua-"));
    const copy = join(dir, "w.fwdata");
    copyFileSync(witness as string, copy);
    mkdirSync(join(dir, "WritingSystemStore"));
    writeFileSync(join(dir, "WritingSystemStore", "en.ldml"), ldml);
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const words = ["a\ue000b", "a\uf8ffb"];
      const text = `${words[0]} **${words[1]}**\n`;
      const got = await routedWordsOfText(
        { path: "x.fw.md", text },
        {
          routing: {
            catalog: [{ project: copy, vernacular: ["en"] }],
            defaultProject: copy,
            sources: () => ({ default: "en" }),
            segmenterOf: async () => ({ ok: true, value: engine }),
          },
        },
      );
      if (!got.ok) throw new Error(got.error.message);
      expect(got.value.words.map((w) => [w.text, w.start, w.end])).toEqual(
        words.map((w) => [w, text.indexOf(w), text.indexOf(w) + w.length]),
      );
    } finally {
      await engine.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
