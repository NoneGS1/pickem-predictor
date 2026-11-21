// Build for publishing as a single-page artifact: fixed file names, everything at the root.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist-artifact", assetsDir: "", cssCodeSplit: false,
    rollupOptions: { output: { entryFileNames: "app.js", chunkFileNames: "[name].js", assetFileNames: "[name][extname]" } },
  },
  worker: { format: "es", rollupOptions: { output: { entryFileNames: "sim-worker.js" } } },
});
