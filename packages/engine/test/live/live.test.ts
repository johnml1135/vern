import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Runs only when PANGLOSS_BIN points at a real pangloss binary (see AGENTS.md).
const bin = process.env.PANGLOSS_BIN;

describe.skipIf(!bin)("live pangloss", () => {
  it("advertises the serve interface at the pinned schema", () => {
    const out = execFileSync(bin as string, ["--describe"], { encoding: "utf8" });
    const describe = JSON.parse(out) as {
      interfaces?: { serve?: { schema: string; schemaVersion: number } };
    };
    expect(describe.interfaces?.serve).toMatchObject({
      schema: "pangloss.serve",
      schemaVersion: 4,
    });
  });
});
