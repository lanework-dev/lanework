// Run with `bun test ./electron/main/conversation/session-files.test.ts`.
//
// The files a whole session edited (FE-309), against fake homes of each CLI:
// which folder each is under, what is read again, and one file's diff.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import type { AssistantTurn } from "../../../shared/conversation";
import { claudeProjectDir } from "../terminal/agent-sessions";
import {
  antigravityLogPath,
  appendAntigravityTurn,
  openAntigravityLog,
  readAntigravityEdits,
} from "./antigravity-log";
import {
  readSessionFileDiff,
  readSessionFiles,
  type SessionFilesOf,
} from "./session-files";
import { SessionFolders } from "./session-folders";

const root = mkdtempSync(join(tmpdir(), "lanework-fe309-"));
const kept = { path: process.env.PATH, home: process.env.LANEWORK_HOME };
after(() => {
  process.env.PATH = kept.path;
  if (kept.home === undefined) delete process.env.LANEWORK_HOME;
  else process.env.LANEWORK_HOME = kept.home;
  rmSync(root, { recursive: true, force: true });
});

// A `git` that tells it ran, before any other.
const ran = join(root, "git-ran");
mkdirSync(join(root, "bin"));
writeFileSync(join(root, "bin", "git"), `#!/bin/sh\ntouch '${ran}'\n`, {
  mode: 0o755,
});
process.env.PATH = `${join(root, "bin")}${delimiter}${kept.path}`;
process.env.LANEWORK_HOME = join(root, "app-home");

const home = join(root, "home");
/** The project's checkout, a worktree of it, and a clone somewhere else. */
const project = join(root, "app");
const worktree = join(root, "trees", "app-fix");
const clone = join(root, "clone-of-app");
mkdirSync(join(project, ".git", "worktrees", "app-fix"), { recursive: true });
mkdirSync(join(clone, ".git"), { recursive: true });
mkdirSync(worktree, { recursive: true });
writeFileSync(
  join(worktree, ".git"),
  `gitdir: ${join(project, ".git", "worktrees", "app-fix")}\n`,
);

const jsonl = (lines: unknown[]) =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");
let clock = Date.parse("2026-12-29T10:00:00.000Z");
const at = () => {
  clock += 1000;
  return new Date(clock).toISOString();
};
let n = 0;
const uuid = () =>
  `${String(++n).padStart(8, "0")}-2222-4333-8444-555555555555`;

const transcript = (id: string, folder = project) =>
  join(home, ".claude", "projects", claudeProjectDir(folder), `${id}.jsonl`);
function write(file: string, lines: unknown[]) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, jsonl(lines));
}

/** An edit at line `line` by `lines`; a new file of `lines` at line 0. */
function edit(id: string, path: string, line: number, lines: string[]) {
  const fresh = line === 0;
  const text = lines.join("\n");
  return [
    {
      type: "assistant",
      uuid: `a-${id}`,
      cwd: project,
      timestamp: at(),
      message: {
        id: `msg-${id}`,
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id,
            name: fresh ? "Write" : "Edit",
            input: fresh
              ? { file_path: path, content: text }
              : { file_path: path, old_string: "old", new_string: "new" },
          },
        ],
      },
    },
    {
      type: "user",
      uuid: `r-${id}`,
      cwd: project,
      timestamp: at(),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: fresh ? "File created successfully" : "Updated.",
          },
        ],
      },
      toolUseResult: fresh
        ? { type: "create", filePath: path, content: text, structuredPatch: [] }
        : {
            structuredPatch: [
              {
                oldStart: line,
                oldLines: lines.filter((entry) => entry[0] !== "+").length,
                newStart: line,
                newLines: lines.filter((entry) => entry[0] !== "-").length,
                lines,
              },
            ],
          },
    },
  ];
}

