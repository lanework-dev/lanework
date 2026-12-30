// Run with `bun test ./electron/main/git/permalink.test.ts`.
//
// FE-283: which commit a path's GitHub permalink names, read from a real
// repository whose remote is a bare one in a temp folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import {
  type PullFile,
  permalinkUrl,
  pullPermalink,
} from "../../../shared/git";
import { permalink } from "./permalink";
import { githubRepo } from "./remote";

const base = realpathSync(mkdtempSync(join(tmpdir(), "permalink-")));
const URL = "git@github.com:own/repo.git";
let bare = "";
let repo = "";
let pushed = "";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      ...[
        "user.name=T",
        "user.email=t@example.com",
        "commit.gpgsign=false",
      ].flatMap((setting) => ["-c", setting]),
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

function commit(path: string): string {
  writeFileSync(join(repo, path), `${path}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", path);
  return git(repo, "rev-parse", "HEAD");
}

const at = (sha: string, rest: string, kind = "blob") =>
  `https://github.com/own/repo/${kind}/${sha}/${rest}`;

beforeEach(() => {
  const dir = mkdtempSync(join(base, "case-"));
  bare = join(dir, "bare");
  repo = join(dir, "repo");
  mkdirSync(repo);
  git(dir, "init", "-q", "--bare", "-b", "main", bare);
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "a b"));
  writeFileSync(join(repo, "a b/é#.md"), "x\n");
  pushed = commit("old.ts");
  // Pushed to the bare one, then named as GitHub's: nothing asks it again.
  git(repo, "remote", "add", "hub", bare);
  git(repo, "push", "-q", "hub", "main");
  git(repo, "remote", "set-url", "hub", URL);
});

after(() => rmSync(base, { recursive: true, force: true }));

describe("permalink", () => {
  test("a pushed file and folder, each segment encoded", async () => {
    assert.equal(
      await permalink(repo, "a b/é#.md"),
      at(pushed, "a%20b/%C3%A9%23.md"),
    );
    assert.equal(await permalink(repo, "a b"), at(pushed, "a%20b", "tree"));
  });

  test("unpushed commits on top: the pushed one, and none for a new file", async () => {
    git(repo, "mv", "a b/é#.md", "moved.md");
    commit("new.ts");
    assert.equal(await permalink(repo, "old.ts"), at(pushed, "old.ts"));
    assert.equal(await permalink(repo, "new.ts"), null);
    assert.equal(await permalink(repo, "moved.md"), null);
  });

  test("a branch never pushed, and a detached HEAD", async () => {
    git(repo, "switch", "-q", "-c", "mine");
    commit("new.ts");
    assert.equal(await permalink(repo, "old.ts"), at(pushed, "old.ts"));
    git(repo, "switch", "-q", "--detach");
    assert.equal(await permalink(repo, "old.ts"), at(pushed, "old.ts"));
  });

  test("an unpushed merge finds the file on either pushed branch", async () => {
    git(repo, "switch", "-q", "-c", "side");
    const side = commit("side.ts");
    git(repo, "remote", "set-url", "hub", bare);
    git(repo, "push", "-q", "hub", "side");
    git(repo, "remote", "set-url", "hub", URL);
    git(repo, "switch", "-q", "main");
    commit("main.ts");
    git(repo, "merge", "-q", "--no-edit", "side");
    assert.equal(await permalink(repo, "side.ts"), at(side, "side.ts"));
    assert.equal(await permalink(repo, "main.ts"), null);
  });

  test("the remote that has the commit, not the first one", async () => {
    git(repo, "remote", "add", "origin", "https://github.com/up/repo");
    assert.equal(await permalink(repo, "old.ts"), at(pushed, "old.ts"));
  });

  test("a shallow clone with an unpushed commit", async () => {
    const shallow = join(bare, "..", "shallow");
    git(base, "clone", "-q", "--depth=1", `file://${bare}`, shallow);
    git(shallow, "remote", "set-url", "origin", URL);
    writeFileSync(join(shallow, "new.ts"), "x\n");
    git(shallow, "add", "-A");
    git(shallow, "commit", "-qm", "new");
    assert.equal(await permalink(shallow, "old.ts"), at(pushed, "old.ts"));
    assert.equal(await permalink(shallow, "new.ts"), null);
  });

  test("none without a GitHub remote", async () => {
    git(repo, "remote", "set-url", "hub", "https://gitlab.com/own/repo");
    assert.equal(await permalink(repo, "old.ts"), null);
  });
});

describe("githubRepo", () => {
  test("reads every spelling, and leaves credentials behind", () => {
    for (const url of [
      "git@github.com:own/repo.git",
      "https://github.com/own/repo",
      "https://user:token@github.com/own/repo.git/",
      "ssh://git@github.com/own/repo",
      "ssh://git@ssh.github.com:443/own/repo.git",
    ])
      assert.deepEqual(githubRepo(url), { owner: "own", repo: "repo" });
  });

  test("another host is not GitHub", () => {
    for (const url of [
      "https://gitlab.com/own/repo",
      "https://github.com.evil.example/own/repo",
      "/tmp/github.com/own/repo",
    ])
      assert.equal(githubRepo(url), null);
  });
});

describe("a pull request's permalink", () => {
  const ref = { owner: "own", repo: "repo" };
  const head = "a".repeat(40);
  const from = "b".repeat(40);
  const file = (
    path: string,
    status: PullFile["status"],
    patch: string | null = null,
  ): PullFile => ({
    path,
    previousPath: null,
    status,
    additions: 0,
    deletions: 0,
    patch,
  });
  const source = {
    files: [
      file("src/a.ts", "modified"),
      file("src/gone.ts", "removed"),
      file("lib/gone.ts", "removed"),
      file("sub", "modified", `-Subproject commit ${head}\n`),
    ],
    headSha: head,
    baseSha: from,
  };
  const link = (path: string) => pullPermalink(ref, source, path);

  test("is at its head, and at its base for what it deletes", () => {
    assert.equal(link("src/a.ts"), at(head, "src/a.ts"));
    assert.equal(link("src/"), at(head, "src", "tree"));
    assert.equal(link("src/gone.ts"), at(from, "src/gone.ts"));
    assert.equal(link("lib/"), at(from, "lib", "tree"));
  });

  test("is none for a submodule or a missing commit", () => {
    assert.equal(link("sub"), null);
    assert.equal(
      pullPermalink(ref, { ...source, baseSha: "" }, "src/gone.ts"),
      null,
    );
  });

  test("never holds a dot segment or a short commit", () => {
    assert.equal(permalinkUrl(ref, head, "../x", "blob"), null);
    assert.equal(permalinkUrl(ref, "abc1234", "x", "blob"), null);
  });
});
