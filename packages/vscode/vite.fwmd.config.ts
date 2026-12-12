import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The live-preview editor page (#237 spike): its own IIFE bundle, like the Guide preview.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/fwmd-editor",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/fwmd-editor.ts",
      formats: ["iife"],
      name: "vernFwmdEditor",
      fileName: () => "fwmd-editor.js",
      cssFileName: "fwmd-editor",
    },
  },
});
