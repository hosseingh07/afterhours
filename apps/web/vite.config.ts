import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base: the build works from any path (GitHub Pages project site, Vercel, a local folder).
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});
