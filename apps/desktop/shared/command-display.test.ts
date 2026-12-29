// Run with `bun test ./shared/command-display.test.ts` from apps/desktop.
// FE-235: the Bash permission prompt shows a command as readable steps. The
// parser only cuts and labels: whatever it returns must join back into the
// input character for character.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addTarget,
  COMMAND_DISPLAY_MAX,
  commandTitle,
  countsNow,
  displayCommand,
  extraFlags,
  layoutSteps,
  type MessageSpan,
  messageText,
  runsOnFailure,
  shownFolder,
} from "./command-display";

const joined = (input: string) =>
  displayCommand(input)
    .steps.map((s) => s.text + s.sep)
    .join("");

function read(input: string) {
  const out = displayCommand(input);
  assert.equal(joined(input), input, "round trip");
  for (const s of out.steps) assert.equal(input.slice(s.start, s.end), s.text);
  return out;
}

const heredoc = (tail: string) =>
  [
    "git commit -q -F - <<'EOF'",
    "feat(desktop): readable commands",
    "",
    "Shows git steps one per line.",
    "",
    "Co-Authored-By: Claude <noreply@anthropic.com>",
    "Signed-off-by: Pat <pat@example.com>",
    "EOF",
    tail,
  ].join("\n");

test("one plain command is one step with no labels", () => {
  const out = read("git status");
  assert.equal(out.ok, true);
  assert.equal(out.steps.length, 1);
  assert.deepEqual(out.steps[0].risk, []);
  assert.equal(out.steps[0].message, undefined);
});

test("a chain splits at && and labels the push", () => {
  const out = read(
    'git add a.ts b.ts && git commit -m "fix: x" && git push origin main && git log --oneline -1',
  );
  assert.deepEqual(
    out.steps.map((s) => s.text),
    [
      "git add a.ts b.ts",
      'git commit -m "fix: x"',
      "git push origin main",
      "git log --oneline -1",
    ],
  );
  assert.equal(out.steps[0].sep, " && ");
  assert.deepEqual(out.steps[2].risk, ["push"]);
  // A -m message has no block: the step line holds it.
  assert.equal(out.steps[1].message, undefined);
  assert.equal(out.steps[1].text, 'git commit -m "fix: x"');
});

test("a heredoc commit keeps its message as one block, then the push", () => {
  const input = `git add a.ts && ${heredoc("git push -q origin main")}`;
  const out = read(input);
  assert.deepEqual(
    out.steps.map((s) => s.text.split("\n")[0]),
    ["git add a.ts", "git commit -q -F - <<'EOF'", "git push -q origin main"],
  );
  const commit = out.steps[1];
  const message = commit.message;
  if (!message) throw new Error("the commit step has no message");
  assert.equal(
    message.text,
    [
      "feat(desktop): readable commands",
      "",
      "Shows git steps one per line.",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
      "Signed-off-by: Pat <pat@example.com>",
      "",
    ].join("\n"),
  );
  // The step's own text and its block make the step again.
  assert.equal(
    input.slice(commit.start, message.start) +
      input.slice(message.start, message.end) +
      input.slice(message.end, commit.end),
    commit.text,
  );
  assert.equal(input.slice(message.end, commit.end), "EOF");
  assert.equal(commit.sep, "\n");
  assert.deepEqual(out.steps[2].risk, ["push"]);
});

test("a line that starts with && after the end marker still splits", () => {
  const out = read(heredoc("&& git push -q origin main"));
  assert.equal(out.steps.length, 2);
  assert.equal(out.steps[1].text, "git push -q origin main");
  assert.equal(out.steps[0].sep, "\n&& ");
});

test("the push line may chain more after the heredoc", () => {
  const out = read(heredoc("git push -q origin main && git log --oneline -1"));
  assert.deepEqual(
    out.steps.map((s) => s.text.split("\n")[0]),
    [
      "git commit -q -F - <<'EOF'",
      "git push -q origin main",
      "git log --oneline -1",
    ],
  );
  assert.deepEqual(out.steps[1].risk, ["push"]);
  assert.deepEqual(out.steps[2].risk, []);
});

test("several -m values stay in one step, with no message block", () => {
  const out = read(
    'git commit -m "subject" -m "body line" -m "Co-Authored-By: Claude <noreply@anthropic.com>"',
  );
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].message, undefined);
});

test("risky git steps are named", () => {
  assert.deepEqual(
    read("git push --force-with-lease -u origin feature/x").steps[0].risk,
    ["push", "force push"],
  );
  assert.deepEqual(read("git push origin --delete old").steps[0].risk, [
    "push",
    "branch delete",
  ]);
  assert.deepEqual(read("git push --tags").steps[0].risk, ["push", "tag"]);
  assert.deepEqual(read("git push -f origin main").steps[0].risk, [
    "push",
    "force push",
  ]);
  assert.deepEqual(read("git push origin +main").steps[0].risk, [
    "push",
    "force push",
  ]);
  assert.deepEqual(read("git -C ../x push origin :old").steps[0].risk, [
    "push",
    "branch delete",
  ]);
  assert.deepEqual(read("git reset --hard HEAD~1").steps[0].risk, [
    "reset --hard",
  ]);
  assert.deepEqual(read("git clean -fd").steps[0].risk, ["clean -f"]);
  assert.deepEqual(read("git branch -D old").steps[0].risk, ["branch delete"]);
  assert.deepEqual(read("git rebase main").steps[0].risk, ["rewrites history"]);
  assert.deepEqual(read("git commit --amend --no-edit").steps[0].risk, [
    "rewrites history",
  ]);
  assert.deepEqual(read("gh release create v1").steps[0].risk, ["release"]);
  assert.deepEqual(read("mise run release:bump patch").steps[0].risk, [
    "release",
  ]);
});

test("a pipe stays inside its step; ; and newlines split", () => {
  const out = read("git log | head -3; ls\npwd");
  assert.deepEqual(
    out.steps.map((s) => s.text),
    ["git log | head -3", "ls", "pwd"],
  );
});

test("an operator inside quotes or $( ) does not split", () => {
  const out = read("echo \"a && b\" && echo $(x && y) && echo '; z'");
  assert.equal(out.steps.length, 3);
});

test("an unclosed quote falls back to one verbatim step", () => {
  const input = 'git commit -m "oops && git push';
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].text, input);
  assert.deepEqual(out.steps[0].risk, []);
});

test("a heredoc without its end marker falls back", () => {
  const input = "git commit -F - <<'EOF'\nsubject\n\nbody\n";
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].text, input);
});

test("an unclosed $( ) falls back", () => {
  assert.equal(read("echo $(date && ls").ok, false);
});

test("a command that is not git splits with no labels", () => {
  const out = read("bun run build && ls dist");
  assert.equal(out.ok, true);
  assert.equal(out.steps.length, 2);
  assert.deepEqual(
    out.steps.map((s) => s.risk),
    [[], []],
  );
  assert.equal(out.steps[0].message, undefined);
});

test("a command over the limit falls back", () => {
  const input = `echo ${"x".repeat(5000 - 5)}`;
  assert.equal(input.length, 5000);
  assert.ok(input.length > COMMAND_DISPLAY_MAX);
  const out = read(input);
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
});

