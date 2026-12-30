// Run with `bun test ./electron/main/git/file-history.test.ts`.
//
// BE-66, FE-282: a path's commits, read from a real repository in a temp
// folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  fileCommits,
  followFile,
  parseFileLog,
  parseFollowedLog,
  pathInFolder,
} from "./file-history";

let base = "";
let repo = "";
const home = process.env.LANEWORK_HOME;

function git(...args: string[]): void {
  execFileSync(
    "git",
    [
      ...[
        "user.name=T",
        "user.email=t@example.com",
        "commit.gpgsign=false",
      ].flatMap((setting) => ["-c", setting]),
      ...args,
    ],
    { cwd: repo, stdio: "ignore" },
  );
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "-m", message);
}

before(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "file-history-")));
  process.env.LANEWORK_HOME = join(base, "home");
  repo = join(base, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git("init", "-q");
  writeFileSync(join(repo, "src/a.ts"), "one\ntwo\nthree\nfour\n");
  writeFileSync(join(repo, "--all"), "x\n");
  commit("feat: first (FE-01)");
  renameSync(join(repo, "src/a.ts"), join(repo, "src/b.ts"));
  commit("refactor: move it (FE-02)");
  writeFileSync(join(repo, "src/b.ts"), "one\ntwo\nthree\nfour\nfive\n");
  commit("fix: grow it (FE-03)");
  writeFileSync(join(repo, "new.ts"), "x\n");
  writeFileSync(join(base, "secret.ts"), "x\n");
  symlinkSync(base, join(repo, "out"));
  symlinkSync(join(repo, "src/b.ts"), join(repo, "link.ts"));
});

after(() => {
  if (home === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = home;
  rmSync(base, { recursive: true, force: true });
});

const subjects = async (path: string, limit = 15) =>
  (await fileCommits(repo, path, limit)).commits.map((c) => c.subject);

describe("fileCommits", () => {
  test("a renamed file keeps its history, newest first", async () => {
    assert.deepEqual(await subjects("src/b.ts"), [
      "fix: grow it (FE-03)",
      "refactor: move it (FE-02)",
      "feat: first (FE-01)",
    ]);
  });

  test("the limit holds, and says older commits exist", async () => {
    const found = await fileCommits(repo, "src/b.ts", 2);
    assert.equal(found.commits.length, 2);
    assert.equal(found.more, true);
  });

  test("an absolute path and a link inside the folder read the file", async () => {
    assert.equal((await subjects(join(repo, "src/b.ts"))).length, 3);
    assert.equal((await subjects("link.ts")).length, 3);
  });

  test("a path that looks like an option or a pattern is a path", async () => {
    assert.deepEqual(await subjects("--all"), ["feat: first (FE-01)"]);
    assert.deepEqual(await subjects("src/*"), []);
    assert.deepEqual(await subjects(":(top)src"), []);
  });

  test("untracked, missing and deleted paths are told apart", async () => {
    const untracked = await fileCommits(repo, "new.ts", 15);
    assert.deepEqual([untracked.commits.length, untracked.exists], [0, true]);
    const missing = await fileCommits(repo, "nope/x.ts", 15);
    assert.deepEqual([missing.commits.length, missing.exists], [0, false]);
    const moved = await fileCommits(repo, "src/a.ts", 15);
    assert.deepEqual([moved.commits.length, moved.exists], [2, false]);
  });

  test("a path that leaves the folder is refused, through a symlink too", async () => {
    for (const path of ["../secret.ts", "/etc/hosts", "out/secret.ts", "out"])
      await assert.rejects(pathInFolder(repo, path), /outside/, path);
    // A name that only starts with two dots stays inside.
    assert.equal((await pathInFolder(repo, "..x")).path, "..x");
  });
});

describe("followFile, for View History (FE-282)", () => {
  test("each commit has the file's path at that commit", async () => {
    const { commits, more } = await followFile(repo, "src/b.ts", 50);
    assert.deepEqual(
      commits.map(({ subject, path }) => [subject, path]),
      [
        ["fix: grow it (FE-03)", "src/b.ts"],
        ["refactor: move it (FE-02)", "src/b.ts"],
        ["feat: first (FE-01)", "src/a.ts"],
      ],
    );
    assert.equal(more, false);
    assert.equal(commits[0]?.sha.length, 40);
    assert.equal(commits[0]?.authorEmail, "t@example.com");
    assert.ok(Number.isFinite(commits[0]?.at));
  });

  test("a larger limit answers the same commits and then older ones", async () => {
    const one = await followFile(repo, "src/b.ts", 1);
    const two = await followFile(repo, "src/b.ts", 2);
    assert.deepEqual([one.commits.length, one.more], [1, true]);
    assert.deepEqual([two.commits.length, two.more], [2, true]);
    assert.equal(two.commits[0]?.sha, one.commits[0]?.sha);
  });

  test("a name no longer on disk has its commits; an untracked file none", async () => {
    assert.equal((await followFile(repo, "src/a.ts", 50)).commits.length, 2);
    assert.deepEqual((await followFile(repo, "new.ts", 50)).commits, []);
  });

  test("a path outside the repository is refused", async () => {
    for (const path of ["", "../secret.ts", "src/../../x", "/etc/hosts"])
      await assert.rejects(followFile(repo, path, 1), /not in this/, path);
  });
});

test("parseFollowedLog: renames, and a commit git names no file under", () => {
  const row = (sha: string, body = "") => [
    sha,
    sha.slice(0, 2),
    "A",
    "a@example.com",
    "2026-01-02T10:00:00+07:00",
    "2026-01-03T00:00:00Z",
    "s",
    body,
  ];
  const log = [
    ...row("aaaa", "why\n"),
    "\nM",
    "new.ts",
    ...row("bbbb"),
    "\nR090",
    "old.ts",
    "new.ts",
    ...row("cccc"),
    ...row("dddd"),
    "\nA",
    "old.ts",
    "",
  ].join("\0");
  const commits = parseFollowedLog(log, "new.ts");
  assert.deepEqual(
    commits.map(({ sha, path }) => [sha, path]),
    [
      ["aaaa", "new.ts"],
      ["bbbb", "new.ts"],
      ["cccc", "old.ts"],
      ["dddd", "old.ts"],
    ],
  );
  assert.equal(commits[0]?.body, "why");
  assert.equal(commits[0]?.at, Date.parse("2026-01-02T03:00:00Z"));
});

test("parseFileLog: the body's own line breaks and separators stay in it", () => {
  const row = ["abc", "2026-01-02T10:00:00+07:00", "2026-01-03T00:00:00Z"];
  const log = [...row, "s1", "a\n\x1eb", ...row, "s2", "", ""].join("\0");
  const [first, second, none] = parseFileLog(log);
  assert.equal(first?.body, "a\n\x1eb");
  assert.equal(first?.day, "2026-01-02");
  assert.equal(first?.at, Date.parse("2026-01-02T03:00:00Z"));
  assert.equal(second?.subject, "s2");
  assert.equal(none, undefined);
});
