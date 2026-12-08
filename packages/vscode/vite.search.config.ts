import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The morpheme search page: its own IIFE bundle, so the other webviews stay independent.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/search",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/search.tsx",
      formats: ["iife"],
      name: "vernSearch",
      fileName: () => "search.js",
      cssFileName: "search",
    },
  },
});