// Message ranges: colour only, every character stays, in order.
function spansOf(input: string): [string, string][] | undefined {
  const step = read(input).steps.find((x) => x.spans);
  if (!step?.spans) return undefined;
  const sp: MessageSpan[] = step.spans;
  const first = sp[0].start;
  const last = sp[sp.length - 1].end;
  const rebuilt = sp.map((x) => input.slice(x.start, x.end)).join("");
  assert.equal(rebuilt, input.slice(first, last), "spans join to their region");
  sp.forEach((x, i) => {
    if (i) assert.equal(x.start, sp[i - 1].end, "contiguous");
  });
  return sp.map((x) => [x.kind, input.slice(x.start, x.end)]);
}

const BS = "\\"; // one backslash

test("-m with a literal backslash-n is not split into lines", () => {
  const input = `git commit -q -m "feat(ui): add x${BS}n${BS}nCo-Authored-By: Claude <a@b.c>"`;
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "feat(ui):"]);
  assert.ok(!sp?.some(([k]) => k === "key"));
  assert.equal(
    sp?.map(([, v]) => v).join(""),
    `feat(ui): add x${BS}n${BS}nCo-Authored-By: Claude <a@b.c>`,
  );
});

test("-m with real newlines marks the trailer key and value", () => {
  const input =
    'git add docs/x.md && git commit -q -m "docs: explain the hook\n\nCo-Authored-By: Claude <n@a.com>" && git log --oneline -1';
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "docs:"]);
  assert.ok(sp?.some(([k, v]) => k === "key" && v === "Co-Authored-By:"));
  assert.ok(sp?.some(([k, v]) => k === "value" && v === " Claude <n@a.com>"));
});

test("-m in single quotes is read the same way", () => {
  const sp = spansOf("git commit -m 'fix: the thing'");
  assert.deepEqual(sp?.[0], ["type", "fix:"]);
  assert.deepEqual(sp?.[1], ["text", " the thing"]);
});

test("conventional subject: scope and breaking mark are one type range", () => {
  assert.deepEqual(spansOf('git commit -m "feat(desktop)!: x"')?.[0], [
    "type",
    "feat(desktop)!:",
  ]);
  const plain = spansOf('git commit -m "Update the readme: now"');
  assert.ok(plain && !plain.some(([k]) => k === "type"));
});

test("heredoc message: bullets, code, bold and trailers", () => {
  const input = [
    "git commit -q -F - <<'EOF'",
    "feat(x): y",
    "",
    "# Why",
    "- uses `code` here",
    "* a **bold** word",
    "",
    "Co-Authored-By: Claude <noreply@anthropic.com>",
    "EOF",
    "git push origin main",
  ].join("\n");
  const sp = spansOf(input);
  assert.deepEqual(sp?.[0], ["type", "feat(x):"]);
  const has = (k: string, v: string) =>
    sp?.some(([a, b]) => a === k && b === v);
  assert.ok(has("heading", "# Why"));
  assert.equal(sp?.filter(([k]) => k === "bullet").length, 2);
  assert.ok(has("code", "`code`"));
  assert.ok(has("bold", "**bold**"));
  assert.ok(has("key", "Co-Authored-By:"));
  assert.ok(has("value", " Claude <noreply@anthropic.com>"));
  const step = displayCommand(input).steps[0];
  assert.equal(step.spans?.[0].start, step.message?.start);
  assert.equal(step.spans?.[step.spans.length - 1].end, step.message?.end);
});

test("odd quoting gets no ranges", () => {
  for (const input of [
    "git commit -m $'feat: a\\nb'",
    'git commit -m "$MSG"',
    'git commit -m "fix: $(date)"',
    'git commit -m "fix: `x`"',
    // One message that cannot be read: the others are not shown as the whole.
    'git commit -m "a" -m "$MSG"',
    'git commit -m "a" -m b',
    'git commit -m "a" -mfix README.md',
    'git commit -m "a"b',
    "git commit --amend --no-edit",
    "git status",
  ])
    assert.equal(spansOf(input), undefined, input);
});

// The card title for a git command.
const title = (input: string) =>
  commandTitle(displayCommand(input).steps)?.text ?? null;

test("git title: one writing step", () => {
  assert.equal(title('git commit -m "fix: x"'), "Commit");
  assert.equal(title("git pull --rebase"), "Pull");
  assert.equal(title("git checkout x"), "Checkout");
  assert.equal(title("git stash"), "Stash");
});

test("git title: steps join in order, deduplicated", () => {
  assert.equal(
    title('git add a && git commit -m "x" && git push origin main'),
    "Commit and push",
  );
  assert.equal(title("git add a && git add b && git commit -m x"), "Commit");
  // Read-only steps add nothing beside a writing one.
  assert.equal(
    title(
      "git add a && git commit -m x && git log --oneline -1 && git status --short",
    ),
    "Commit",
  );
  // What matters stands first; an add after the last commit is still said.
  assert.equal(
    title("git pull && git add a && git commit -m x && git push"),
    "Commit, push and pull",
  );
  assert.equal(title("git commit -m x && git add b"), "Commit and add");
});

test("git title: a force push, a hard reset and a delete are said", () => {
  for (const cmd of [
    "git push --force-with-lease -u origin feature/x",
    "git push -f origin main",
    "git push origin +main",
    "git push --force origin main",
  ])
    assert.equal(title(cmd), "Force push", cmd);
  assert.equal(title("git reset --hard HEAD~1"), "Hard reset");
  assert.equal(title("git reset HEAD file"), "Reset");
  assert.equal(title("git push origin --delete old"), "Push and delete branch");
  assert.equal(title("git push --tags"), "Push tags");
  assert.equal(title("git commit --amend --no-edit"), "Amend");
  assert.equal(title("git rebase main"), "Rebase");
});

test("git title: read-only chains", () => {
  assert.equal(title("git status"), "Git status");
  assert.equal(title("git log --oneline -3"), "Git log");
  assert.equal(title("git branch"), "Git branch");
  assert.equal(title("git status && git diff"), "Read git state");
  assert.equal(title("git stash list"), "Git stash");
});

test("git title: more than three verbs keep every risky one", () => {
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git tag v1 && git fetch",
    ),
    "Commit, tag, pull and 2 more",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git push origin main",
    ),
    "Commit, push, pull and 1 more",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git fetch && git merge dev && git push -f origin main",
    ),
    "Commit, force push, fetch and 1 more",
  );
});

test("git title: non-git steps are counted at the end, a risky one is a verb", () => {
  assert.equal(
    title("cd x && git commit -m y && bun run build"),
    "Commit, plus 1 other step",
  );
  assert.equal(title("git add a && make"), "Add, plus 1 other step");
  // A read never titles a command that does something else (FE-300).
  assert.equal(title("git status && ls"), null);
  assert.equal(title("make && git status && git diff"), null);
  assert.equal(
    title("git push origin main && mise run release:bump patch"),
    "Push and release",
  );
  assert.equal(
    title(
      "git add a && git commit -m x && git pull && git merge dev && git push -f o m && ls",
    ),
    "Commit, force push, pull and 1 more, plus 1 other step",
  );
});

