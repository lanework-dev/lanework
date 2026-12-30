// Ignoring one path from the file trees' menu (FE-283): the rule, and adding
// it to the root `.gitignore` or to the repository's own exclude file.
//
// - The rule is made here from the path. The renderer never sends one.
// - A file is only ever appended to. Its own lines, mode and line endings
//   stay as they are.
// - git is asked before (is the path tracked, or ignored already) and after
//   (did the rule work, or does another one win over it).
//
// NOTE: Electron-free, so a unit run can call it. The caller has asked the
// folder's trust answer (`assertReadable`).
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { IgnoreResult, IgnoreTarget } from "../../../shared/worktree";
import { gitRead, gitReadOut } from "./runner";

/** The file each target names, as the menu and the messages say it. */
const FILE_NAMES: Record<IgnoreTarget, string> = {
  gitignore: ".gitignore",
  exclude: ".git/info/exclude",
};

/**
 * A path of the tree, checked, with a folder's trailing `/` dropped.
 *
 * NOTE: A backslash is allowed outside Windows: it is a character of the
 * name, and {@link ignoreRule} escapes it.
 *
 * @throws When it is absolute, leaves the repository or names `.git`.
 */
function treePath(value: string): string {
  const path = value.replace(/\/$/, "");
  const parts = path.split(sep === "\\" ? /[\\/]/ : "/");
  if (
    path.includes("\0") ||
    isAbsolute(path) ||
    parts.some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Choose a path inside this repository.");
  if (parts.some((part) => part.toLowerCase() === ".git"))
    throw new Error("Lanework cannot change .git or anything inside it.");
  return path;
}

/**
 * The gitignore rule that matches exactly `path`, from the repository's top.
 *
 * It starts with `/`, which anchors it, and which also takes away what a
 * leading `#` or `!` would mean. A folder's ends with `/`.
 *
 * @throws When the name holds a line break: a rule is one line.
 */
export function ignoreRule(path: string, folder: boolean): string {
  if (/[\r\n]/.test(path))
    throw new Error(
      "Its name has a line break in it, which an ignore rule cannot hold.",
    );
  const escaped = path.replace(/[\\*?[\]]/g, "\\$&");
  if (folder) return `/${escaped}/`;
  // git drops trailing spaces that are not escaped.
  return `/${escaped.replace(/ +$/, (spaces) => "\\ ".repeat(spaces.length))}`;
}

/**
 * What to append to a file holding `before` so that `rule` is a line of its
 * own, or null when that line is there already.
 */
export function ruleToAppend(before: Buffer, rule: string): string | null {
  const text = before.toString("utf8").replace(/^\uFEFF/, "");
  if (text.split(/\r?\n/).includes(rule)) return null;
  const last = text.lastIndexOf("\n");
  const eol = last > 0 && text[last - 1] === "\r" ? "\r\n" : "\n";
  const open = text !== "" && !text.endsWith("\n");
  return `${open ? eol : ""}${rule}${eol}`;
}

/** Append `rule` to `file`, made when missing. `name` is for the messages. */
async function appendRule(
  file: string,
  name: string,
  rule: string,
): Promise<void> {
  // O_NOFOLLOW: a link here could make the app write outside the repository.
  const handle = await open(
    file,
    constants.O_RDWR |
      constants.O_APPEND |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o666,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP")
      throw new Error(
        `${name} is a symbolic link, and Lanework does not write through one.`,
      );
    if (error.code === "EISDIR") throw new Error(`${name} is a folder.`);
    if (error.code === "EACCES" || error.code === "EPERM")
      throw new Error(`${name} cannot be written: permission denied.`);
    throw error;
  });
  try {
    if (!(await handle.stat()).isFile())
      throw new Error(`${name} is not a file.`);
    const added = ruleToAppend(await handle.readFile(), rule);
    if (added !== null) await handle.appendFile(added, "utf8");
  } finally {
    await handle.close();
  }
}

/** One line of `git` output, without the newline that ends it. */
async function line(top: string, args: string[]): Promise<string> {
  return (await gitReadOut(top, args)).replace(/\n$/, "");
}

/**
 * The repository's exclude file, as git names it: a linked worktree shares
 * its main repository's. Its folder is made when missing.
 *
 * @throws When that folder is a link out of the repository's git folder.
 */
