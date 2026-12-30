// Run with `bun test ./electron/main/git/ignore.test.ts`.
//
// FE-283: an ignore rule made from a path, and added to a real repository in
// a temp folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { ignorePath, ignoreRule, isIgnorable, ruleToAppend } from "./ignore";

const base = realpathSync(mkdtempSync(join(tmpdir(), "ignore-")));
let repo = "";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      ...[
        "user.name=T",
        "user.email=t@example.com",
        "commit.gpgsign=false",
        "core.excludesFile=/dev/null",
      ].flatMap((setting) => ["-c", setting]),
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
}

const write = (path: string, text = "x\n") =>
  writeFileSync(join(repo, path), text);
const read = (path: string) => readFileSync(join(repo, path), "utf8");
const untracked = () =>
  git(repo, "ls-files", "-z", "--others", "--exclude-standard")
    .split("\0")
    .filter((path) => path && path !== ".gitignore")
    .sort();

beforeEach(() => {
  repo = mkdtempSync(join(base, "repo-"));
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "src"));
  write("src/a.ts");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
});

after(() => rmSync(base, { recursive: true, force: true }));

describe("ignoreRule", () => {
  test("is anchored, and a folder's ends with a slash", () => {
    assert.equal(ignoreRule("docs/a.md", false), "/docs/a.md");
    assert.equal(ignoreRule("dist", true), "/dist/");
  });

  test("escapes what gitignore gives a meaning", () => {
    assert.equal(ignoreRule("a*b?.md", false), "/a\\*b\\?.md");
    assert.equal(ignoreRule("[id]/x", false), "/\\[id\\]/x");
    assert.equal(ignoreRule("back\\slash", false), "/back\\\\slash");
    assert.equal(ignoreRule("two  ", false), "/two\\ \\ ");
    // Inside the slashes these mean nothing.
    assert.equal(ignoreRule("two  ", true), "/two  /");
    assert.equal(ignoreRule("#a", false), "/#a");
    assert.equal(ignoreRule("!a", false), "/!a");
  });

  test("refuses a name with a line break", () => {
    assert.throws(() => ignoreRule("a\nb", false), /line break/);
    assert.throws(() => ignoreRule("a\r", false), /line break/);
  });
});

describe("ruleToAppend", () => {
  const append = (before: string) => ruleToAppend(Buffer.from(before), "/x");

  test("puts the rule on a line of its own", () => {
    assert.equal(append(""), "/x\n");
    assert.equal(append("a\n"), "/x\n");
    assert.equal(append("a"), "\n/x\n");
  });

  test("keeps the file's line ending", () => {
    assert.equal(append("a\r\nb\r\n"), "/x\r\n");
    assert.equal(append("a\r\nb"), "\r\n/x\r\n");
  });

  test("adds nothing when the line is there", () => {
    assert.equal(append("/x"), null);
    assert.equal(append("a\r\n/x\r\nb"), null);
    assert.equal(append("\uFEFF/x\n"), null);
    assert.equal(append("/x/y\n#/x\n"), "/x\n");
  });
});

describe("ignorePath", () => {
  test("ignores exactly the path named, whatever its name", async () => {
    const names = [
      "#a",
      "!a",
      "a*b",
      "q?x",
      "[ab]c",
      "back\\s",
      "sp  ",
      " lead",
      "é",
      ":(top)x",
      "-dash",
    ];
    const near = ["ac", "axxb", "bc", "backs", "qzx"];
    for (const name of [...names, ...near]) write(name);
    for (const folder of ["d [1]", "d 1"]) {
      mkdirSync(join(repo, folder));
      write(`${folder}/in`);
    }
    for (const name of [...names, "d [1]/"])
      assert.deepEqual(await ignorePath(repo, name, "gitignore"), {
        kind: "ignored",
      });
    assert.deepEqual(untracked(), [...near, "d 1/in"].sort());
  });

  test("adds a rule once, also for two presses at once", async () => {
    write("a.log");
    await Promise.all([
      ignorePath(repo, "a.log", "gitignore"),
      ignorePath(repo, "a.log", "gitignore"),
    ]);
    await ignorePath(repo, "a.log", "gitignore");
    // Ignored already: the other file needs no rule.
    await ignorePath(repo, "a.log", "exclude");
    assert.equal(read(".gitignore"), "/a.log\n");
    assert.doesNotMatch(read(".git/info/exclude"), /a\.log/);
  });

  test("leaves the file's own lines and mode alone", async () => {
    // Latin-1, which decoding as UTF-8 and writing back would damage.
    const before = Buffer.from("caf\xe9\r\nlast", "latin1");
    writeFileSync(join(repo, ".gitignore"), before);
    chmodSync(join(repo, ".gitignore"), 0o600);
    write("a.log");
    await ignorePath(repo, "a.log", "gitignore");
    assert.equal(
      readFileSync(join(repo, ".gitignore"), "latin1"),
      "caf\xe9\r\nlast\r\n/a.log\r\n",
    );
    assert.equal(statSync(join(repo, ".gitignore")).mode & 0o777, 0o600);
  });

  test("refuses what git tracks, a folder with a tracked file too", async () => {
    write("src/new.ts");
    assert.equal(await isIgnorable(repo, "src/a.ts"), false);
    assert.equal(await isIgnorable(repo, "src/"), false);
    assert.equal(await isIgnorable(repo, "src/new.ts"), true);
    await assert.rejects(ignorePath(repo, "src/", "exclude"), /tracks it/);
  });

  test("refuses a path that is gone, outside or in .git", async () => {
    assert.equal(await isIgnorable(repo, "gone"), false);
    await assert.rejects(ignorePath(repo, "gone", "gitignore"), /not there/);
    for (const path of ["../x", "/etc/hosts", ".git/config", "a//b"])
      await assert.rejects(ignorePath(repo, path, "gitignore"));
  });

  test("says which rule wins over the new one, and adds it once", async () => {
    write("src/.gitignore", "\n!*.md\n");
    write("src/k.md");
    const kept = {
      kind: "kept",
      by: { file: "src/.gitignore", line: 2, rule: "!*.md" },
    };
    assert.deepEqual(await ignorePath(repo, "src/k.md", "gitignore"), kept);
    assert.deepEqual(await ignorePath(repo, "src/k.md", "gitignore"), kept);
    assert.equal(read(".gitignore"), "/src/k.md\n");
  });

  test("uses the shared exclude file in a linked worktree", async () => {
    const linked = join(base, "linked");
    git(repo, "worktree", "add", "-q", linked);
    rmSync(join(repo, ".git/info"), { recursive: true, force: true });
    writeFileSync(join(linked, "only.txt"), "x\n");
    await ignorePath(linked, "only.txt", "exclude");
    assert.equal(read(".git/info/exclude"), "/only.txt\n");
    assert.equal(git(linked, "status", "--porcelain"), "");
  });

  test("never writes through a link out of the repository", async () => {
    const outside = mkdtempSync(join(base, "outside-"));
    writeFileSync(join(outside, "rules"), "keep\n");
    symlinkSync(join(outside, "rules"), join(repo, ".gitignore"));
    rmSync(join(repo, ".git/info"), { recursive: true, force: true });
    symlinkSync(outside, join(repo, ".git/info"));
    write("a.log");
    await assert.rejects(
      ignorePath(repo, "a.log", "gitignore"),
      /symbolic link/,
    );
    await assert.rejects(ignorePath(repo, "a.log", "exclude"), /outside/);
    assert.deepEqual(readdirSync(outside), ["rules"]);
    assert.equal(readFileSync(join(outside, "rules"), "utf8"), "keep\n");
  });
});