const claude = (id: string, more: Partial<SessionFilesOf> = {}) =>
  ({
    home,
    opencode: join(root, "opencode"),
    project,
    roots: [project],
    folder: project,
    sessions: [{ id, agent: "claude" }],
    ...more,
  }) satisfies SessionFilesOf;

/** The folders and files as short text, for one look at them. */
async function told(of: SessionFilesOf) {
  const { folders } = await readSessionFiles(of);
  return folders.map(({ name, kind, files }) => [
    `${kind} ${name}`,
    ...files.map(
      ({ path, op, added, removed }) => `${op} ${path} +${added} -${removed}`,
    ),
  ]);
}

describe("the files a session edited (FE-309)", () => {
  test("are under the folder each is in, the last edited first", async () => {
    const id = uuid();
    const loose = join(root, "notes", "plan");
    write(transcript(id), [
      ...edit("f1", join(project, "src/a.ts"), 1, ["-a", "+b", "+c"]),
      ...edit("f2", join(loose, "x.md"), 0, ["one", "two"]),
      ...edit("f3", join(clone, "src/a.ts"), 1, ["-a", "+b"]),
      ...edit("f4", join(worktree, "lib/b.ts"), 4, ["+q"]),
      ...edit("f5", join(clone, "src/z.ts"), 2, ["-z"]),
    ]);
    const all = await told(claude(id));
    assert.deepEqual(all, [
      [
        "other clone-of-app",
        "modified src/z.ts +0 -1",
        "modified src/a.ts +1 -1",
      ],
      ["worktree app-fix", "modified lib/b.ts +1 -0"],
      ["other plan", "added x.md +2 -0"],
      ["project app", "modified src/a.ts +2 -1"],
    ]);
    const { folders } = await readSessionFiles(claude(id));
    assert.equal(folders[0]?.path, clone);
    // Named as a turn's card names them, which tells one `src/a.ts` from the
    // other.
    assert.deepEqual(
      folders.map((folder) => folder.files.at(-1)?.id),
      [
        join(clone, "src/a.ts"),
        join(worktree, "lib/b.ts"),
        join(loose, "x.md"),
        "src/a.ts",
      ],
    );
  });

  test("a session in a worktree calls it that, and the project its own", async () => {
    const id = uuid();
    write(transcript(id, worktree), [
      ...edit("w1", join(project, "a.ts"), 1, ["+a"]),
      ...edit("w2", join(worktree, "a.ts"), 1, ["+a"]),
    ]);
    assert.deepEqual(await told(claude(id, { folder: worktree })), [
      ["worktree app-fix", "modified a.ts +1 -0"],
      ["project app", "modified a.ts +1 -0"],
    ]);
  });

  test("of edits of one moment, the last made is first", async () => {
    const id = uuid();
    const timestamp = at();
    write(
      transcript(id),
      ["one.ts", "two.ts", "one.ts", "three.ts"].flatMap((name, index) =>
        edit(`m${index}`, join(project, name), 1, ["+a"]).map((line) => ({
          ...line,
          timestamp,
        })),
      ),
    );
    const { folders } = await readSessionFiles(claude(id));
    assert.deepEqual(
      folders[0]?.files.map((file) => file.path),
      ["three.ts", "one.ts", "two.ts"],
    );
  });

  test("a session with no edit, or none on disk, has none", async () => {
    const id = uuid();
    write(transcript(id), [{ type: "user", message: { content: "hi" } }]);
    assert.deepEqual(await told(claude(id)), []);
    assert.deepEqual(await told(claude(uuid())), []);
  });

  test("follow the transcript, net of the edits before", async () => {
    const id = uuid();
    const file = transcript(id);
    const path = join(clone, "live.ts");
    write(file, edit("l1", path, 0, ["one", "two"]));
    assert.deepEqual(await told(claude(id)), [
      ["other clone-of-app", "added live.ts +2 -0"],
    ]);
    // A call still waiting for its answer has edited nothing yet.
    const [asked, answered] = edit("l2", path, 2, ["-two", "+2", "+3"]);
    appendFileSync(file, jsonl([asked]));
    assert.deepEqual(await told(claude(id)), [
      ["other clone-of-app", "added live.ts +2 -0"],
    ]);
    appendFileSync(file, jsonl([answered]));
    assert.deepEqual(await told(claude(id)), [
      ["other clone-of-app", "added live.ts +3 -0"],
    ]);
    // Written anew, as a rewind does: only what it says now.
    write(file, edit("l9", path, 0, ["one"]));
    assert.deepEqual(await told(claude(id)), [
      ["other clone-of-app", "added live.ts +1 -0"],
    ]);
  });

  test("a thread's sessions and sub-agents count each edit once", async () => {
    const [first, second, sub] = [uuid(), uuid(), "a1b2c3d4e5f6a7b8c"];
    const shared = edit("s1", join(project, "a.ts"), 1, ["+a"]);
    write(transcript(first), shared);
    const under = join(
      dirname(transcript(second)),
      second,
      "subagents",
      `agent-${sub}.jsonl`,
    );
    write(under, edit("s2", join(clone, "guide.md"), 0, ["# Guide"]));
    // The second opens with a copy of the first's lines, as a fork does.
    write(transcript(second), [
      ...shared,
      ...edit("s3", join(project, "a.ts"), 2, ["+b"]),
    ]);
    const of = claude(first, {
      sessions: [
        { id: first, agent: "claude" },
        { id: second, agent: "claude" },
      ],
    });
    assert.deepEqual(await told(of), [
      ["project app", "modified a.ts +2 -0"],
      ["other clone-of-app", "added guide.md +1 -0"],
    ]);
    // The sub-agent's own chat has its own alone.
    assert.deepEqual(
      await told(claude(second, { sub: { agent: "claude", id: sub } })),
      [["other clone-of-app", "added guide.md +1 -0"]],
    );
    // An edit older than the file's last, found late, is laid on in its place.
    const early = edit("s4", join(clone, "guide.md"), 1, [
      "-# Guide",
      "+# How",
    ]);
    const late = edit("s5", join(clone, "guide.md"), 1, ["-# How", "+# Again"]);
    appendFileSync(transcript(second), jsonl(late));
    await told(of);
    appendFileSync(under, jsonl(early));
    assert.deepEqual((await told(of))[0], [
      "other clone-of-app",
      "added guide.md +1 -0",
    ]);
    const { patch } = await readSessionFileDiff(of, join(clone, "guide.md"));
    assert.match(patch, /^\+# Again$/m);
    assert.doesNotMatch(patch, /# How/);
  });

  test("a diff is of a file it edited, by its id alone", async () => {
    const id = uuid();
    const outside = join(clone, "real.ts");
    writeFileSync(outside, "secret on disk\n");
    write(transcript(id), [
      ...edit("d1", outside, 1, ["-a", "+b"]),
      ...edit("d2", outside, 1, ["-b", "+c"]),
      {
        ...edit("d3", join(project, "lost.ts"), 1, [])[0],
      },
      {
        type: "user",
        timestamp: at(),
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "d3", content: "ok" }],
        },
      },
    ]);
    const of = claude(id);
    const diff = await readSessionFileDiff(of, outside);
    assert.match(diff.patch, /^-a$/m);
    assert.match(diff.patch, /^\+c$/m);
    assert.doesNotMatch(diff.patch, /^[+-]b$|secret/m);
    for (const asked of [
      "../../etc/passwd",
      "/etc/passwd",
      join(clone, ".git", "config"),
      "real.ts",
    ])
      await assert.rejects(readSessionFileDiff(of, asked), /did not edit/);
  });

  test("Codex: its patches and its threads', of its own folder and others", async () => {
    const [id, spawned] = [uuid(), uuid()];
    const day = join(home, ".codex", "sessions", "2026", "12", "29");
    const meta = (own: string, source?: object) => ({
      type: "session_meta",
      timestamp: at(),
      payload: { id: own, cwd: project, timestamp: at(), source },
    });
    const change = (key: string, changes: object, status = "completed") => ({
      type: "event_msg",
      timestamp: at(),
      payload: {
        type: "item_completed",
        item: { type: "FileChange", id: key, changes, status },
      },
    });
    write(join(day, `rollout-2026-12-29T10-00-00-${id}.jsonl`), [
      meta(id),
      change("c1", {
        [join(project, "src/a.ts")]: {
          type: "update",
          unified_diff: "@@ -1 +1,2 @@\n-a\n+b\n+c\n",
          move_path: null,
        },
        [join(clone, "new.ts")]: { type: "add", content: "x\ny\n" },
      }),
      change("c2", { [join(clone, "no.ts")]: { type: "add" } }, "failed"),
      change("c3", {
        [join(clone, "old.ts")]: {
          type: "update",
          unified_diff: "@@ -1 +1 @@\n-a\n+b\n",
          move_path: join(clone, "moved.ts"),
        },
      }),
    ]);
    write(join(day, `rollout-2026-12-29T10-00-05-${spawned}.jsonl`), [
      meta(spawned, {
        subagent: {
          thread_spawn: {
            parent_thread_id: id,
            depth: 1,
            agent_role: "worker",
          },
        },
      }),
      change("c4", {
        [join(worktree, "s.ts")]: { type: "add", content: "s\n" },
      }),
    ]);
    const of = claude(id, { sessions: [{ id, agent: "codex" }] });
    assert.deepEqual(await told(of), [
      ["worktree app-fix", "added s.ts +1 -0"],
      ["other clone-of-app", "renamed moved.ts +1 -1", "added new.ts +2 -0"],
      ["project app", "modified src/a.ts +2 -1"],
    ]);
    const { folders } = await readSessionFiles(of);
    assert.equal(folders[1]?.files[0]?.from, "old.ts");
    assert.deepEqual(
      await told({ ...of, sub: { agent: "codex", id: spawned } }),
      [["worktree app-fix", "added s.ts +1 -0"]],
    );
  });

  test("OpenCode: its database's, its sub-agents' too", async (t) => {
    const sqlite = await import("node:sqlite").catch(() => null);
    if (!sqlite) return t.skip("This runtime has no node:sqlite.");
    const data = join(root, "opencode");
    mkdirSync(data, { recursive: true });
    const ses = (char: string) => `ses_${char.repeat(26)}`;
    const db = new sqlite.DatabaseSync(join(data, "opencode.db"));
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER, time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT, session_id TEXT, seq INTEGER, type TEXT,
        time_created INTEGER, data TEXT
      );
    `);
    const session = db.prepare(
      "INSERT INTO session_v2 VALUES (?, ?, ?, 'T', 1, ?, NULL)",
    );
    session.run(ses("A"), null, project, 10);
    session.run(ses("B"), ses("A"), project, 10);
    let seq = 0;
    const message = (of: string, path: string, content: string) =>
      db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)").run(
        `msg_${++seq}`,
        of,
        seq,
        "assistant",
        seq,
        JSON.stringify({
          content: [
            {
              type: "tool",
              name: "write",
              state: {
                status: "completed",
                input: { filePath: path, content },
                metadata: { exists: false },
              },
            },
          ],
        }),
      );
    message(ses("A"), "src/a.ts", "a\n");
    message(ses("B"), join(clone, "b.ts"), "b\nb\n");
    const of = claude(ses("A"), {
      sessions: [{ id: ses("A"), agent: "opencode" }],
    });
    assert.deepEqual(await told(of), [
      ["other clone-of-app", "added b.ts +2 -0"],
      ["project app", "added src/a.ts +1 -0"],
    ]);
    assert.deepEqual(
      await told({ ...of, sub: { agent: "opencode", id: ses("B") } }),
      [["other clone-of-app", "added b.ts +2 -0"]],
    );
    message(ses("A"), join(worktree, "c.ts"), "c\n");
    assert.deepEqual((await told(of))[0], [
      "worktree app-fix",
      "added c.ts +1 -0",
    ]);
    db.close();
  });

  test("OpenCode: a call shows as it ends, and one after a revert is its own", async (t) => {
    const sqlite = await import("node:sqlite").catch(() => null);
    if (!sqlite) return t.skip("This runtime has no node:sqlite.");
    const data = join(root, "opencode-parts");
    mkdirSync(data, { recursive: true });
    const id = `ses_${"C".repeat(26)}`;
    const db = new sqlite.DatabaseSync(join(data, "opencode.db"));
    // As 2.4 keeps them: the session's own time stays while a step runs.
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER, time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT, session_id TEXT, seq INTEGER, type TEXT,
        time_created INTEGER, time_updated INTEGER, data TEXT
      );
      CREATE TABLE session_part (
        id TEXT, session_id TEXT, message_id TEXT, ordinal INTEGER,
        time_created INTEGER, time_updated INTEGER, data TEXT
      );
    `);
    db.prepare(
      "INSERT INTO session_v2 VALUES (?, NULL, ?, 'T', 1, 10, NULL)",
    ).run(id, project);
    const step = (key: string) =>
      db
        .prepare(
          "INSERT INTO session_message VALUES (?, ?, 1, 'assistant', 5, 5, ?)",
        )
        .run(key, id, JSON.stringify({ content: [] }));
    const part = (key: string, content: string, status: string) =>
      JSON.stringify({
        type: "tool",
        id: key,
        name: "write",
        state: {
          status,
          input: { filePath: "src/a.ts", content },
          metadata: { exists: false },
        },
      });
    const add = (
      key: string,
      message: string,
      content: string,
      status: string,
    ) =>
      db
        .prepare("INSERT INTO session_part VALUES (?, ?, ?, 0, 5, 5, ?)")
        .run(key, id, message, part(key, content, status));
    const of = claude(id, {
      opencode: data,
      sessions: [{ id, agent: "opencode" }],
    });
    step("msg_1");
    add("prt_1", "msg_1", "first\n", "running");
    assert.deepEqual(await told(of), []);
    db.prepare("UPDATE session_part SET time_updated = 6, data = ?").run(
      part("prt_1", "first\n", "completed"),
    );
    assert.deepEqual(await told(of), [["project app", "added src/a.ts +1 -0"]]);
    // Reverted, and the same file written otherwise in the same place.
    db.exec("DELETE FROM session_message; DELETE FROM session_part");
    step("msg_2");
    add("prt_2", "msg_2", "second\n", "completed");
    db.exec("UPDATE session_v2 SET time_updated = 11");
    const { patch } = await readSessionFileDiff(of, "src/a.ts");
    assert.match(patch, /^\+second$/m);
    db.close();
  });

  test("Antigravity: the running turn's, then the log's in its place", async () => {
    const id = uuid();
    await openAntigravityLog(id, project, "alpha");
    const path = join(clone, "agy.ts");
    const live = [
      {
        key: "turn-1 call-1 0",
        at: Date.parse(at()),
        edit: {
          path,
          changes: [{ kind: "create" as const, text: "one\ntwo\n" }],
        },
      },
    ];
    const of = (more: typeof live) =>
      claude(id, { sessions: [{ id, agent: "antigravity", live: more }] });
    const all = [["other clone-of-app", "added agy.ts +2 -0"]];
    assert.deepEqual(await told(of([])), []);
    assert.deepEqual(await told(of(live)), all);
    const turn: AssistantTurn = {
      id: "turn-1",
      role: "assistant",
      at: at(),
      endedAt: at(),
      open: false,
      blocks: [],
      files: [
        { path, op: "added", added: 2, removed: 0 },
        { path: "seen.ts", op: "modified", added: null, removed: null },
      ],
    } as unknown as AssistantTurn;
    await appendAntigravityTurn(id, turn, undefined, {
      [path]: {
        patch: "@@ -0,0 +1,2 @@\n+one\n+two\n",
        numbered: true,
        partial: false,
        cut: false,
        file: path,
      },
    });
    assert.deepEqual(await told(of([])), [
      ["project app", "modified seen.ts +null -null"],
      ...all,
    ]);
    const { patch } = await readSessionFileDiff(of([]), path);
    assert.match(patch, /^\+two$/m);
    // Another folder's conversation answers nothing.
    assert.deepEqual(await readAntigravityEdits(clone, id), []);
  });

  test("Antigravity: a log that did not change is not read again", async () => {
    const id = uuid();
    await openAntigravityLog(id, project, "alpha");
    const file = antigravityLogPath(id);
    const turn = (key: string, name: string, line: string) =>
      appendAntigravityTurn(
        id,
        {
          id: key,
          role: "assistant",
          at: at(),
          endedAt: at(),
          open: false,
          blocks: [],
          files: [{ path: name, op: "modified", added: 1, removed: 0 }],
        } as unknown as AssistantTurn,
        undefined,
        {
          [name]: {
            patch: `@@ -1,0 +1,1 @@\n+${line}\n`,
            numbered: true,
            partial: false,
            cut: false,
            file: join(project, name),
          },
        },
      );
    await turn("t-1", "one.ts", "first");
    // A whole second, which can be set again as it was.
    const time = new Date("2026-12-29T09:00:00.000Z");
    utimesSync(file, time, time);
    const of = claude(id, { sessions: [{ id, agent: "antigravity" }] });
    const one = ["project app", "modified one.ts +1 -0"];
    assert.deepEqual(await told(of), [one]);
    // As long and as old as it was: only one that read it would know.
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replaceAll("one.ts", "two.ts"));
    utimesSync(file, time, time);
    assert.deepEqual(await told(of), [one]);
    writeFileSync(file, text);
    // Written again, a turn is what it says now, beside those before it.
    await turn("t-2", "last.ts", "x");
    await turn("t-1", "one.ts", "other");
    const { patch } = await readSessionFileDiff(of, "one.ts");
    assert.match(patch, /^\+other$/m);
    assert.doesNotMatch(patch, /first/);
    assert.equal((await told(of))[0]?.length, 3);
    // Another log in its place, longer, whose turn is where the last was.
    writeFileSync(file, text.replaceAll("first", "third"));
    for (const name of ["a.ts", "b.ts", "c.ts", "d.ts"])
      await turn(`t-${name}`, name, "y");
    assert.deepEqual(
      (await readSessionFiles(of)).folders[0]?.files.map(({ path }) => path),
      ["d.ts", "c.ts", "b.ts", "a.ts", "one.ts"],
    );
    const now = await readSessionFileDiff(of, "one.ts");
    assert.match(now.patch, /^\+third$/m);
    assert.doesNotMatch(now.patch, /other|first/);
  });

  test("a longer transcript in the place of one read is read from its start", async () => {
    const id = uuid();
    const file = transcript(id);
    write(file, edit("p1", join(project, "a.ts"), 1, ["+a"]));
    const of = claude(id);
    assert.deepEqual(await told(of), [["project app", "modified a.ts +1 -0"]]);
    const other = `${file}.new`;
    write(other, [
      ...edit("p2", join(project, "b.ts"), 1, ["+b"]),
      ...edit("p3", join(project, "c.ts"), 1, ["+c"]),
    ]);
    renameSync(other, file);
    assert.deepEqual(await told(of), [
      ["project app", "modified c.ts +1 -0", "modified b.ts +1 -0"],
    ]);
  });

  test("the sub-agents of one session, however many, are each read once", async () => {
    const id = uuid();
    write(transcript(id), [{ type: "user", message: { content: "hi" } }]);
    const under = join(dirname(transcript(id)), id, "subagents");
    const long = new Date("2026-12-29T09:00:00.000Z");
    const files = Array.from({ length: 300 }, (_, index) => {
      const key = String(index).padStart(3, "0");
      const file = join(under, `agent-a${key}.jsonl`);
      write(file, edit(`many-${key}`, join(project, `old${key}`), 0, ["a"]));
      utimesSync(file, long, long);
      return file;
    });
    const of = claude(id);
    const first = (await told(of))[0];
    assert.equal(first?.length, 301);
    // As long and as old as they were: only one read again would tell.
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replaceAll("/old", "/new"));
      utimesSync(file, long, long);
    }
    assert.deepEqual((await told(of))[0], first);
  });

  test("a transcript of any length is read whole, and on from where a read was given up", async () => {
    const id = uuid();
    const file = transcript(id);
    write(file, edit("big1", join(project, "early.ts"), 1, ["+a"]));
    const filler = (mb: number) => ({
      type: "progress",
      text: "x".repeat(mb * 1024 * 1024),
    });
    for (let mb = 0; mb < 36; mb += 4)
      appendFileSync(file, jsonl([filler(1), filler(1), filler(2)]));
    // One line longer than a piece, and an edit whose answer is far off.
    const [asked, answered] = edit("big2", join(project, "late.ts"), 1, ["+b"]);
    appendFileSync(file, jsonl([filler(9), asked, filler(5), answered]));
    const of = claude(id);
    /** Given up at the end of its first piece. */
    let told = 0;
    const signal = {
      throwIfAborted() {
        if (++told > 1) throw new Error("Nobody waits for it.");
      },
    } as AbortSignal;
    await assert.rejects(readSessionFiles(of, signal), /Nobody waits/);
    // The start is not read again: what is there by now is not known.
    const start = readFileSync(file).subarray(0, 4096).toString("latin1");
    const handle = openSync(file, "r+");
    writeSync(handle, start.replaceAll("early.ts", "other.ts"), 0, "latin1");
    closeSync(handle);
    const { folders } = await readSessionFiles(of);
    assert.deepEqual(
      folders[0]?.files.map(({ path, added }) => [path, added]),
      [
        ["late.ts", 1],
        ["early.ts", 1],
      ],
    );
  });

  test("a file has another number after every edit, also at the same counts", async () => {
    const id = uuid();
    const path = join(project, "same.ts");
    write(transcript(id), [
      ...edit("r1", path, 1, ["-a = 1", "+a = 2"]),
      ...edit("r2", join(project, "still.ts"), 1, ["+a"]),
    ]);
    const of = claude(id);
    const read = async () =>
      new Map(
        (await readSessionFiles(of)).folders[0]?.files.map((file) => [
          file.path,
          file,
        ]),
      );
    const before = await read();
    assert.deepEqual(await read(), before);
    appendFileSync(
      transcript(id),
      jsonl(edit("r3", path, 1, ["-a = 2", "+a = 3"])),
    );
    const after = await read();
    const { rev, ...rest } = after.get("same.ts") ?? {};
    const { rev: was, ...same } = before.get("same.ts") ?? {};
    assert.deepEqual(rest, same);
    assert.notEqual(rev, was);
    assert.deepEqual(after.get("still.ts"), before.get("still.ts"));
  });

  test("a repository above the project is its own only with files of it", async () => {
    /** A real one: the project's folder is told by the list git writes. */
    const repo = (top: string, files: string[]) => {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: top,
          env: { ...process.env, PATH: kept.path },
        });
      for (const file of files) {
        mkdirSync(dirname(join(top, file)), { recursive: true });
        writeFileSync(join(top, file), "x\n");
      }
      git("init", "-q");
      git("add", ".");
    };
    const placed = async (own: string, files: string[]) => {
      const places = await new SessionFolders(own).of(files, [own]);
      return files.map((file) => {
        const { name, kind, inside } = places.get(file) ?? {};
        return `${kind} ${name}: ${inside}`;
      });
    };
    // Dotfiles, with a folder of the project's name further in.
    const dots = join(root, "dots");
    repo(dots, [".zshrc", ".config/app/init.lua"]);
    const inDots = join(dots, "app");
    mkdirSync(inDots);
    assert.deepEqual(
      await placed(inDots, [join(inDots, "src/a.ts"), join(dots, "plan/b.md")]),
      ["project app: src/a.ts", "other dots: plan/b.md"],
    );
    const mono = join(root, "mono");
    repo(mono, ["packages/ui/c.ts", "packages/web/d.ts"]);
    assert.deepEqual(
      await placed(join(mono, "packages/web"), [
        join(mono, "packages/web/d.ts"),
        join(mono, "packages/ui/c.ts"),
      ]),
      ["project mono: packages/web/d.ts", "project mono: packages/ui/c.ts"],
    );
  });

  test("what is in the project's folders is the project's", async () => {
    const linked = join(root, "linked-app");
    const plain = join(root, "plain-folder");
    for (const dir of [
      join(project, "vendor", "lib", ".git"),
      join(linked, ".git"),
      join(plain, "tool", ".git"),
      join(root, "neighbour", ".git"),
    ])
      mkdirSync(dir, { recursive: true });
    // A submodule's names the repository it is in, and is no worktree.
    for (const top of [project, worktree]) {
      mkdirSync(join(top, "sub"), { recursive: true });
      writeFileSync(join(top, "sub", ".git"), "gitdir: ../.git/modules/sub\n");
    }
    const files = [
      join(project, "vendor", "lib", "a.ts"),
      join(project, "sub", "b.ts"),
      join(worktree, "sub", "c.ts"),
      join(linked, "src", "d.ts"),
      join(plain, "tool", "e.ts"),
      join(plain, "f.md"),
      join(root, "neighbour", "g.ts"),
    ];
    const places = await new SessionFolders(project).of(files, [
      project,
      linked,
      plain,
    ]);
    assert.deepEqual(
      files.map((file) => {
        const { name, kind, inside } = places.get(file) ?? {};
        return `${kind} ${name}: ${inside}`;
      }),
      [
        "project app: vendor/lib/a.ts",
        "project app: sub/b.ts",
        "worktree app-fix: sub/c.ts",
        "project linked-app: src/d.ts",
        "project plain-folder: tool/e.ts",
        "project plain-folder: f.md",
        "other neighbour: g.ts",
      ],
    );
  });

  test("a folder reached by a link is one, and loose files are grouped", async () => {
    const link = join(root, "link-to-clone");
    symlinkSync(clone, link);
    const under = join(homedir(), "fe309-no-such-folder");
    const places = await new SessionFolders(project).of(
      [
        join(clone, "a.ts"),
        join(link, "b.ts"),
        join(under, "one", "a.md"),
        join(under, "two", "b.md"),
        join(homedir(), "fe309.md"),
        join(project, "gone", "deep", "c.ts"),
      ],
      [project],
    );
    assert.deepEqual(
      [...places.values()].map(({ name, kind, inside }) => [
        name,
        kind,
        inside,
      ]),
      [
        ["clone-of-app", "other", "a.ts"],
        ["clone-of-app", "other", "b.ts"],
        ["app", "project", "gone/deep/c.ts"],
        ["fe309-no-such-folder", "other", "one/a.md"],
        ["fe309-no-such-folder", "other", "two/b.md"],
        ["~", "other", "fe309.md"],
      ],
    );
  });

  // The last: it tells of all the reads above.
  test("no git ran", () => {
    assert.equal(existsSync(ran), false);
    execFileSync("git");
    assert.equal(existsSync(ran), true, "one that ran would be told");
  });
});
