import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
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
          name: "fwmd",
          environment: "node",
          include: ["packages/fwmd/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "fwmd-live",
          environment: "happy-dom",
          include: ["packages/fwmd-live/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "extract",
          environment: "node",
          include: ["packages/extract/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "ui",
          environment: "happy-dom",
          include: ["packages/ui/**/*.test.{ts,tsx}"],
          // SearchView's test reads its stylesheet's text (no horizontal scrolling).
          css: { include: [/SearchView\.css/] },
        },
      },
      {
        test: { name: "repo", environment: "node", include: ["scripts/**/*.test.ts"] },
      },
      {
        test: {
          name: "vscode",
          environment: "node",
          include: ["packages/vscode/src/**/*.test.ts"],
        },
      },
    ],
  },
});