// FE-300: what a command does to files.
const about = (input: string) => {
  const found = commandTitle(read(input).steps);
  return found && [found.about, found.path];
};
const PERL = String.raw`perl -0pi -e 's/\A# fnvoice\n\n/# fnvoice\n\nWebsite: https:\/\/youtube.com\n\n/' README.md && head -4 README.md && git diff --stat`;

test("file title: the user's three commands", () => {
  for (const [input, want] of [
    [PERL, "Edit README.md with perl, plus 2 other steps"],
    ["rm a.html && git status --short", "Delete a.html, plus 1 other step"],
    [
      "cat > README.md <<'EOF'\n# x `a` $(b) > c\nEOF\ngit diff --stat",
      "Write README.md, plus 1 other step",
    ],
  ]) {
    assert.equal(title(input), want);
    // The read the title counts is a line of the body.
    const all = read(input).steps.map((_, i) => i);
    assert.deepEqual(layout(input), [`only ${all}`]);
  }
});

test("file title: redirects and tee", () => {
  for (const [input, want] of [
    ["echo a > f.txt", "Write f.txt"],
    ["echo a>|f.txt", "Write f.txt"],
    ["> f.txt", "Write f.txt"],
    ["echo hi >> docs/notes.md", "Append to notes.md"],
    ["echo a | tee f.txt", "Write f.txt"],
    ["echo a | tee -a f.txt > /dev/null", "Append to f.txt"],
    ["echo a | tee a b", "Write 2 files"],
    ["make > build.log 2>&1", "Write build.log with make"],
    ["make 2>&1 | tee build.log", "Write build.log with make"],
    ["curl -s https://x.dev &> f.txt", "Write f.txt with curl"],
    ["git diff > a.patch", "Write a.patch with git"],
    ["echo a > f && echo b >> f", "Write f"],
  ])
    assert.equal(title(input), want, input);
  for (const input of [
    "echo a > /dev/null",
    "make 2>&1",
    "make >&2",
    "make 2> err.log",
    "echo a 3> f",
    "echo a <> f",
    "wc -l < f",
    "echo '> f'",
  ])
    assert.equal(title(input), null, input);
});

test("file title: editors in place", () => {
  for (const [input, want] of [
    ["sed -i '' 's/a/b/' src/x.ts", "Edit x.ts with sed"],
    ["sed -i 's/a/b/' x.ts", "Edit x.ts with sed"],
    ["sed -i.bak 's/a/b/' x.ts", "Edit x.ts with sed"],
    ["sed -E -i '' 's/a/b/' x.ts", "Edit x.ts with sed"],
    ["sed -i '' -e 's/a/b/' -e 's/c/d/' x.ts y.ts", "Edit 2 files with sed"],
    ["sed -ni '1,3p' x.ts", "Edit x.ts with sed"],
    ["LC_ALL=C sed -i '' 's/a/b/' x.ts", "Edit x.ts with sed"],
    ["perl -pi -e 's/a/b/' x.ts", "Edit x.ts with perl"],
    ["perl -i.bak -pe 's/a/b/g' x.ts", "Edit x.ts with perl"],
    ["perl -0777 -i -pe 's/how/open the/' x.ts", "Edit x.ts with perl"],
  ])
    assert.equal(title(input), want, input);
  for (const input of [
    "sed 's/a/b/' x.ts",
    "sed -n '1,3p' x.ts",
    "sed -i -f all.sed x.ts",
    // These write another file, or run a program.
    "sed -i '' 's/a/b/w other' x.ts",
    "sed -i '1e rm x' x.ts",
    "perl -pi all.pl x.ts",
    "perl -pi -e 'unlink glob(\"x\")' x.ts",
    "perl -pi -e 'system ls' x.ts",
    "perl -pi -e 's/a/`ls`/e' x.ts",
    "perl -pi -e '`rm y`' x.ts",
    "perl -pi -e 'BEGIN { @ARGV = (1) }' x.ts",
    "perl -MFoo -pi -e 's/a/b/' x.ts",
    "perl -ne 'print' x.ts",
  ])
    assert.equal(title(input), null, input);
});

test("file title: delete, move, copy and the rest", () => {
  for (const [input, want] of [
    ["rm -f src/a.ts", "Delete a.ts"],
    ["rm a b c", "Delete 3 files"],
    ["rm a && rm ./a && rm b", "Delete 2 files"],
    ["rm a && cd x && rm a", "Delete 2 files, plus 1 other step"],
    ["rm -rf dist/", "Delete dist"],
    ["rm -rf dist out", "Delete 2 items"],
    ["rm -rf /", "Delete /"],
    ["rm -rf ../..", "Delete ../.."],
    ["mv a.ts b.ts", "Move a.ts to b.ts"],
    ["mv src/a.ts lib/a.ts", "Move src/a.ts to lib/a.ts"],
    ["mv a b lib/", "Move 2 items to lib"],
    ["cp a.ts b.ts", "Copy a.ts to b.ts"],
    ["touch a.ts", "Touch a.ts"],
    ["truncate -s 0 a.log", "Truncate a.log"],
    ["ln -sf a b", "Link b to a"],
    ["jq . a.json > t && mv t a.json", "Write t and move t to a.json"],
    ["rm 'my file.md'", "Delete “my file.md”"],
    ["rm 'a, plus 0 other steps'", "Delete “a, plus 0 other steps”"],
  ])
    assert.equal(title(input), want, input);
});

test("file title: beside git, what matters first", () => {
  for (const [input, want] of [
    [
      "rm a && git add . && git commit -m x && git push",
      "Commit, push and delete a",
    ],
    ["git fetch && rm a", "Delete a and fetch"],
    ["git rm a && git mv b c", "Remove and move"],
    [
      "git pull && git fetch && rm a && echo > b && touch c && git push",
      "Push, delete a, write b, touch c and 2 more",
    ],
    ["rm a && bun run deploy", "Deploy and delete a"],
    ["rm a && git log | grep x", "Delete a, plus 1 other step"],
    ["rm a && git push | tee log", null],
    ["make && git status", null],
    ["git diff > $F", null],
    ["git status || git diff > f", null],
    ["git diff --output=x", null],
  ] as const)
    assert.equal(title(input), want, input);
  // With no title, or one of files, no read is left out.
  assert.deepEqual(layout("make && git status", false), ["only 0,1"]);
  assert.deepEqual(layout("git push && git status"), ["only 0"]);
});

