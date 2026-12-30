import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// A shell inherited from another app may set NODE_ENV=development. A release
// build must never inherit that choice or ship React's development runtime.
//
// FE-280: the same for Pick. `--pick` builds the renderer of a dev or Preview
// app, with Pick and its source stamp; only the argument turns it on, never a
// variable left in the environment. `--renderer` stops after the renderer.
const pick = process.argv.includes("--pick");
const require = createRequire(import.meta.url);
const vite = join(dirname(require.resolve("vite/package.json")), "bin/vite.js");
const result = spawnSync(process.execPath, [vite, "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    LANEWORK_BUILD_PICK: pick ? "1" : "0",
  },
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
if (!process.argv.includes("--renderer")) await import("./build-electron.mjs");