async function excludeFile(top: string): Promise<string> {
  const [file, common] = await Promise.all([
    line(top, ["rev-parse", "--git-path", "info/exclude"]),
    line(top, ["rev-parse", "--git-common-dir"]),
  ]);
  const full = resolve(top, file);
  await mkdir(dirname(full), { recursive: true });
  const [folder, home] = await Promise.all([
    realpath(dirname(full)),
    realpath(resolve(top, common)),
  ]);
  const rel = relative(home, folder);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(
      `${FILE_NAMES.exclude} is outside this repository, and Lanework does not write there.`,
    );
  return join(folder, "exclude");
}

/**
 * `git check-ignore` of one path.
 *
 * NOTE: It refuses `--literal-pathspecs`, which every call carries, so that
 * is switched off for it. It reads its argument as a path and never as a
 * pattern; the `./` keeps a name that starts with `:` from being magic.
 */
function checkIgnore(top: string, flag: string, path: string) {
  return gitRead(
    top,
    ["--no-literal-pathspecs", "check-ignore", flag, "--", `./${path}`],
    { ok: [1] },
  );
}

/** Whether git ignores `path` now. */
async function isIgnored(top: string, path: string): Promise<boolean> {
  return (await checkIgnore(top, "-q", path)).code === 0;
}

type PathState =
  | { kind: "tracked" }
  | { kind: "missing" }
  | { kind: "ignored" }
  /** An untracked path a rule would hide. */
  | { kind: "free"; folder: boolean };

/** Where `path` stands with git. A folder is tracked when any file in it is. */
async function stateOf(top: string, path: string): Promise<PathState> {
  const tracked = await gitReadOut(top, [
    "ls-files",
    "-z",
    "--cached",
    "--",
    path,
  ]);
  if (tracked) return { kind: "tracked" };
  // Not followed: to git a link is a file, whatever it points at.
  const info = await lstat(join(top, path)).catch(() => null);
  if (!info) return { kind: "missing" };
  if (await isIgnored(top, path)) return { kind: "ignored" };
  return { kind: "free", folder: info.isDirectory() };
}

/**
 * Whether an ignore rule would do anything for `value`: it is on disk, git
 * does not track it, and git does not ignore it already.
 */
export async function isIgnorable(
  top: string,
  value: string,
): Promise<boolean> {
  return (await stateOf(top, treePath(value))).kind === "free";
}

/**
 * The rule that keeps `path` from being ignored, and where it is, when git
 * names one: `<file>:<line>:!<pattern>`, a tab, then the path.
 */
async function keptBy(top: string, path: string): Promise<IgnoreResult> {
  const { stdout } = await checkIgnore(top, "-v", path);
  const match = /^"?(.+?)"?:(\d+):(!.*)\t[^\t]*$/.exec(stdout.trimEnd());
  return {
    kind: "kept",
    by: match && { file: match[1], line: Number(match[2]), rule: match[3] },
  };
}

/** Each repository's running write, so two presses cannot both add a rule. */
const writing = new Map<string, Promise<unknown>>();

async function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const mine = (writing.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(work);
  writing.set(key, mine);
  try {
    return await mine;
  } finally {
    if (writing.get(key) === mine) writing.delete(key);
  }
}

/**
 * Make git ignore `value`, a path from the repository's top, by adding a rule
 * to the root `.gitignore` or the exclude file.
 *
 * Nothing is written when git ignores it already.
 *
 * @returns `kept` when the rule is there and another one still wins over it.
 * @throws When git tracks the path, it is not on disk, its name cannot be a
 *   rule, or the file cannot be written.
 */
export function ignorePath(
  top: string,
  value: string,
  target: IgnoreTarget,
): Promise<IgnoreResult> {
  return inTurn(top, async () => {
    const path = treePath(value);
    const state = await stateOf(top, path);
    if (state.kind === "tracked")
      throw new Error(
        "git already tracks it, and an ignore rule has no effect on what git tracks.",
      );
    if (state.kind === "missing") throw new Error("It is not there any more.");
    if (state.kind === "ignored") return { kind: "ignored" };
    const rule = ignoreRule(path, state.folder);
    const file =
      target === "gitignore"
        ? join(await realpath(top), ".gitignore")
        : await excludeFile(top);
    await appendRule(file, FILE_NAMES[target], rule);
    return (await isIgnored(top, path))
      ? { kind: "ignored" }
      : keptBy(top, path);
  });
}
