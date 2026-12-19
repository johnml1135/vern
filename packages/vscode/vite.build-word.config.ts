import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Build a Word page: its own IIFE bundle, so the other webviews stay independent.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/build-word",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/build-word.tsx",
      formats: ["iife"],
      name: "vernBuildWord",
      fileName: () => "build-word.js",
      cssFileName: "build-word",
    },
  },
});
