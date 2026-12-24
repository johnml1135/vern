import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // One temporary folder per run, removed at its end (#484).
    globalSetup: ["./scripts/vitest-global-setup.mjs"],
    // Under --changed (check:quick) these rerun every test. Not every package.json, as the default does (#580).
    forceRerunTriggers: ["**/package-lock.json", "**/vitest.config.*"],
    projects: [
      {
        test: {
          name: "engine",
          environment: "node",
          include: ["packages/engine/**/*.test.ts"],
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: "fieldworks",
          environment: "node",
          include: ["packages/fieldworks/**/*.test.ts"],
          testTimeout: 60_000,
        },
      },
      {
        test: {
          name: "extract",
          environment: "node",
          testTimeout: 30_000,
          include: ["packages/extract/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "ui",
          environment: "happy-dom",
          testTimeout: 30_000,
          include: ["packages/ui/**/*.test.{ts,tsx}"],
          // SearchView's test reads its stylesheets' text (no horizontal scrolling, word width priority).
          css: { include: [/SearchView\.css/, /theme\.css/] },
        },
      },
      {
        test: {
          name: "repo",
          environment: "node",
          include: ["scripts/**/*.test.ts"],
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: "vscode",
          environment: "node",
          testTimeout: 30_000,
          include: ["packages/vscode/src/**/*.test.ts"],
        },
      },
    ],
  },
});