test("file title: no claim on what cannot be read for sure", () => {
  for (const step of [
    "rm $X",
    'rm "$X/a"',
    "rm *.ts",
    "rm {a,b}",
    "rm ~pat/a",
    "rm '~'",
    "rm $(ls)",
    "rm `ls`",
    "rm $'a\\nb'",
    'cat > "$F"',
    "echo $(date) > f",
    "cat > f <<EOF\n$(rm x)\nEOF",
    "(rm a)",
    "rm a & rm b",
    "rm a | make",
    "sudo rm a",
    "env rm a",
    "eval 'rm a'",
    "sh -c 'rm a'",
    "echo a | xargs rm",
    "find . -exec rm a +",
    "python3 -c 'x' > f",
    "node -e 'x'",
    "./rm a",
    "rm --unknown a",
    "sort -o f f",
    "cp a /dev/disk2",
    "cat a > b | rm c",
  ]) {
    assert.equal(title(step), null, step);
    // Beside a claim it is counted, never dropped.
    const both = `touch z\n${step}`;
    assert.match(title(both) ?? "null", /^(null|Touch z, plus 1 other step)$/);
  }
  for (const input of [
    "test -f a || rm a",
    "if test -f a; then rm a; fi",
    "for f in a; do rm a; done",
    "f() { rm a; }; f",
    "{ rm a; }",
  ])
    assert.equal(title(input), null, input);
  assert.equal(title("rm a || rm b"), "Delete a, plus 1 other step");
});

test("file title: a name that would change how the title reads gets none", () => {
  for (const name of [
    "a\nb",
    "a\tb",
    "a\u202eb",
    "a\u200bb",
    "a\u2066b",
    "a\u00a0b",
    "a\u3164b",
    "\u05d0\u05d1",
    "a”, plus “b",
    "a  b",
    " a",
    "a\rb",
    "a".repeat(81),
  ])
    assert.equal(title(`rm '${name}'`), null, JSON.stringify(name));
  assert.equal(title("rm tệp.md"), "Delete tệp.md");
});

test("file title: its icon follows what it is about", () => {
  assert.deepEqual(about("sed -i '' 's/a/b/' src/x.ts"), ["files", "src/x.ts"]);
  assert.deepEqual(about("rm a.ts"), ["delete", undefined]);
  assert.deepEqual(about("touch a b"), ["files", undefined]);
  assert.deepEqual(about("rm a && git push"), ["git", undefined]);
  assert.deepEqual(about("git diff > a.patch"), ["files", "a.patch"]);
  assert.deepEqual(about("git status"), ["git", undefined]);
});

test("git title: null when there is no git step or it cannot be read", () => {
  assert.equal(title("bun run build && ls dist"), null);
  assert.equal(title('git commit -m "oops && git push'), null);
  assert.equal(title("git log | sh"), null);
  assert.equal(title('git commit -m "$(rm -rf x)"'), null);
  assert.equal(title("x".repeat(COMMAND_DISPLAY_MAX + 1)), null);
});

// What a `git add` step stages.
test("add: literal paths, a separator, quotes", () => {
  assert.deepEqual(addTarget("git add a.ts b/c.ts"), {
    kind: "paths",
    paths: ["a.ts", "b/c.ts"],
  });
  assert.deepEqual(addTarget("git add -f -- -odd.txt a"), {
    kind: "paths",
    paths: ["-odd.txt", "a"],
  });
  assert.deepEqual(addTarget("git add \"my file.md\" 'x y'"), {
    kind: "paths",
    paths: ["my file.md", "x y"],
  });
  assert.deepEqual(addTarget("git add -A src"), {
    kind: "paths",
    paths: ["src"],
  });
});

test("add: everything", () => {
  for (const cmd of [
    "git add .",
    "git add -A",
    "git add --all",
    "git add a .",
    "git add -A -u",
  ])
    assert.deepEqual(addTarget(cmd), { kind: "all" }, cmd);
});

test("add -u never stages untracked files: carried as update", () => {
  assert.deepEqual(addTarget("git add -u"), { kind: "all", update: true });
  assert.deepEqual(addTarget("git add --update ."), {
    kind: "all",
    update: true,
  });
  assert.deepEqual(addTarget("git add -u src/a.ts"), {
    kind: "paths",
    paths: ["src/a.ts"],
    update: true,
  });
  assert.deepEqual(addTarget("git add src/a.ts"), {
    kind: "paths",
    paths: ["src/a.ts"],
  });
});

test("add: a glob is not expanded here", () => {
  assert.deepEqual(addTarget("git add src/*.ts"), {
    kind: "glob",
    paths: ["src/*.ts"],
  });
});

test("add: odd forms read as null", () => {
  for (const cmd of [
    "git add",
    "git add -p",
    "git add -i",
    "git add --chmod=+x a",
    "git add $FILES",
    "git add ~/x",
    "git add :(top)a",
    "git -C other add a",
    "FOO=1 git add a",
    "git commit -m x",
    'git add "oops',
  ])
    assert.equal(addTarget(cmd), null, cmd);
});

test("add on a step: set for a plain add, not past a cd that is not the first step", () => {
  const out = read("git add a && cd x && git add b && git commit -m y");
  assert.deepEqual(out.steps[0].add, { kind: "paths", paths: ["a"] });
  assert.equal(out.steps[2].add, undefined);
  assert.equal(out.steps[3].add, undefined);
  for (const input of [
    "cd x && cd y && git add b",
    "cd $X && git add b",
    "cd x > /dev/null; git add b",
    "FOO=1 cd x; git add b",
    "true || cd x; git add b",
  ])
    assert.equal(read(input).steps.at(-1)?.add, undefined, input);
  const led = read("cd /w/x; set -e\ngit add b");
  assert.equal(led.folder, "/w/x");
  assert.deepEqual(led.steps[2].add, { kind: "paths", paths: ["b"] });
});

// Flags beyond the plain form, shown as labels where a block replaces the step.
test("flags: a plain add and a plain commit have none", () => {
  assert.deepEqual(extraFlags("git add a b"), []);
  assert.deepEqual(extraFlags("git add -- a"), []);
  assert.deepEqual(extraFlags('git commit -m "x"'), []);
  assert.deepEqual(extraFlags('git commit -q -m "x"'), []);
  assert.deepEqual(extraFlags("git commit -q -F - <<'EOF'"), []);
});

test("flags: add", () => {
  assert.deepEqual(extraFlags("git add -f a"), ["force (-f)"]);
  assert.deepEqual(extraFlags("git add -A -v"), ["all (-A)", "verbose"]);
  assert.deepEqual(extraFlags("git add -fN a"), [
    "force (-f)",
    "intent to add",
  ]);
  assert.deepEqual(extraFlags("git add --sparse a"), ["--sparse"]);
});

test("flags: commit", () => {
  assert.deepEqual(extraFlags('git commit --amend --no-verify -m "x"'), [
    "amend",
    "no-verify",
  ]);
  assert.deepEqual(extraFlags('git commit -a -m "x"'), ["all (-a)"]);
  assert.deepEqual(extraFlags('git commit -am "x"'), ["all (-a)"]);
  assert.deepEqual(extraFlags('git commit -s -n -m "x"'), [
    "signoff",
    "no-verify",
  ]);
  assert.deepEqual(extraFlags('git commit -m "x" --cleanup=strip'), [
    "--cleanup=strip",
  ]);
  // A path after commit commits only that file: shown as it is.
  assert.deepEqual(extraFlags('git commit -m "x" src/a.ts'), ["src/a.ts"]);
});

