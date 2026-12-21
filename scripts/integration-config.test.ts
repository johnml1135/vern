import { describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  const { default: config } = await import("../packages/vscode/.vscode-test.integration.mjs");
  return (config as { tests: { label: string }[] }).tests.map((t) => t.label);
};

describe("the integration suite's VS Code config", () => {
  // scripts/screenshots.mjs runs the suite without FieldWorks Markdown, and no PR check runs that script.
  it("loads with no FieldWorks Markdown, leaving its window out", async () => {
    vi.stubEnv("VERN_INTEGRATION_WORKSPACE", "/tmp/workspace");
    vi.stubEnv("VERN_INTEGRATION_FWMD", "");
    expect(await load()).toEqual(["main"]);
    vi.stubEnv("VERN_INTEGRATION_FWMD", "/tmp/fwmd");
    expect(await load()).toEqual(["main", "fwmd"]);
    vi.unstubAllEnvs();
  });
});
