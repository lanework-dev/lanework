// Run with `bun test ./shared/session-files.test.ts` from apps/desktop.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SessionFile, SessionFolder } from "./conversation";
import { moreFiles } from "./session-files";

const file = (id: string, path: string): SessionFile => ({
  id,
  path,
  op: "modified",
  added: 1,
  removed: 0,
  rev: 1,
});

const folder = (
  path: string,
  kind: SessionFolder["kind"],
  files: SessionFile[],
  real = path,
): SessionFolder => ({
  path,
  real,
  name: path.split("/").at(-1) ?? "",
  kind,
  files,
});

const PROJECT = "/u/code/alpha";
const project = (...paths: string[]) =>
  folder(
    PROJECT,
    "project",
    paths.map((path) => file(path, path)),
  );
/** The panel's own list: files of `top`, as `readAgentFiles` names them. */
const listed = (top: string, ...paths: string[]) =>
  new Set(paths.map((path) => `${top}/${path}`));
const idsOf = (folders: SessionFolder[]) =>
  folders.map(({ name, files }) => [name, ...files.map(({ id }) => id)]);
const NONE = { here: null, elsewhere: [] };

describe("moreFiles", () => {
  test("a chat that edited its project only has nothing more", () => {
    const found = { folders: [project("src/a.ts", "b.ts")] };
    const all = listed(PROJECT, "b.ts", "src/a.ts");
    assert.deepEqual(moreFiles(found, all), NONE);
    assert.deepEqual(moreFiles(null, all), NONE);
  });

  test("a file the panel has no record of is told, in its folder", () => {
    const found = { folders: [project("src/a.ts", "b.ts")] };
    const { here, elsewhere } = moreFiles(found, listed(PROJECT, "b.ts"));
    assert.deepEqual(idsOf(here ? [here] : []), [["alpha", "src/a.ts"]]);
    assert.deepEqual(elsewhere, []);
  });

  test("another folder keeps a file named as one of the project's", () => {
    const { here, elsewhere } = moreFiles(
      {
        folders: [
          folder("/u/clone", "other", [file("~/clone/b.ts", "b.ts")]),
          folder(`${PROJECT}/.worktrees/fix`, "worktree", [
            file(".worktrees/fix/b.ts", "b.ts"),
          ]),
          project("b.ts"),
        ],
      },
      listed(PROJECT, "b.ts"),
    );
    assert.equal(here, null);
    assert.deepEqual(idsOf(elsewhere), [
      ["clone", "~/clone/b.ts"],
      ["fix", ".worktrees/fix/b.ts"],
    ]);
  });

  test("a chat run in a folder of the repository names files from there", () => {
    const { here } = moreFiles(
      {
        folders: [
          folder(PROJECT, "project", [
            file("src/a.ts", "apps/web/src/a.ts"),
            file("~/code/alpha/README.md", "README.md"),
          ]),
        ],
      },
      listed(PROJECT, "apps/web/src/a.ts"),
    );
    assert.deepEqual(
      here?.files.map(({ path }) => path),
      ["README.md"],
    );
  });

  test("a file its session edited in a worktree too is listed once", () => {
    const fix = "/u/code/alpha-fix";
    const { elsewhere } = moreFiles(
      {
        folders: [
          folder(fix, "worktree", [
            file("~/code/alpha-fix/a.ts", "a.ts"),
            file("~/code/alpha-fix/b.ts", "b.ts"),
          ]),
        ],
      },
      listed(fix, "a.ts"),
    );
    assert.deepEqual(idsOf(elsewhere), [
      ["alpha-fix", "~/code/alpha-fix/b.ts"],
    ]);
  });

  test("a submodule's file is listed once, by its path from the project", () => {
    const found = {
      folders: [
        folder(`${PROJECT}/sub`, "project", [file("sub/x.ts", "x.ts")]),
        project("src/a.ts"),
      ],
    };
    assert.deepEqual(
      moreFiles(found, listed(PROJECT, "sub/x.ts", "src/a.ts")),
      NONE,
    );
  });

  test("a file above a project linked at a folder of its repository is listed once", () => {
    const mono = "/u/code/mono";
    const found = {
      folders: [
        folder(mono, "other", [file("~/code/mono/README.md", "README.md")]),
        folder(`${mono}/apps/web`, "project", [file("src/a.ts", "src/a.ts")]),
      ],
    };
    assert.deepEqual(
      moreFiles(found, listed(mono, "README.md", "apps/web/src/a.ts")),
      NONE,
    );
  });

  test("a chat in a worktree keeps a file another session edited in the project", () => {
    const fix = "/u/code/alpha-fix";
    const found = {
      folders: [folder(fix, "worktree", [file("src/a.ts", "src/a.ts")])],
    };
    const { here, elsewhere } = moreFiles(found, listed(PROJECT, "src/a.ts"));
    assert.deepEqual(idsOf(here ? [here] : []), [["alpha-fix", "src/a.ts"]]);
    assert.deepEqual(elsewhere, []);
    assert.deepEqual(moreFiles(found, listed(fix, "src/a.ts")), NONE);
  });

  test("a folder reached by a link is the folder", () => {
    const found = {
      folders: [
        folder("/u/link", "project", [file("a.ts", "a.ts")], PROJECT),
        folder(`${PROJECT}/lib`, "other", [file("lib/b.ts", "b.ts")], "/u/lib"),
      ],
    };
    assert.deepEqual(
      moreFiles(found, listed(PROJECT, "a.ts", "lib/b.ts")),
      NONE,
    );
  });
});
