import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The Root finder page: its own IIFE bundle, so the other webviews stay independent.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/roots",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/roots.tsx",
      formats: ["iife"],
      name: "vernRoots",
      fileName: () => "roots.js",
      cssFileName: "roots",
    },
  },
});
