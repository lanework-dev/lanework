// How much of one successful Bash result a conductor's Claude gets inline
// (BE-80): the rest is in a file whose path it is given. A conductor lives for
// weeks in one chat, and every call re-reads what each command printed.
// Sessions, workers and routines keep the CLI's own 30,000.
//
// NOTE: Claude Code's `bashOutputMaxChars` setting, passed with `--settings`,
// and not BASH_MAX_OUTPUT_LENGTH. That variable only sizes what is read back:
// alone it cuts a result and leaves no file to read the rest from
// (https://code.claude.com/docs/en/tools-reference, "Output limits").
// Nothing here imports Electron.
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Characters of one successful Bash result a conductor gets inline. */
export const BASH_OUTPUT_MAX = 8_000;

const VARIABLE = "BASH_MAX_OUTPUT_LENGTH";
const SETTING = "bashOutputMaxChars";

/** Where an organisation's settings live, by platform. */
const MANAGED = [
  "/Library/Application Support/ClaudeCode",
  "/etc/claude-code",
  "C:\\Program Files\\ClaudeCode",
];

const has = (value: unknown, name: string): boolean =>
  Boolean(value) &&
  typeof value === "object" &&
  Object.hasOwn(value as object, name);

/** Whether a settings file sets either one; false when it cannot be read. */
async function sets(file: string): Promise<boolean> {
  try {
    const settings = JSON.parse(await readFile(file, "utf8")) as unknown;
    return (
      has(settings, SETTING) ||
      has((settings as { env?: unknown } | null)?.env, VARIABLE)
    );
  } catch {
    return false;
  }
}

/** The JSON files of `dir`; none when there is no such folder. */
const jsonIn = async (dir: string): Promise<string[]> =>
  (await readdir(dir).catch((): string[] => []))
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, name));

/** `folder` and those above it up to its checkout's top; alone in none. */
async function upToTop(folder: string): Promise<string[]> {
  const out: string[] = [];
  for (let at = folder; ; at = dirname(at)) {
    out.push(at);
    // A folder in a checkout, a file in a worktree.
    if (
      await stat(join(at, ".git")).then(
        () => true,
        () => false,
      )
    )
      return out;
    if (dirname(at) === at) return [folder];
  }
}

/**
 * What to pass as `bashOutputMaxChars` to a conductor's process, or null to
 * pass nothing: the user set a limit of their own.
 *
 * NOTE: `--settings` outranks the user's, the project's and the local files,
 * so theirs wins only by this staying out. An empty value is theirs too, as
 * for the compact limit (`compact-window.ts`).
 *
 * @param env The environment the process starts with.
 * @param folder Where it runs: its project files, up to the checkout's top.
 * @param home The user's home, for `~/.claude`.
 */
export async function bashOutputCap(
  env: Record<string, string | undefined>,
  folder: string,
  home: string,
  managed: readonly string[] = MANAGED,
): Promise<number | null> {
  if (Object.hasOwn(env, VARIABLE)) return null;
  const config = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const files = [
    join(config, "settings.json"),
    // What the claude.ai console sends, as the CLI keeps it.
    join(config, "remote-settings.json"),
  ];
  for (const at of await upToTop(folder))
    files.push(
      join(at, ".claude", "settings.json"),
      join(at, ".claude", "settings.local.json"),
    );
  for (const dir of managed) {
    files.push(join(dir, "managed-settings.json"));
    files.push(...(await jsonIn(join(dir, "managed-settings.d"))));
  }
  const own = await Promise.all(files.map(sets));
  return own.includes(true) ? null : BASH_OUTPUT_MAX;
}
