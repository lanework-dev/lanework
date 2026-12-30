// Run with `bun test ./electron/main/terminal/thread-files.test.ts`.
//
// A chat of several sessions is archived, brought back and deleted whole
// (BE-80), over real files: left to its first session, it came back.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, test } from "node:test";
import type { HarnessAgent } from "../../../shared/harness";
import type { TerminalAgent } from "../../../shared/terminal";
import {
  archiveAgentTranscript,
  hasFolderChat,
  unarchiveAgentTranscript,
} from "./agent-archive";
import { deleteAgentTranscript } from "./agent-delete";
import { opencodeHas } from "./opencode-sessions";
import {
  archivedFiles,
  chatFacts,
  deleteThread,
  moveThread,
  type ThreadFile,
  threadFiles,
  wholeChats,
} from "./thread-files";
import {
  chatOfSession,
  type RailThreadSession,
  sessionsOfRow,
  setRailThreads,
} from "./thread-rail";

const dir = mkdtempSync(join(tmpdir(), "thread-files-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => setRailThreads(null));

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const FOLDER = "/work/app";
const claude = (agent: HarnessAgent): agent is TerminalAgent =>
  agent === "claude";
const noCodex = () => Promise.reject(new Error("No Codex here."));

let made = 0;
/** A home with a transcript for each of `parts`. */
function home(parts: readonly number[]) {
  const root = join(dir, String(++made));
  const live = join(root, ".claude", "projects", "-work-app");
  mkdirSync(live, { recursive: true });
  for (const n of parts)
    writeFileSync(
      join(live, `${id(n)}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: FOLDER })}\n`,
    );
  const has = (where: "live" | "archive") => (part: ThreadFile) =>
    hasFolderChat(root, FOLDER, part.agent, part.id, where);
  const archive = ({ agent, id: name }: ThreadFile) =>
    archiveAgentTranscript(root, FOLDER, agent, name, noCodex);
  const back = async ({ agent, id: name }: ThreadFile) => {
    await unarchiveAgentTranscript(root, FOLDER, agent, name, noCodex);
  };
  const remove = ({ agent, id: name }: ThreadFile) =>
    deleteAgentTranscript(root, FOLDER, agent, name);
  return {
    live: () =>
      readdirSync(live)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => Number(name.slice(-7, -6)))
        .sort(),
    has,
    archive,
    back,
    remove,
    file: (n: number) => join(live, `${id(n)}.jsonl`),
  };
}
const files = (...parts: number[]): ThreadFile[] =>
  parts.map((n) => ({ agent: "claude", id: id(n) }));

describe("a chat's sessions", () => {
  const chain: RailThreadSession[] = [1, 2, 3].map((n) => ({
    conversation: id(n),
    agent: "claude",
  }));
  test("are the whole thread, whichever of them is named", () => {
    setRailThreads({
      chainOf: (one) =>
        chain.some((part) => part.conversation === one) ? chain : [],
    });
    for (const n of [1, 2, 3])
      assert.deepEqual(sessionsOfRow("claude", id(n)), chain);
    assert.deepEqual(sessionsOfRow("codex", id(9)), [
      { conversation: id(9), agent: "codex" },
    ]);
    assert.equal(chatOfSession(id(1)), null);
    assert.deepEqual(chatOfSession(id(3)), {
      sessionId: id(1),
      harness: "claude",
    });
  });

  test("a session outside the chain it is told is acted on alone", () => {
    // Links A -> B and A -> C in a damaged file: B's chain is A's, without B.
    const [a, b, c] = chain as [
      RailThreadSession,
      RailThreadSession,
      RailThreadSession,
    ];
    setRailThreads({ chainOf: () => [a, c] });
    assert.deepEqual(sessionsOfRow("claude", id(2)), [b]);
    assert.equal(chatOfSession(id(2)), null);
    assert.deepEqual(sessionsOfRow("claude", id(3)), [a, c]);
  });

  test("an archive takes those it can hold, one CLI's or none", () => {
    const later = { conversation: "x", agent: "opencode" } as const;
    assert.deepEqual(archivedFiles([...chain, later], claude), files(1, 2, 3));
    assert.throws(() => archivedFiles([later], claude), /no archive/);
  });

  test("are asked about as one chat, by its first title and newest date", async () => {
    setRailThreads({
      chainOf: (one) =>
        chain.some((part) => part.conversation === one) ? chain : [],
    });
    const named = [2, 1, 9].map((n) => ({ agent: "claude", id: id(n) }));
    const chats = wholeChats(named);
    assert.deepEqual(
      chats.map(({ sessions }) => sessions.length),
      [3, 1],
    );
    const facts = (known: Record<string, [string, string]>) =>
      chatFacts(chain, async ({ conversation }) => {
        const [title, updatedAt] = known[conversation] ?? [];
        return title && updatedAt ? { title, updatedAt } : null;
      });
    assert.deepEqual(
      await facts({
        [id(1)]: ["First", "2026-10-01"],
        [id(2)]: ["Second", "2026-11-01"],
        [id(3)]: ["Third", "2026-12-01"],
      }),
      { title: "First", updatedAt: "2026-12-01" },
    );
    // Those with no file left say nothing.
    assert.deepEqual(await facts({ [id(2)]: ["Second", "2026-11-01"] }), {
      title: "Second",
      updatedAt: "2026-11-01",
    });
    assert.equal(await facts({}), null);
  });

  test("one that cannot be moved stops it before anything is", () => {
    assert.throws(
      () =>
        threadFiles(
          [...chain, { conversation: "x", agent: "antigravity" }],
          claude,
          "No archive.",
        ),
      /No archive/,
    );
  });
});

describe("archive and restore", () => {
  test("take every session, and bring every one back", async () => {
    const at = home([1, 2, 3]);
    const all = files(1, 2, 3);
    await moveThread(all, at.has("live"), at.archive, at.back);
    assert.deepEqual(at.live(), []);
    await moveThread(all, at.has("archive"), at.back, at.archive);
    assert.deepEqual(at.live(), [1, 2, 3]);
  });

  test("one with no file left is passed over", async () => {
    const at = home([1, 3]);
    const moved = await moveThread(
      files(1, 2, 3),
      at.has("live"),
      at.archive,
      at.back,
    );
    assert.deepEqual(moved, files(3, 1));
    assert.deepEqual(at.live(), []);
  });

  test("one that fails puts the others back", async () => {
    const at = home([1, 2, 3]);
    await assert.rejects(
      moveThread(
        files(1, 2, 3),
        at.has("live"),
        (part) =>
          part.id === id(1)
            ? Promise.reject(new Error("disk full"))
            : at.archive(part),
        at.back,
      ),
      /none was: disk full/,
    );
    assert.deepEqual(at.live(), [1, 2, 3]);
  });

  test("a chat with no file at all says so", async () => {
    const at = home([]);
    for (const parts of [files(1), files(1, 2)])
      await assert.rejects(
        moveThread(parts, at.has("live"), at.archive, at.back),
        /no file here/,
      );
  });
});

describe("delete", () => {
  test("takes every session", async () => {
    const at = home([1, 2, 3]);
    await deleteThread(files(1, 2, 3), at.has("live"), at.remove);
    assert.deepEqual(at.live(), []);
  });

  test("one that cannot be read stops it before any is", async () => {
    const at = home([1, 3]);
    // There, and no file: read, it fails as a locked one does.
    mkdirSync(at.file(2));
    const act = (what: "delete" | "archive") =>
      what === "delete"
        ? deleteThread(files(1, 2, 3), at.has("live"), at.remove)
        : moveThread(files(1, 2, 3), at.has("live"), at.archive, at.back);
    for (const what of ["delete", "archive"] as const) {
      await assert.rejects(act(what), /could not be read \(EISDIR\)/);
      assert.deepEqual(at.live(), [1, 2, 3]);
    }
  });

  test("OpenCode's is missing only when its database says so", async () => {
    const data = join(dir, "opencode");
    assert.equal(await opencodeHas(data, FOLDER, "ses_1"), false);
    mkdirSync(data);
    writeFileSync(join(data, "opencode.db"), "not a database");
    await assert.rejects(opencodeHas(data, FOLDER, "ses_1"), /could not be/);
  });

  test("one that fails says how far it came, and can be done again", async () => {
    const at = home([1, 2, 3]);
    let broken = true;
    const remove = (part: ThreadFile) =>
      broken && part.id === id(2)
        ? Promise.reject(new Error("locked"))
        : at.remove(part);
    const once = () => deleteThread(files(1, 2, 3), at.has("live"), remove);
    await assert.rejects(once(), /3 parts\. The newest 1 were deleted.*locked/);
    // Its first session is there still, so the rail lists it.
    assert.equal(existsSync(at.file(1)), true);
    broken = false;
    await once();
    assert.deepEqual(at.live(), []);
  });
});
