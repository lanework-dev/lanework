/**
 * Which renderer `dist` holds: the release's (`bun run build`), or the one with
 * Pick (FE-280) and Measure Layout (FE-297), as dev and the Preview have it
 * (`node scripts/build.mjs --pick`, FE-280).
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Whether any file of the built renderer carries the source stamp. */
export async function stamped(): Promise<boolean> {
  const client = join(process.cwd(), "dist/client");
  for (const file of await readdir(client, { recursive: true }))
    if (
      /\.(js|html)$/.test(file) &&
      (await readFile(join(client, file), "utf8")).includes("data-lw-src")
    )
      return true;
  return false;
}
