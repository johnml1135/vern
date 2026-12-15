import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Guide preview page: its own IIFE bundle, so the analysis webview and this one stay independent.
export default defineConfig({
  plugins: [react()],
  // markdown-it-attrs requires markdown-it (CommonJS) while the Guide's renderer imports it as a module: one copy,
  // the module build, or the bundle holds two of markdown-it and its entity tables.
  resolve: {
    alias: {
      "markdown-it": fileURLToPath(
        new URL("../../node_modules/markdown-it/index.mjs", import.meta.url),
      ),
    },
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/guide",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/guide.tsx",
      formats: ["iife"],
      name: "vernGuide",
      fileName: () => "guide.js",
      cssFileName: "guide",
    },
  },
});
