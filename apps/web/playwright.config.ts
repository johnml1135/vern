import { defineConfig, devices } from "@playwright/test";

// Parallel worktrees can set VERN_E2E_PORT to avoid a busy port.
const port = Number(process.env.VERN_E2E_PORT ?? 5173);

export default defineConfig({
  testDir: "e2e",
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  use: { baseURL: `http://127.0.0.1:${port}` },
});