test("flags: not a plain add or commit is null", () => {
  assert.equal(extraFlags("git -C other commit -m x"), null);
  assert.equal(extraFlags("FOO=1 git add a"), null);
  assert.equal(extraFlags("git push origin main"), null);
  assert.equal(extraFlags('git commit -m "oops'), null);
});

test("flags on a step only when its whole text is accounted for", () => {
  const plain = read(
    'git add a && git commit -q --amend -m "x: y" && git push origin main',
  );
  assert.deepEqual(plain.steps[0].flags, []);
  assert.deepEqual(plain.steps[1].flags, ["amend"]);
  assert.equal(plain.steps[2].flags, undefined);
  // A redirect, a comment or a global option keeps the step's own line.
  for (const input of [
    "git add a > /dev/null",
    "git add a # later",
    'git commit -m "x: y" 2>&1',
    'git -c core.x=1 commit -m "x: y"',
    'FOO=1 git commit -m "x: y"',
    'git commit -m "a" -m "$B"',
    "git add a && cd x && git add b",
  ]) {
    const out = read(input);
    const last = out.steps[out.steps.length - 1];
    assert.equal(last.flags, undefined, input);
  }
  const heredocCommit = read(
    "git commit -q -F - <<'EOF'\nfeat: x\nEOF\ngit push origin main",
  );
  assert.deepEqual(heredocCommit.steps[0].flags, []);
  const odd = read("git commit -q -F - <<'EOF' > /dev/null\nfeat: x\nEOF");
  assert.equal(odd.steps[0].flags, undefined);
});

// Read-only steps and the body's layout.
const reads = (input: string) => read(input).steps.map((s) => !!s.readOnly);
const layout = (input: string, titled = true) =>
  layoutSteps(read(input).steps, titled).map((item) =>
    item.kind === "section"
      ? `section ${item.n}/${item.of} adds:${item.adds.join(",")} commit:${item.commit}`
      : item.kind === "lines"
        ? `${item.place ?? "only"} ${item.steps.join(",")}`
        : `${item.kind} ${item.step}`,
  );

test("read-only: plain reads of the listed subcommands", () => {
  for (const input of [
    "git log --oneline -3",
    "git status --short",
    "git status -s -b",
    "git diff --stat HEAD~1",
    "git diff --cached -- src/a.ts",
    "git show --format=%H -s HEAD",
    "git rev-parse --show-toplevel",
    "git ls-files --others --exclude-standard",
    "git branch",
    "git branch -a",
    "git branch -r -v --list",
  ])
    assert.deepEqual(reads(input), [true], input);
});

test("read-only: anything that writes, runs or is unknown is not", () => {
  for (const input of [
    "git diff --output=x",
    "git diff --ext-diff",
    "git show --textconv HEAD",
    "git log --foo",
    "git log -o x",
    "git branch -D x",
    "git branch -m old new",
    "git branch feature",
    "git branch --set-upstream-to=origin/x",
    "git status > out.txt",
    "git log | head",
    "git log $(echo x)",
    "FOO=1 git status",
    "git -C other status",
    "git -c core.pager=x log",
    "git push origin main",
    "git fetch",
    "git stash list",
    "ls",
  ])
    assert.equal(reads(input)[0], false, input);
});

test("layout: reads are hidden beside other steps, kept alone", () => {
  assert.deepEqual(
    layout(
      "git push origin main && git log --oneline -3 && git status --short",
    ),
    ["only 0"],
  );
  assert.deepEqual(layout("git status && git log --oneline"), ["only 0,1"]);
  assert.deepEqual(layout("git diff --output=x && git status"), ["only 0"]);
  assert.deepEqual(layout("git branch -D x && git branch"), ["only 0"]);
  // A folder the title names is not something else to show.
  assert.deepEqual(layout("cd /x && git status"), ["only 1"]);
  // Beside a `||` a read decides what runs.
  assert.deepEqual(layout("git status || git push"), ["only 0,1"]);
});

test("layout: an add and its commit are one section; one commit, one of one", () => {
  assert.deepEqual(
    layout(
      'git add a && git commit -m "feat: x" && git log --oneline -3 && git status --short',
    ),
    ["section 1/1 adds:0 commit:1"],
  );
});

test("layout: two commits are paired in order, a push stays a line", () => {
  assert.deepEqual(
    layout(
      'git add a && git commit -m "feat: a" && git add b && git commit -m "fix: b" && git push origin main',
    ),
    ["section 1/2 adds:0 commit:1", "section 2/2 adds:2 commit:3", "then 4"],
  );
});

test("layout: consecutive adds stack in one section; a bare commit is alone", () => {
  assert.deepEqual(
    layout(
      'git add a && git add b && git commit -m "feat: x" && git commit --amend -m "fix: y"',
    ),
    ["section 1/2 adds:0,1 commit:2", "section 2/2 adds: commit:3"],
  );
});

test("layout: an add with no commit after it, or a changing step between, is not paired", () => {
  assert.deepEqual(layout("git add a && git push origin main"), [
    "files 0",
    "then 1",
  ]);
  assert.deepEqual(layout('git add a && cd x && git commit -m "feat: x"'), [
    "files 0",
    "then 1",
    "message 2",
  ]);
  assert.deepEqual(layout('git add a || git commit -m "feat: x"'), [
    "files 0",
    "message 1",
  ]);
  for (const sep of [" ; ", "\n", "\n\n"])
    assert.deepEqual(layout(`git add a${sep}git commit -m "feat: x"`), [
      "section 1/1 adds:0 commit:1",
    ]);
  // A read between an add and its commit is hidden and does not break it.
  assert.deepEqual(
    layout('git add a && git status && git commit -m "feat: x"'),
    ["section 1/1 adds:0 commit:2"],
  );
});

test("git title: several commits read as N commits", () => {
  const two =
    'git add a && git commit -m "feat: a" && git add b && git commit -m "fix: b"';
  assert.equal(title(two), "2 commits");
  assert.equal(title(`${two} && git push origin main`), "2 commits and push");
  assert.equal(
    title(`${two} && git push -f origin main`),
    "2 commits and force push",
  );
  assert.equal(title(`${two} && make`), "2 commits, plus 1 other step");
  assert.equal(title('git add a && git commit -m "feat: a"'), "Commit");
  assert.equal(
    title(`${two} && git tag v1 && git pull && git push origin main`),
    "2 commits, tag, push and 1 more",
  );
});

// FE-298: a command as Claude writes it, its message both ways.
const MESSAGE = [
  "feat: add 16 recorded sounds",
  "",
  "Boxing bell | glass smash, and `library/` $5 of it.",
  "",
  "Co-Authored-By: Claude <noreply@anthropic.com>",
].join("\n");
const picture = (commit: string) =>
  [
    "cd /Users/pp/x/sfx; set -e",
    "git add README.md library/sounds.json shared/catalog.ts vite.config.ts",
    commit,
    "git push -q origin main; git status -sb; bun run deploy 2>&1 | tail -12",
    "bun run sounds push 2>&1 | tail -22",
  ].join("\n");
