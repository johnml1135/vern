import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// One IIFE bundle with stable names so asWebviewUri and the CSP nonce stay simple.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/webview",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "webview/main.tsx",
      formats: ["iife"],
      name: "vernWebview",
      fileName: () => "webview.js",
      cssFileName: "webview",
    },
  },
});
