// FE-298: the folder a command's leading `cd` names, before a card's preview
// may read it.
import { realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isWithin } from "../kit-socket";

const real = (path: string): Promise<string | null> =>
  realpath(path).catch(() => null);

/**
 * The real path of the folder `cd <path>` leads to, or null when it is no
 * folder or lies, once its links are followed, outside every one of `allowed`.
 *
 * @param path As `displayCommand` reports it; a leading `~` is `home`.
 * @param from Where the command starts.
 */
export async function readableFolder(
  path: string,
  from: string,
  allowed: readonly string[],
  home: string,
): Promise<string | null> {
  if (path.includes("\0")) return null;
  const asked = /^~(\/|$)/.test(path)
    ? join(home, path.slice(1))
    : resolve(from, path);
  const found = await real(asked);
  if (!found || !(await stat(found).catch(() => null))?.isDirectory())
    return null;
  const roots = await Promise.all(allowed.map(real));
  return roots.some((root) => root !== null && isWithin(root, found))
    ? found
    : null;
}