const byFile = picture(`git commit -q -F - <<'EOF'\n${MESSAGE}\nEOF`);
const byCat = picture(`git commit -q -m "$(cat <<'EOF'\n${MESSAGE}\nEOF\n)"`);
/** The message a card shows, or undefined where the step stays raw. */
const messageIn = (input: string) => {
  const step = read(input).steps.find((s) => s.git?.sub === "commit");
  return step?.flags && step.spans
    ? step.spans.map((x) => input.slice(x.start, x.end)).join("")
    : undefined;
};

// FE-311: several -m, paths after the commit, and the branch it goes to.
const ASKED =
  'git switch -c docs/update-readme && git commit -m "docs: update readme" -m "Co-Authored-By: Claude <noreply@anthropic.com>" -- README.md';
/** The commit step as a card tells it: its message, files and labels. */
const commitOf = (input: string) => {
  const step = read(input).steps.find((s) => s.git?.sub === "commit");
  return {
    message: step?.flags && step.spans && messageText(input, step.spans),
    only: step?.only,
    flags: step?.flags,
  };
};

test("FE-311: a commit to a new branch says its message, files and branch", () => {
  const message =
    "docs: update readme\n\nCo-Authored-By: Claude <noreply@anthropic.com>";
  for (const input of [ASKED, ASKED.replace("switch -c", "checkout -b")]) {
    assert.equal(title(input), "Commit to new branch docs/update-readme");
    assert.deepEqual(layout(input), ["section 1/1 adds: commit:1"]);
    assert.deepEqual(commitOf(input), {
      message,
      only: { kind: "paths", paths: ["README.md"], update: true },
      flags: [],
    });
    // A card that cannot name the branch keeps the line that makes it.
    assert.deepEqual(layout(input, false)[0], "first 0");
  }
  const spans = read(ASKED).steps[1].spans ?? [];
  assert.deepEqual(
    spans.map((x) => [x.kind, !!x.paragraph]),
    [
      ["type", false],
      ["text", false],
      ["key", true],
      ["value", false],
    ],
  );
});

test("FE-311: every -m is in the message, in order", () => {
  assert.equal(
    commitOf('git commit -m "a" -m \'b\' -m "c"').message,
    "a\n\nb\n\nc",
  );
  assert.equal(commitOf('git commit -m "" -m "b"').message, "b");
  assert.equal(
    commitOf('git commit -m "a" -m "$(cat <<\'EOF\'\nb\n\nc\nEOF\n)"').message,
    "a\n\nb\n\nc",
  );
  // The second one is no subject, so no type.
  const input = 'git commit -m "x" -m "fix: y"';
  assert.ok(!read(input).steps[0].spans?.some((x) => x.kind === "type"));
  assert.equal(title('git commit -m "a | b" -m "c & d"'), "Commit");
  assert.equal(title('git commit -m "a" -m "$(rm x)"'), null);
});

test("FE-311: a commit's paths are its files, its flags stay labels", () => {
  const only = (rest: string) => {
    const { only, flags } = commitOf(`git commit ${rest}`);
    return [only && ("paths" in only ? only.paths : only.kind), flags];
  };
  assert.deepEqual(only('-m "x" a.ts "b c.ts"'), [["a.ts", "b c.ts"], []]);
  assert.deepEqual(only('a.ts -m "x"'), [["a.ts"], []]);
  assert.deepEqual(only('-m "x" -- .'), ["all", []]);
  assert.deepEqual(only('-m "x" -- "*.ts"'), [["*.ts"], []]);
  assert.deepEqual(only('--amend --no-verify -m "x" -- a.ts'), [
    ["a.ts"],
    ["amend", "no-verify"],
  ]);
  assert.deepEqual(only('-qsnm "x" -- a.ts'), [
    ["a.ts"],
    ["signoff", "no-verify"],
  ]);
  // A path called as a label is hides no label.
  assert.deepEqual(only('--amend -m "x" -- amend'), [["amend"], ["amend"]]);
  assert.deepEqual(only('-m "x" -- -m --amend'), [["-m", "--amend"], []]);
  assert.equal(title('git commit -m "x" -- --amend'), "Commit");
  assert.deepEqual(only("-F - -- a.ts <<'EOF'\nx\nEOF"), [["a.ts"], []]);
  // Not read for sure, or paths that mean something else: labels, as text.
  for (const [rest, flags] of [
    ['--author "A B" -m "x" a.ts', ["--author", "A B", "a.ts"]],
    ['-i -m "x" a.ts', ["-i", "a.ts"]],
    ['-a -m "x" a.ts', ["all (-a)", "a.ts"]],
    ['-m "x" -- $FILES', ["$FILES"]],
    ['-m "x" -- ~/a.ts', ["~/a.ts"]],
    ['-m "x" -- ":!a.ts"', [":!a.ts"]],
    ['--pathspec-from-file=f -m "x"', ["--pathspec-from-file=f"]],
  ] as const)
    assert.deepEqual(only(rest), [undefined, flags], rest);
  // Raw text: a value written into its flag.
  for (const rest of ['-Sm "x" a.ts', '-uno -m "x" a.ts'])
    assert.deepEqual(only(rest), [undefined, undefined], rest);
  // Another folder's paths.
  assert.deepEqual(commitOf('true && cd x && git commit -m "x" -- a').flags, [
    "a",
  ]);
});

test("FE-311: the title names a new branch only when the commit is sure to go there", () => {
  for (const [input, want] of [
    [
      'git checkout -b x && git add a && git commit -m "y" && git push -u origin x',
      "Commit to new branch x and push",
    ],
    [
      "git switch -c x && git commit --amend --no-edit",
      "Amend on new branch x",
    ],
    [
      'git switch -c x && git commit -m "a" && git commit -m "b"',
      "2 commits to new branch x",
    ],
    [
      'cd /a && git switch -qc x && git commit -m "y"',
      "Commit to new branch x",
    ],
    // The commit runs also when the branch could not be made.
    ['git switch -c x; git commit -m "y"', "Commit and create a branch"],
    ['git switch -c x\ngit commit -m "y"', "Commit and create a branch"],
    ['git switch -c x || git commit -m "y"', "Commit and create a branch"],
    [
      'git switch -c x && git add a; git commit -m "y"',
      "Commit and create a branch",
    ],
    // Before the branch, in another repository, or after one more move.
    ['git commit -m "y" && git switch -c x', "Commit and create a branch"],
    [
      'git switch -c x && cd ../b && git commit -m "y"',
      "Commit and create a branch, plus 1 other step",
    ],
    [
      'git switch -c x && git -C ../b commit -m "y"',
      "Commit and create a branch",
    ],
    [
      'git switch -c x && git switch main && git commit -m "y"',
      "Commit, create a branch and switch",
    ],
    ["git checkout -b x", "Create branch x"],
    // One that may exist, a name only the shell knows, more than a name.
    ['git switch -C x && git commit -m "y"', "Commit and switch"],
    ['git checkout -B x && git commit -m "y"', "Commit and checkout"],
    ['git switch -c "$B" && git commit -m "y"', "Commit and switch"],
    ['git switch -c x --orphan y && git commit -m "y"', "Commit and switch"],
    ['git checkout -b x -- a && git commit -m "y"', "Commit and checkout"],
  ] as const) {
    assert.equal(title(input), want, input);
    // A line for whatever the title does not say in full.
    if (!/new branch/.test(want))
      assert.ok(
        layoutSteps(read(input).steps, true).some(
          (item) =>
            item.kind === "lines" &&
            item.steps.some((i) =>
              /switch|checkout/.test(read(input).steps[i].text),
            ),
        ),
        input,
      );
  }
  // Where it starts is not in the title; a raw commit keeps the line beside it.
  for (const input of [
    'git switch -c x origin/main && git commit -m "y"',
    'git checkout -b x --track origin/x && git commit -m "y"',
    "git switch -c x && git commit -F message.txt",
  ]) {
    assert.equal(title(input), "Commit to new branch x", input);
    assert.match(layout(input)[0], /^(first|only) 0/, input);
  }
});

