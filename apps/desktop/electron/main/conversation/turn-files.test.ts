// Run with `bun test ./electron/main/conversation/turn-files.test.ts`.
//
// The files each turn of a Claude transcript edited (FE-284), against a fake
// home folder: whose edits they are, and one file's diff read back.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { TurnFile } from "../../../shared/conversation";
import { claudeProjectDir } from "../terminal/agent-sessions";
import { readConversation } from "./transcript";
import {
  countSubagentFiles,
  readTurnDiff,
  withSubagentFiles,
} from "./turn-files";

const home = mkdtempSync(join(tmpdir(), "lanework-fe284-"));
const folder = "/work/one-folder";
const dir = join(home, ".claude", "projects", claudeProjectDir(folder));
after(() => rmSync(home, { recursive: true, force: true }));

let clock = Date.parse("2026-12-27T10:00:00.000Z");
const at = () => {
  clock += 1000;
  return new Date(clock).toISOString();
};
let n = 0;
const base = () => ({ uuid: `l-${++n}`, cwd: folder, timestamp: at() });

const user = (content: unknown, extra: object = {}) => ({
  ...base(),
  type: "user",
  message: { role: "user", content },
  ...extra,
});
const call = (id: string, name: string, input: object) => ({
  ...base(),
  type: "assistant",
  message: {
    id: `msg-${n}`,
    role: "assistant",
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id, name, input }],
  },
});
const result = (id: string, content: string, extra: object = {}, bad = false) =>
  user(
    [
      {
        type: "tool_result",
        tool_use_id: id,
        content,
        ...(bad ? { is_error: true } : {}),
      },
    ],
    extra,
  );
/** An edit of `path` at line `line`, by `lines`, that went through or not. */
const edit = (
  id: string,
  path: string,
  line: number,
  lines: string[],
  bad = false,
) => [
  call(id, "Edit", {
    file_path: join(folder, path),
    old_string: "old",
    new_string: "new",
  }),
  bad
    ? result(id, "The user refused.", {}, true)
    : result(id, "The file has been updated.", {
        toolUseResult: {
          structuredPatch: [
            {
              oldStart: line,
              oldLines: lines.filter((text) => text[0] !== "+").length,
              newStart: line,
              newLines: lines.filter((text) => text[0] !== "-").length,
              lines,
            },
          ],
        },
      }),
];
/** The words that end a turn, and the line that closes it. */
const done = () => [
  {
    ...base(),
    type: "assistant",
    message: {
      id: `msg-${n}`,
      role: "assistant",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "Done." }],
    },
  },
  { ...base(), type: "system", subtype: "turn_duration", durationMs: 1 },
];

const jsonl = (lines: unknown[]) =>
  `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;

function write(id: string, lines: unknown[]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), jsonl(lines));
}

/** The files of each assistant turn, as a read sends them. */
async function filesOf(id: string): Promise<(TurnFile[] | undefined)[]> {
  await countSubagentFiles(home, folder, id, "claude", {});
  const { turns } = await readConversation(home, folder, id);
  return withSubagentFiles(id, turns).flatMap((turn) =>
    turn.role === "assistant" ? [turn.files] : [],
  );
}

const ONE = "aaaaaaaa-2222-4333-8444-555555555555";
const TWO = "bbbbbbbb-2222-4333-8444-555555555555";
const SPLIT = "cccccccc-2222-4333-8444-555555555555";
const OPEN = "dddddddd-2222-4333-8444-555555555555";
const LEAD = "eeeeeeee-2222-4333-8444-555555555555";
const SUB = "a1b2c3d4e5f6a7b8c";

describe("the files a turn edited (FE-284)", () => {
  test("two sessions in one folder each list only their own", async () => {
    write(ONE, [
      user("go"),
      ...edit("t1", "same.ts", 1, ["-a", "+b", "+c"]),
      ...edit("t2", "same.ts", 2, ["-c", "+d"]),
      ...edit("t3", "refused.ts", 1, ["-a", "+b"], true),
      ...done(),
    ]);
    write(TWO, [user("go"), ...edit("t4", "same.ts", 9, ["-q"]), ...done()]);
    assert.deepEqual(await filesOf(ONE), [
      [{ path: "same.ts", op: "modified", added: 2, removed: 1 }],
    ]);
    assert.deepEqual(await filesOf(TWO), [
      [{ path: "same.ts", op: "modified", added: 0, removed: 1 }],
    ]);
  });

  test("a turn a compaction splits counts no edit twice", async () => {
    write(SPLIT, [
      user("go"),
      ...edit("t5", "before.ts", 1, ["-a", "+b"]),
      {
        ...base(),
        type: "system",
        subtype: "compact_boundary",
        compactMetadata: { trigger: "auto", preTokens: 1 },
      },
      user("The summary.", { isCompactSummary: true }),
      ...edit("t6", "after.ts", 1, ["+z"]),
      ...done(),
    ]);
    assert.deepEqual(await filesOf(SPLIT), [
      [{ path: "before.ts", op: "modified", added: 1, removed: 1 }],
      [{ path: "after.ts", op: "modified", added: 1, removed: 0 }],
    ]);
  });

  test("a turn still running lists nothing", async () => {
    write(OPEN, [user("go"), ...edit("t7", "a.ts", 1, ["-a", "+b"])]);
    assert.deepEqual(await filesOf(OPEN), [undefined]);
  });

  test("a sub-agent's edits are its turn's", async () => {
    const start = [
      user("go"),
      call("t8", "Agent", { description: "Write it", prompt: "Write it" }),
    ];
    const sub = [
      call("s1", "Write", {
        file_path: join(folder, "guide.md"),
        content: "# Guide\n\nHello\n",
      }),
      result("s1", "File created successfully at: guide.md"),
    ];
    write(LEAD, [
      ...start,
      result("t8", "Done.", {
        toolUseResult: { status: "completed", agentId: SUB },
      }),
      ...edit("t9", "a.ts", 1, ["-a", "+b"]),
      ...done(),
      user("thanks"),
      ...done(),
    ]);
    const under = join(dir, LEAD, "subagents");
    mkdirSync(under, { recursive: true });
    writeFileSync(join(under, `agent-${SUB}.jsonl`), jsonl(sub));
    assert.deepEqual(await filesOf(LEAD), [
      [
        { path: "guide.md", op: "added", added: 3, removed: 0 },
        { path: "a.ts", op: "modified", added: 1, removed: 1 },
      ],
      undefined,
    ]);
  });

  test("a diff is read back only for a file the turn edited", async () => {
    const { turns } = await readConversation(home, folder, ONE);
    const turn = turns.find((entry) => entry.role === "assistant")?.id ?? "";
    const read = (of: string, path: string) =>
      readTurnDiff(home, folder, ONE, "claude", of, path);
    const diff = await read(turn, "same.ts");
    assert.match(diff.patch, /^-a$/m);
    assert.match(diff.patch, /^\+b$/m);
    assert.match(diff.patch, /^\+d$/m);
    assert.doesNotMatch(diff.patch, /^[+-]c$/m);
    assert.equal(diff.file, join(folder, "same.ts"));
    await assert.rejects(read(turn, "../../etc/passwd"), /did not edit/);
    await assert.rejects(read(turn, "refused.ts"), /did not edit/);
    await assert.rejects(read("no-such-turn", "same.ts"), /not in/);
  });
});
