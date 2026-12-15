import { ServeEngine } from "@vern/engine";
import { ProjectIndex } from "@vern/fieldworks";
import { parse } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { runGuideChecks } from "./features/guide-checks.ts";

// Needs the pinned binary and a COPY of Motif-J5-Indonesian: PANGLOSS_BIN and VERN_TEST_FWDATA (see AGENTS.md).
const bin = process.env.PANGLOSS_BIN;
const fwdata = process.env.VERN_TEST_FWDATA;

const GUIDE = `---
fwmd: 1
analysis: "en"
vernacular: "id"
---

\`\`\`{.gloss}
\\tx-id  membaca xyzzy
\\mb-id  meN-baca xyzzy
\\ge-en   AV-read thing
\`\`\`

\`\`\`{.gloss}
\\tx-id  membaca
\\mb-id  mem-baca
\\ge-en   AV-read
\`\`\`
`;

describe.skipIf(!bin || !fwdata)("live Guide example checks", () => {
  it("compares an example with the real engine's analyses", async () => {
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 60_000 });
    try {
      expect((await engine.loadProject(fwdata as string)).ok).toBe(true);
      const index = await ProjectIndex.build(fwdata as string, {});
      const r = await runGuideChecks(parse(GUIDE), {
        signal: new AbortController().signal,
        catalog: [{ project: fwdata as string, vernacular: ["id"] }],
        defaultProject: fwdata as string,
        loadedEngine: () => engine,
        indexOf: () => index,
      });
      if (process.env.VERN_LIVE_OUT)
        (await import("node:fs")).writeFileSync(
          process.env.VERN_LIVE_OUT,
          JSON.stringify(r, null, 1),
        );
      const cols = r.interlinears[0]?.columns ?? [];
      expect(cols[1]?.status).toBe("not-parsing");
      // This project holds no allomorph "mem-": a cited surface form with no entry is unknown-morpheme only.
      expect(r.interlinears[1]?.findings.map((f) => f.code)).toEqual([
        "guide.interlinear-unknown-morpheme",
      ]);
      expect(cols[0]?.status).toBe("agrees"); // meN is the entry headword of the engine's meⁿ
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});