test("FE-311: any step that may move the branch or the repository drops the new branch's name", () => {
  const COMMIT = 'git commit -m "m"';
  const toNew = "Commit to new branch x";
  /** Titled as the branch's, its line folded away with the title. */
  const claims = (input: string) => title(input)?.startsWith(toNew) ?? false;
  const switchShown = (input: string) => {
    const { steps } = read(input);
    return layoutSteps(steps, true).some(
      (item) =>
        item.kind === "lines" &&
        item.steps.some((i) => /^git (switch|checkout)/.test(steps[i].text)),
    );
  };
  // Between the switch and the commit.
  for (const step of [
    "gh pr checkout 5",
    'bash -c "git checkout main"',
    "(git checkout main)",
    "echo $(git switch main)",
    "echo `git switch main`",
    'echo "$(git switch main)"',
    "cat <(git switch main)",
    "./reset.sh",
    "export GIT_DIR=/o/.git",
    "GIT_DIR=/o/.git git add a",
    "git add $(git switch main)",
    "git status $(git switch main)",
    "echo a & git switch main",
    "echo a | sh",
    "echo a > .git/HEAD",
    "git log | xargs git checkout",
    "source env.sh",
    'eval "git switch main"',
    "git config core.worktree /o",
    "git co main",
    "git -C /o status",
    "bun run fix",
  ]) {
    const input = `git switch -c x && ${step} && ${COMMIT}`;
    assert.ok(!claims(input), `${input}: ${title(input)}`);
    assert.doesNotMatch(title(input) ?? "", /branch x/, input);
    assert.ok(switchShown(input), input);
  }
  // Before it, where the rest of the command is run.
  for (const step of [
    "export GIT_DIR=/o/.git",
    "export GIT_WORK_TREE=/o",
    "GIT_DIR=/o/.git",
    "git fetch && cd /o",
    "source env.sh",
    "git config core.worktree /o",
    "./setup.sh",
  ]) {
    const input = `${step} && git switch -c x && ${COMMIT}`;
    assert.ok(!claims(input), `${input}: ${title(input)}`);
    assert.doesNotMatch(title(input) ?? "", /branch x/, input);
    assert.ok(switchShown(input), input);
  }
  // Within the commit itself.
  const inside = `git switch -c x && ${COMMIT} -- $(git switch main)`;
  assert.ok(!claims(inside));
  assert.ok(switchShown(inside));
  // Adds and reads leave it, and so does git before it.
  for (const input of [
    `git switch -c x && git add a b && ${COMMIT}`,
    `git switch -c x && git add -A && git status --short && ${COMMIT}`,
    `git switch -c x && git diff --cached | head -20 && ${COMMIT}`,
    `git switch -c x && echo "now" && ls && ${COMMIT}`,
    `cd /a && git switch -c x && ${COMMIT}`,
    `set -e\ncd /a\ngit switch -c x && ${COMMIT}`,
    `git status && git switch -c x && ${COMMIT}`,
    "git switch -c x && git commit -m \"$(cat <<'EOF'\nfix: a (b)\n\n$(c)\nEOF\n)\"",
  ])
    assert.ok(claims(input), `${input}: ${title(input)}`);
  assert.equal(
    title(`git fetch origin && git switch -c x origin/main && ${COMMIT}`),
    "Commit to new branch x and fetch",
  );
});

test("FE-311: a brace the shell reads is no plain path", () => {
  const flagsOf = (input: string) => {
    const { only, flags } = commitOf(input);
    return [only, flags];
  };
  assert.deepEqual(flagsOf('git commit -m "a" -- {a,b}'), [
    undefined,
    ["{a,b}"],
  ]);
  assert.deepEqual(flagsOf('git commit -m "a" -- a{1..3}'), [
    undefined,
    ["a{1..3}"],
  ]);
  // Its raw text, whole.
  for (const input of [
    "git commit -m a -- {a,b}",
    "git commit -m a -- a{1..3}",
    "git add {a,b}",
    "git add src/a{1..3}.ts",
  ]) {
    assert.equal(read(input).steps[0].text, input);
    assert.deepEqual(layout(input), ["only 0"], input);
  }
  assert.deepEqual(layout('git add {a,b} && git commit -m "a"')[0], "first 0");
  // Quoted, it is a letter of the name.
  assert.deepEqual(commitOf('git commit -m "a" -- "{a,b}"').only, {
    kind: "paths",
    paths: ["{a,b}"],
    update: true,
  });
  assert.deepEqual(layout("git add '{a}' && git commit -m \"a\""), [
    "section 1/1 adds:0 commit:1",
  ]);
});

test("FE-311: a commit's files are counted only when nothing before it changes them", () => {
  const counted = (input: string) => {
    const { steps } = read(input);
    return countsNow(
      steps,
      steps.findIndex((s) => s.only),
    );
  };
  assert.equal(counted(ASKED), true);
  assert.equal(counted('git status && git commit -m "x" -- a'), true);
  assert.equal(counted('git add a && git commit -m "x" -- a'), false);
  assert.equal(counted('bun run fix && git commit -m "x" -- a'), false);
  assert.equal(
    counted('git switch -c x main && git commit -m "x" -- a'),
    false,
  );
});

test("the whole command: title, folder, files, message and the rest", () => {
  for (const input of [byFile, byCat]) {
    const out = read(input);
    assert.equal(title(input), "Commit, push and deploy, plus 1 other step");
    assert.equal(out.folder, "/Users/pp/x/sfx");
    assert.deepEqual(layout(input), [
      "section 1/1 adds:2 commit:3",
      "then 4,5,6,7",
    ]);
    assert.equal(messageIn(input)?.trimEnd(), MESSAGE);
    assert.deepEqual(
      out.steps.slice(4).map((s) => s.risk),
      [["push"], [], ["deploy"], []],
    );
    // A card that cannot name the folder keeps every line.
    assert.deepEqual(layout(input, false)[0], "first 0,1");
  }
});

