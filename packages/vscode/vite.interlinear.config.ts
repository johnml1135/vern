import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Interlinear Editor page: its own IIFE bundle, so the other webviews stay independent.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/interlinear",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/interlinear.tsx",
      formats: ["iife"],
      name: "vernInterlinear",
      fileName: () => "interlinear.js",
      cssFileName: "interlinear",
    },
  },
});
