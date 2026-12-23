import { describe, expect, it, vi } from "vitest";
import { PARTS } from "./integration-parts.mjs";

// Loading the config must not download VS Code here.
vi.mock("./vscode-cache.mjs", () => ({ ensureVSCode: async () => "code" }));

const load = async () => {
  vi.resetModules();
  const { default: config } = await import("../packages/vscode/.vscode-test.integration.mjs");
  return (config as { label: string }[]).map((t) => t.label);
};

describe("the integration suite's VS Code config", () => {
  // scripts/screenshots.mjs runs the suite without FieldWorks Markdown, and no PR check runs that script.
  it("loads with no FieldWorks Markdown, leaving its window out", async () => {
    vi.stubEnv("VERN_INTEGRATION_WORKSPACE", "/tmp/workspace");
    vi.stubEnv("VERN_INTEGRATION_FWMD", "");
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "");
    expect(await load()).toEqual(["main"]);
    vi.stubEnv("VERN_INTEGRATION_FWMD", "/tmp/fwmd");
    expect(await load()).toEqual(["main", "fwmd"]);
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "9222");
    expect(await load()).toEqual(["main", "upgrade", "fwmd"]);
    vi.unstubAllEnvs();
  });

  it("runs every one of its windows in exactly one of CI's parts", async () => {
    vi.stubEnv("VERN_INTEGRATION_WORKSPACE", "/tmp/workspace");
    vi.stubEnv("VERN_INTEGRATION_FWMD", "/tmp/fwmd");
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "9222");
    expect(Object.values(PARTS).flat().sort()).toEqual((await load()).sort());
    vi.unstubAllEnvs();
  });
});
