// Run with `bun test ./electron/main/conversation/turn-edits.test.ts`.
//
// What a turn did to each file, net of its own edits (FE-284), and how each
// agent's record of an edit is read. Pure: nothing here touches a disk.
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { describe, test } from "node:test";
import type { ToolCallFields } from "../acp/schema";
import { agyEdits } from "./antigravity-protocol";
import {
  claudeChanges,
  codexEdits,
  type FileEdit,
  netFiles,
  netPatch,
  opencodeEdits,
  turnFiles,
} from "./turn-edits";

const FOLDER = "/work/app";
const HOME = "/Users/someone";
const full = (path: string) => (isAbsolute(path) ? path : join(FOLDER, path));

const shown = (edits: FileEdit[]) => turnFiles(edits, FOLDER, HOME);
const file = (path: string, ...changes: FileEdit["changes"]): FileEdit => ({
  path: full(path),
  changes,
});
/** A hunk from its lines, the first of them line `at` of the old file. */
const hunk = (at: number, ...lines: string[]): FileEdit["changes"][number] => ({
  kind: "hunks",
  hunks: [{ at, lines }],
});
/** The `+` and `-` lines of the one file `edits` changed. */
const changed = (edits: FileEdit[]) => {
  const [only] = netFiles(edits);
  assert.ok(only);
  return netPatch(only, "a.ts")
    .patch.split("\n")
    .filter((line) => /^[+-](?![+-]{2} )/.test(line));
};

