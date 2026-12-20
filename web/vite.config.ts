import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  server: {
    fs: {
      allow: [path.resolve(import.meta.dirname, "..")],
    },
  },
  build: {
    target: "es2022",
  },
});
