// The folder each file a session edited is in (FE-309): one linked to the
// project, a worktree of its checkout, or another folder.
//
// NOTE: No git runs here, for any of them. A session's files may be in a
// folder nobody trusted, whose own `.git` can name programs to run. A checkout
// is known by the `.git` in it, looked for and never opened by git; that a
// folder is the project's worktree, by the one line its `.git` file holds; and
// that a repository above the project has it, by its list of files.
//
// Read-only, and nothing here imports Electron.
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, relative, resolve, sep } from "node:path";
import type { SessionFolder } from "../../../shared/conversation";
import { readRange } from "../transcripts/jsonl";
import { unprivate } from "./turn-edits";

/** A folder with a `.git`. */
interface Checkout {
  /** As the files in it are written. */
  top: string;
  /** Its real path, which tells it from every other. */
  real: string;
  /** What git keeps of it: its `.git`, or what that file names. */
  dir: string;
  /** The repository's own folder, which its worktrees share. */
  common: string;
}

/** Where a file is: the folder it is grouped under, and its path in it. */
interface Place extends Pick<SessionFolder, "path" | "real" | "name" | "kind"> {
  inside: string;
}

const real = async (path: string): Promise<string> =>
  unprivate(await realpath(path).catch(() => path));

/** The checkout `top` is, by its `.git`; null when it has none. */
async function checkoutAt(top: string): Promise<Checkout | null> {
  const git = resolve(top, ".git");
  const info = await lstat(git).catch(() => null);
  if (!info || !(info.isDirectory() || info.isFile())) return null;
  let dir = git;
  if (info.isFile()) {
    // A worktree's: `gitdir: <repository>/.git/worktrees/<name>`.
    const said = await readRange(git, 0, 4096).catch(() => "");
    const named = /^gitdir: (.+)$/m.exec(said)?.[1]?.trim();
    if (named) dir = resolve(top, named);
  }
  const common = dir.replace(/\/worktrees\/[^/]+$/, "");
  return { top, real: await real(top), dir, common: await real(common) };
}

/**
 * Whether checkout `at` has a file of `folder`, a real path inside it, by the
 * list git keeps of its files (`index`), which is read and never run.
 *
 * NOTE: Version 4 cuts from each path what it shares with the one before, so
 * it is not searched: the folder is taken for the checkout's.
 */
async function hasFilesOf(at: Checkout, folder: string): Promise<boolean> {
  const index = await readFile(resolve(at.dir, "index")).catch(() => null);
  if (!index || index.length < 12) return false;
  if (index.readUInt32BE(4) > 3) return true;
  const path = Buffer.from(`${relative(at.real, folder).normalize("NFC")}/`);
  for (
    let from = index.indexOf(path, 12);
    from !== -1;
    from = index.indexOf(path, from + 1)
  ) {
    // Two bytes with a path's length are right before it, or two further on:
    // else it is the end of another folder's (`.config/app/` for `app/`).
    const length = Math.min(index.indexOf(0, from) - from, 0xfff);
    if (
      [from - 2, from - 4].some(
        (flags) => (index.readUInt16BE(flags) & 0xfff) === length,
      )
    )
      return true;
  }
  return false;
}

const isIn = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === sep ? sep : folder + sep);

const nameOf = (folder: string) =>
  folder === unprivate(homedir()) ? "~" : basename(folder) || sep;

/** The folder all of `dirs` are in. */
function commonDir(dirs: readonly string[]): string {
  let common = dirs[0] ?? sep;
  for (const dir of dirs) while (!isIn(dir, common)) common = dirname(common);
  return common;
}

/**
 * The folders files in no checkout are grouped under: those of one folder in
 * the home, the temporary folder or the root are one group, which is named by
 * the deepest folder that holds them all.
 */
