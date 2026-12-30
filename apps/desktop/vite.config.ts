import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { jsxSource } from "./scripts/jsx-source.ts";

const src = fileURLToPath(new URL("./src", import.meta.url));
const repo = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ command }) => {
  // FE-280: Pick and its source stamp are in the dev server and in a Preview's
  // renderer (`scripts/build.mjs --pick`). Off for every other build, so a
  // release has neither.
  const pick = command === "serve" || process.env.LANEWORK_BUILD_PICK === "1";
  return {
    define: { __LW_PICK__: JSON.stringify(pick) },
    server: { host: "127.0.0.1", port: 5175, strictPort: true },
    // The largest chunks are lazy @pierre/diffs grammar chunks (emacs-lisp,
    // wasm, CodeView) fetched on demand over `app://lanework`, so the 500 kB
    // default limit misfires on them. They are already split per language.
    build: { chunkSizeWarningLimit: 900 },
    plugins: [
      pick && jsxSource(repo.replace(/\/$/, ""), src),
      tailwindcss(),
      tanstackStart({ spa: { enabled: true } }),
      react(),
    ],
  };
});
