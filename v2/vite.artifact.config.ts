// Build for publishing as an artifact: one classic (non-module) script with the
// worker inlined as a blob, so the page has no separate files to load.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist-artifact", assetsDir: "", cssCodeSplit: false, modulePreload: false,
    rollupOptions: { output: { format: "iife", inlineDynamicImports: true, entryFileNames: "app.js", assetFileNames: "[name][extname]" } },
  },
  worker: { format: "iife" },
});
