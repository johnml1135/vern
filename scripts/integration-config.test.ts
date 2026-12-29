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
  // scripts/screenshots.mjs runs the suite without CDP, leaving out the upgrade and fwmd windows.
  it("loads with no CDP port, leaving upgrade and fwmd windows out", async () => {
    vi.stubEnv("VERN_INTEGRATION_WORKSPACE", "/tmp/workspace");
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "");
    expect(await load()).toEqual(["main"]);
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "9222");
    expect(await load()).toEqual(["main", "upgrade", "fwmd"]);
    vi.unstubAllEnvs();
  });

  it("runs every one of its windows in exactly one of CI's parts", async () => {
    vi.stubEnv("VERN_INTEGRATION_WORKSPACE", "/tmp/workspace");
    vi.stubEnv("VERN_INTEGRATION_CDP_PORT", "9222");
    expect(Object.values(PARTS).flat().sort()).toEqual((await load()).sort());
    vi.unstubAllEnvs();
  });
});