describe("a turn's edits, by file (FE-284)", () => {
  test("a file edited twice is one row with its net change", () => {
    const edits = [
      file("a.ts", hunk(1, "-one", "+two", "+three")),
      file("a.ts", hunk(2, "-three", "+four")),
    ];
    assert.deepEqual(shown(edits), [
      { path: "a.ts", op: "modified", added: 2, removed: 1 },
    ]);
    assert.deepEqual(changed(edits), ["-one", "+two", "+four"]);
  });

  test("a new file counts as it ended, not as it was first written", () => {
    assert.deepEqual(
      shown([
        file("a.ts", { kind: "create", text: "one\ntwo\n" }),
        file("a.ts", hunk(2, "-two", "+three", "+four")),
      ]),
      [{ path: "a.ts", op: "added", added: 3, removed: 0 }],
    );
  });

  test("a file made and deleted in the same turn is not listed", () => {
    assert.deepEqual(
      shown([
        file("a.ts", { kind: "create", text: "one\n" }),
        file("a.ts", { kind: "delete", text: "one\n" }),
      ]),
      [],
    );
  });

  test("a file written over with no old text has no counts", () => {
    assert.deepEqual(shown([file("a.ts", { kind: "write", text: "new\n" })]), [
      { path: "a.ts", op: "modified", added: null, removed: null },
    ]);
  });

  test("a file outside the folder says where it is", () => {
    const paths = shown([
      file("src/index.ts", hunk(1, "+x")),
      file("/Users/someone/notes.md", hunk(1, "+x")),
      file("/etc/thing.conf", hunk(1, "+x")),
      file("/work/app-two/index.ts", hunk(1, "+x")),
    ]).map(({ path }) => path);
    assert.deepEqual(paths, [
      "src/index.ts",
      "~/notes.md",
      "/etc/thing.conf",
      "/work/app-two/index.ts",
    ]);
  });

  test("Claude: a file written whole counts only the lines that changed", () => {
    const changes = claudeChanges(
      "Write",
      { file_path: full("a.ts"), content: "one\ntwo\nthree\n" },
      {
        type: "update",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 3,
            lines: [" one", " two", "+three"],
          },
        ],
        originalFile: "one\ntwo\n",
      },
      "The file a.ts has been updated.",
    );
    assert.deepEqual(shown([file("a.ts", ...changes)]), [
      { path: "a.ts", op: "modified", added: 1, removed: 0 },
    ]);
  });

  test("Claude: a sub-agent's edit, with no structured patch, is counted", () => {
    const changes = claudeChanges(
      "Edit",
      { old_string: "one", new_string: "one\ntwo" },
      undefined,
      "The file a.ts has been updated successfully.",
    );
    const edits = [file("a.ts", ...changes)];
    assert.deepEqual(shown(edits), [
      { path: "a.ts", op: "modified", added: 1, removed: 0 },
    ]);
    const [only] = netFiles(edits);
    assert.ok(only);
    // It is a piece of the file: its lines have no numbers to show.
    assert.equal(netPatch(only, "a.ts").numbered, false);
  });

  test("Codex: an add, a delete and a rename with a change", () => {
    const edits = codexEdits(
      {
        type: "FileChange",
        status: "completed",
        changes: {
          "old.ts": {
            type: "update",
            unified_diff: "@@ -1 +1 @@\n-a\n+b\n",
            move_path: "new.ts",
          },
          "gone.ts": { type: "delete", content: "x\ny\n" },
          "add.ts": { type: "add", content: "1\n2\n3\n" },
        },
      },
      full,
    );
    assert.deepEqual(shown(edits), [
      { path: "new.ts", from: "old.ts", op: "renamed", added: 1, removed: 1 },
      { path: "gone.ts", op: "deleted", added: 0, removed: 2 },
      { path: "add.ts", op: "added", added: 3, removed: 0 },
    ]);
  });

  test("OpenCode: a patch is counted, a failed edit is not", () => {
    const part = (status: string) => ({
      type: "tool",
      name: "edit",
      state: {
        status,
        input: { path: "a.ts", oldString: "a", newString: "b" },
        metadata: {
          files: [
            {
              file: "a.ts",
              status: "modified",
              patch: "@@ -1,2 +1,2 @@\n-a\n+b\n c\n",
            },
          ],
        },
      },
    });
    assert.deepEqual(shown(opencodeEdits(part("completed"), full)), [
      { path: "a.ts", op: "modified", added: 1, removed: 1 },
    ]);
    assert.deepEqual(opencodeEdits(part("error"), full), []);
  });

  test("OpenCode: a write is new only when its answer says so", () => {
    const write = (said: string) =>
      shown(
        opencodeEdits(
          {
            type: "tool",
            name: "write",
            state: {
              status: "completed",
              input: { path: "a.ts", content: "one\ntwo\n" },
              content: [{ type: "text", text: said }],
            },
          },
          full,
        ),
      );
    assert.deepEqual(write("Created file successfully: a.ts"), [
      { path: "a.ts", op: "added", added: 2, removed: 0 },
    ]);
    assert.deepEqual(write("Wrote file successfully: a.ts"), [
      { path: "a.ts", op: "modified", added: null, removed: null },
    ]);
  });

  test("Antigravity: an edit is counted, a failed one is not", () => {
    const call = (status: ToolCallFields["status"]): ToolCallFields => ({
      toolCallId: "call_1",
      kind: "edit",
      status,
      content: [
        {
          type: "diff",
          path: full("a.md"),
          oldText: "a\nb\n",
          newText: "a\nc\nd\n",
        },
      ],
    });
    assert.deepEqual(shown(agyEdits(call("completed"), FOLDER)), [
      { path: "a.md", op: "modified", added: 2, removed: 1 },
    ]);
    assert.deepEqual(agyEdits(call("failed"), FOLDER), []);
  });

  test("a very long change is cut, and says so", () => {
    const text = Array.from({ length: 5_000 }, (_, at) => `line ${at}\n`);
    const edits = [file("a.ts", { kind: "create", text: text.join("") })];
    assert.equal(shown(edits)[0]?.added, 5_000);
    const [only] = netFiles(edits);
    assert.ok(only);
    assert.equal(netPatch(only, "a.ts").cut, true);
  });
});