test("folder: only a leading cd to a literal path", () => {
  for (const [path, folder] of [
    ["/a/b", "/a/b"],
    ["../b", "../b"],
    ["~", "~"],
    ["~/a", "~/a"],
    ["'/a b'", "/a b"],
    ["/a\\ b", "/a b"],
  ]) {
    const out = read(`cd ${path} && git push`);
    assert.equal(out.folder, folder, path);
    assert.deepEqual(layout(`cd ${path} && git push`), ["only 1"]);
  }
  for (const start of [
    "cd",
    "cd -",
    "cd -P /a",
    "cd /a /b",
    'cd "$HOME/x"',
    "cd `pwd`",
    "cd /a/*",
    "cd /{a,b}",
    "cd ~pat/x",
    "cd '~/x'",
    "cd /a 2>/dev/null",
    "FOO=1 cd /a",
    "pushd /a",
  ]) {
    const input = `${start} && git push`;
    assert.equal(read(input).folder, undefined, start);
    assert.deepEqual(layout(input), ["only 0,1"], start);
    assert.equal(title(input), "Push, plus 1 other step", start);
  }
  // Not first, a second one, or one that may fail quietly.
  assert.deepEqual(layout("bun test && cd /a && git push"), ["only 0,1,2"]);
  assert.deepEqual(layout("cd /a && cd b && git push"), ["only 1,2"]);
  assert.deepEqual(layout("cd /a || exit 1; git push"), ["only 0,1,2"]);
});

test("a leading set -e takes no line, any other set does", () => {
  for (const set of ["-e", "-eu", "-euo pipefail", "-e -o pipefail", "-u"])
    assert.deepEqual(layout(`set ${set}\ngit push`), ["only 1"], set);
  for (const set of ["-x", "-ex", "+e", "-o noglob", "-- a", "-e > x"])
    assert.deepEqual(layout(`set ${set}\ngit push`), ["only 0,1"], set);
  assert.deepEqual(layout("git fetch; set -e; git push"), ["only 0,1,2"]);
});

test("a message from cat is read, whatever its marker", () => {
  const from = (opener: string, body: string, end = "EOF") =>
    messageIn(`git commit -m "$(cat ${opener}\n${body}\n${end}\n)"`);
  assert.equal(from("<<'EOF'", "fix: `a` $b \\n"), "fix: `a` $b \\n");
  assert.equal(from('<<"MSG"', "fix: $b", "MSG"), "fix: $b");
  assert.equal(from("<<'E-1'", "fix: it's", "E-1"), "fix: it's");
  assert.equal(from("<<EOF", "fix: a"), "fix: a");
  assert.equal(from("<<'EOF'", "fix: a\n\n"), "fix: a");
  assert.equal(
    from("<<-'EOF'", "\tfix: a\n\n\t\tb\tc", "\tEOF"),
    "fix: a\n\nb\tc",
  );
  assert.equal(from("<<'EOF'", "\tfix: a"), "\tfix: a");
  assert.equal(
    messageIn("git commit -F - <<-'EOF'\n\tfix: a\n\tEOF"),
    "fix: a\n",
  );
  // The shell would change these, or something else runs beside them.
  assert.equal(from("<<EOF", "fix: $b"), undefined);
  assert.equal(from("<<EOF", "fix: `b`"), undefined);
  assert.equal(from("<<EOF", "fix: a\\\\b"), undefined);
  assert.equal(messageIn("git commit -F - <<EOF\nfix: $b\nEOF"), undefined);
  assert.equal(from("<<'EOF' | sh", "fix: a"), undefined);
  assert.equal(from("x <<'EOF'", "fix: a"), undefined);
  for (const word of [
    "\"$(cat <<'EOF'\nfix: a\nEOF\nrm x)\"",
    "\"$(cat <<'EOF'\nfix: a\nEOF\n) b\"",
    "\"a $(cat <<'EOF'\nfix: a\nEOF\n)\"",
    "$(cat <<'EOF'\nfix: a\nEOF\n)",
  ]) {
    assert.equal(messageIn(`git commit -m ${word}`), undefined, word);
    assert.equal(title(`git commit -m ${word}`), null, word);
  }
});

test("what stands before the add or commit runs first", () => {
  assert.deepEqual(
    layout('bun test && git add a && git commit -m "x" && git push'),
    ["first 0", "section 1/1 adds:1 commit:2", "then 3"],
  );
});

test("a || is kept, with the step it leads to", () => {
  const { steps } = read('git add a || git commit -m "x" || git push; ls');
  assert.deepEqual(
    steps.map((_, i) => runsOnFailure(steps, i)),
    [false, true, true, false],
  );
});

test("inside an if or a loop every step stays a line", () => {
  for (const input of [
    'if bun test; then git add a; git commit -m "x"; git push; fi',
    "cd /a; for f in a b; do git add $f; done; git status; git push",
    "cd /a && { git add a; git push; }",
  ]) {
    const { steps } = read(input);
    assert.deepEqual(layout(input), [`only ${steps.map((_, i) => i)}`], input);
  }
});

test("deploy and publish are named", () => {
  const label = (input: string) => read(input).steps[0].risk.join();
  for (const input of [
    "bun run deploy",
    "bun run deploy:prod 2>&1 | tail -12",
    "bun deploy",
    "npm --prefix web run deploy",
    "pnpm --filter web run deploy",
    "pnpm deploy:prod",
    "yarn deploy > out.log",
    "mise run deploy",
    "CI=1 wrangler deploy --env prod",
    "npx wrangler@4 pages deploy dist",
    "bunx -y wrangler publish",
    "vercel",
    "vercel --prod --token abc",
    "npx vercel deploy --prebuilt",
    "netlify deploy --prod",
    "fly deploy",
    "firebase deploy --only hosting",
  ])
    assert.equal(label(input), "deploy", input);
  for (const input of [
    "npm publish --access public",
    "bun publish",
    "pnpm -r publish",
    "npm run publish:next",
    "docker push a/b:1",
    "cargo publish",
  ])
    assert.equal(label(input), "publish", input);
  for (const input of [
    "bun run deploy-docs",
    "bun run sounds push",
    "bun run predeploy",
    "pnpm deploy out",
    "npm publish --dry-run",
    "wrangler deploy --dry-run --outdir x",
    "wrangler dev",
    "vercel env ls",
    "vercel --version",
    "docker build .",
    "echo deploy",
    "rm -r dist",
  ])
    assert.equal(label(input), "", input);
  assert.equal(title("git push && npm publish"), "Push and publish");
});

test("git title: a message or a shortened output does not hide it", () => {
  assert.equal(title('git commit -m "a & b | c"'), "Commit");
  assert.equal(title("git push origin main 2>&1 | tail -5"), "Push");
  assert.equal(title("git push | tee log"), null);
  assert.equal(title("git add a & rm b"), null);
});

test("a folder is said from the project, else from home", () => {
  const said = (path: string) =>
    shownFolder(path, "/Users/pp/app", "/Users/pp");
  assert.deepEqual(said("/Users/pp/app/web/"), {
    text: "web",
    full: "/Users/pp/app/web",
  });
  assert.equal(said("/Users/pp/app").text, "~/app");
  assert.equal(said("/Users/pp/apple").text, "~/apple");
  assert.deepEqual(said("~/x"), { text: "~/x", full: "/Users/pp/x" });
  assert.equal(said("~").text, "~");
  assert.equal(said("/").text, "/");
  assert.equal(said("/opt/x").text, "/opt/x");
  assert.deepEqual(said("web"), { text: "web", full: null });
});