function looseFolders(files: readonly string[]): Map<string, string> {
  const bases = [homedir(), tmpdir(), "/tmp"].map(unprivate);
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const base =
      bases
        .filter((entry) => isIn(file, entry))
        .sort((a, b) => b.length - a.length)[0] ?? sep;
    const dir = dirname(file);
    const under = dir.slice(base.length).split(sep).filter(Boolean)[0];
    const key = under === undefined ? base : `${base}\0${under}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const out = new Map<string, string>();
  for (const group of groups.values()) {
    const folder = commonDir(group.map((file) => dirname(file)));
    for (const file of group) out.set(file, folder);
  }
  return out;
}

/**
 * Tells where files are, for one conversation: a folder is looked at once,
 * and keeps its answer when it is removed after.
 */
export class SessionFolders {
  private readonly known = new Map<string, Promise<Checkout | null>>();
  private readonly linked = new Map<string, Promise<Checkout | null>>();

  /** @param project The project's folder. */
  constructor(private readonly project: string) {}

  /** The checkout `dir` is in: the nearest folder up that has a `.git`. */
  private checkoutOf(dir: string): Promise<Checkout | null> {
    const known = this.known.get(dir);
    if (known) return known;
    const found = checkoutAt(dir).then((at) => {
      if (at) return at;
      const up = dirname(dir);
      return up === dir ? null : this.checkoutOf(up);
    });
    this.known.set(dir, found);
    return found;
  }

  /**
   * The checkout linked folder `root` is of; null when it is of none.
   *
   * NOTE: One above it counts only when it has files of the folder: the
   * project may lie, unknown to it, under a repository of something else (a
   * home folder's dotfiles), whose other files are not the project's.
   */
  private linkedOf(root: string): Promise<Checkout | null> {
    const known = this.linked.get(root);
    if (known) return known;
    const found = this.checkoutOf(root).then(async (at) => {
      if (!at) return null;
      const folder = await real(root);
      return at.real === folder || (await hasFilesOf(at, folder)) ? at : null;
    });
    this.linked.set(root, found);
    return found;
  }

  /**
   * The place of each of `files`, whole paths.
   *
   * NOTE: What is in the project's folders is the project's, as the search
   * behind a card's Open in Files has it (`searchRoots`): a submodule or
   * another repository inside one too, under that folder's name.
   *
   * @param roots The folders linked to the project.
   */
  async of(
    files: readonly string[],
    roots: readonly string[],
  ): Promise<Map<string, Place>> {
    const project = unprivate(this.project);
    const own = await this.linkedOf(project);
    /** The linked folders: the checkout each is of, or one of none itself. */
    const linked = new Set<string>();
    const plain: string[] = [];
    for (const root of [project, ...roots.map(unprivate)]) {
      const at = await this.linkedOf(root);
      if (at) linked.add(at.real);
      else plain.push(root);
    }
    const kindOf = ({ real, common }: Checkout): Place["kind"] | null =>
      real === own?.real
        ? "project"
        : common === own?.common
          ? "worktree"
          : linked.has(real)
            ? "project"
            : null;
    const out = new Map<string, Place>();
    const loose: string[] = [];
    /** A checkout reached by a link too is one, as its first file spells it. */
    const tops = new Map<string, string>();
    for (const file of files) {
      const nearest = await this.checkoutOf(dirname(file));
      let at = nearest;
      let kind = at && kindOf(at);
      // One inside another: the nearest that is the project's.
      while (at && !kind) {
        const up = dirname(at.top);
        at = up === at.top ? null : await this.checkoutOf(up);
        kind = at && kindOf(at);
      }
      const root = plain
        .filter((folder) => isIn(file, folder))
        .sort((a, b) => b.length - a.length)[0];
      at ??= root === undefined ? nearest : null;
      if (at) {
        const path = tops.get(at.real) ?? at.top;
        tops.set(at.real, path);
        out.set(file, {
          path,
          real: at.real,
          name: nameOf(path),
          kind: kind ?? "other",
          inside: relative(at.top, file),
        });
      } else if (root !== undefined)
        out.set(file, {
          path: root,
          real: await real(root),
          name: nameOf(root),
          kind: "project",
          inside: relative(root, file),
        });
      else loose.push(file);
    }
    for (const [file, folder] of looseFolders(loose))
      out.set(file, {
        path: folder,
        real: await real(folder),
        name: nameOf(folder),
        kind: "other",
        inside: relative(folder, file),
      });
    return out;
  }
}
