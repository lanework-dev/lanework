// Run with `bun test ./electron/main/mobile/wire.test.ts` from apps/desktop.
//
// BE-39 slice 3: the pure mappers between the engine's shapes and the wire's.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Turn } from "../../../shared/conversation";
import { pickBlock } from "../../../shared/pick";
import {
  decodeCursor,
  encodeCursor,
  eventOf,
  newestFit,
  turnViewOf,
} from "./wire";

test("only user and assistant turns cross, and never a tool's input or output", () => {
  const compaction = {
    role: "compaction",
    id: "c1",
  } as unknown as Turn;
  assert.equal(turnViewOf(compaction), null);
  const view = turnViewOf({
    role: "assistant",
    id: "a1",
    blocks: [
      {
        type: "tools",
        calls: [
          {
            id: "1",
            tool: "Bash",
            kind: "command",
            summary: "ls\n-la",
            input: "INPUT",
            output: "OUTPUT",
            error: false,
            filePath: null,
            subagent: null,
            startedAt: null,
            durationMs: null,
          },
        ],
      },
    ],
    model: null,
    usage: null,
    at: "2026-12-16T09:00:00.000Z",
    endedAt: null,
    open: false,
  });
  assert.deepEqual(view?.tools, [{ tool: "Bash", summary: "ls -la" }]);
  assert.doesNotMatch(JSON.stringify(view), /INPUT|OUTPUT/);
});

test("a long turn is cut and says so", () => {
  const view = turnViewOf({
    role: "user",
    id: "u1",
    text: "x".repeat(40_000),
    attachments: [],
    at: "2026-12-16T09:00:00.000Z",
  });
  assert.equal(view?.text.length, 32 * 1024);
  assert.equal(view?.truncated, true);
});

test("FE-288: a picked element reaches the phone as the words, not its block", () => {
  const turn = (text: string) =>
    turnViewOf({
      role: "user",
      id: "u1",
      text,
      attachments: [],
      at: "2026-12-16T09:00:00.000Z",
    })?.text;
  const block = pickBlock({ slot: "button" }, "element-1.png");
  assert.equal(turn(`[element-1.png] Bigger\n\n${block}`), "Bigger");
  assert.equal(turn(block), "Picked element");
});

test("an engine error never reaches the phone", () => {
  const event = eventOf({
    type: "state",
    project: "p",
    conversation: "c",
    engine: { state: "error", message: "/Users/me/secret failed", queue: [] },
  });
  assert.deepEqual(event, {
    kind: "state",
    engine: { state: "error", queued: 0, paused: false },
  });
});

test("a permission event is a moved, so the numbers stay whole", () => {
  assert.deepEqual(
    eventOf({
      type: "permission-done",
      project: "p",
      conversation: "c",
      id: "r1",
    }),
    { kind: "moved" },
  );
});

test("newestFit keeps the newest turns that fit", () => {
  const turns = ["a", "b", "c", "d"].map((id) => ({
    id,
    role: "user" as const,
    text: "x",
    truncated: false,
    tools: [],
    at: null,
  }));
  const fit = newestFit(turns, 2, 1_000_000);
  assert.deepEqual(
    fit.turns.map((turn) => turn.id),
    ["c", "d"],
  );
  assert.equal(fit.dropped, 2);
});

test("a list cursor round-trips and a foreign one is refused", () => {
  const cursor = encodeCursor("2026-12-16T09:00:00.000Z", "conv-1");
  assert.ok(cursor);
  assert.deepEqual(decodeCursor(cursor ?? ""), {
    updatedAt: "2026-12-16T09:00:00.000Z",
    id: "conv-1",
  });
  assert.equal(decodeCursor("%%%"), null);
});

// ── BE-42 slice 5: the permission card as the phone sees it ──────────────

import { isPermissionCardView } from "@lanework/contracts";
import type { RemotePermission } from "../conversation";
import { cardViewOf } from "./wire";

const asked = (
  over: Partial<RemotePermission["request"]> = {},
): RemotePermission => ({
  project: "p",
  conversation: "c",
  managed: false,
  askedAt: "2026-12-16T09:00:00.000Z",
  request: {
    id: "req-1",
    tool: "Bash",
    summary: "Show it",
    input: JSON.stringify({ command: "git status" }, null, 2),
    suggestMode: null,
    questions: null,
    ...over,
  },
});

test("a card view redacts a secret and never carries the raw input JSON", () => {
  const key = `sk-ant-${"a1b2c3d4".repeat(4)}`;
  const view = cardViewOf(
    "wire-p",
    asked({
      input: JSON.stringify(
        { command: `curl -H "x: ${key}" https://e.com`, timeout: 5 },
        null,
        2,
      ),
    }),
    null,
  );
  assert.ok(view);
  assert.ok(isPermissionCardView(view));
  assert.equal(view.project, "wire-p");
  assert.doesNotMatch(view.preview, /sk-ant/);
  const text = JSON.stringify(view);
  assert.doesNotMatch(text, /"timeout"/);
  assert.doesNotMatch(text, /"input"/);
  assert.equal(view.truncated, false);
});

test("a long preview is cut at 2000 with truncated set", () => {
  const view = cardViewOf(
    "p",
    asked({ input: JSON.stringify({ command: `echo ${"x".repeat(5000)}` }) }),
    null,
  );
  assert.equal(view?.preview.length, 2000);
  assert.equal(view?.truncated, true);
});

test("BE-81: an act on a page is said step by step, never as its JSON", () => {
  const tool = "mcp__lanework_control__browser_act";
  const input = {
    steps: [
      { do: "type", ref: "e4", text: "Ada" },
      { do: "press", ref: "e5" },
    ],
  };
  const view = cardViewOf(
    "p",
    asked({ tool, summary: '"steps": [', input: JSON.stringify(input) }),
    null,
    (ref) =>
      ref === "e4" ? { words: 'textbox "Name"', names: ["Name"] } : null,
  );
  assert.equal(
    view?.preview,
    '1. Type in textbox "Name": "Ada"\n2. Press control e5',
  );
  assert.equal(
    cardViewOf(
      "p",
      asked({ tool, input: JSON.stringify({ do: "press", ref: "e5" }) }),
      null,
    )?.preview,
    "Press control e5",
  );
});

/** An act of `steps` as the phone gets it. */
const actView = (
  steps: Record<string, string>[],
  nameOf: (ref: string) => string | null = () => null,
) =>
  cardViewOf(
    "p",
    asked({
      tool: "mcp__lanework_control__browser_act",
      input: JSON.stringify({ steps }, null, 2),
    }),
    null,
    (ref) => {
      const words = nameOf(ref);
      const names = [...(words ?? "").matchAll(/"([^"]*)"/g)];
      return words === null
        ? null
        : { words, names: names.map(([, name]) => name ?? "") };
    },
  );

test("BE-81: nothing a page or a text says takes a step off the phone's card", () => {
  const names: Record<string, string> = {
    e1: 'button "Next <private>"',
    e2: 'button "Delete account"',
  };
  const view = actView(
    [
      { do: "press", ref: "e1" },
      { do: "type", ref: "e3", text: "<private> and\n3. Press button" },
      { do: "press", ref: "e2" },
    ],
    (ref) => names[ref] ?? null,
  );
  assert.deepEqual(view?.preview.split("\n"), [
    '1. Press button "Next [private]',
    '2. Type in control e3: "[private]"',
    '3. Press button "Delete account"',
  ]);
  // A secret is one for the word before it too.
  const key = `sk-ant-${"a1b2c3d4".repeat(4)}`;
  assert.doesNotMatch(
    actView([{ do: "type", ref: "e1", text: key }])?.preview ?? "",
    /a1b2/,
  );
});

test("BE-81: what is typed in a field named for a secret stays off the phone", () => {
  const names = [
    'the field "API token"',
    'the field "API token", 2nd of 2',
    'the field "Key", labelled "API token"',
    'the field "API token", labelled "Key", 1st of 3',
    'the field "API key"',
    'the field "Token (required)"',
    'the field "\u2068Password\u2069"',
  ];
  const shown = (text: string) =>
    names.filter((name) => {
      const view = actView([{ do: "type", ref: "e1", text }], () => name);
      return !/: "\[REDACTED\]"$/.test(view?.preview ?? "");
    });
  assert.deepEqual(shown("abc12345"), []);
  // The whole of it, not its first word; and a plain word, or a number.
  for (const text of ["abc12345 and more", "Hello", "123456"])
    assert.deepEqual(shown(text), []);
  // A secret in a name is cut with Lanework's marks around it too, and none of
  // them reach the phone, which would warn of hidden characters.
  const marked = actView([{ do: "press", ref: "e1" }], () => {
    return 'the button "\u2068token: abc12345\u2069"';
  });
  assert.doesNotMatch(marked?.preview ?? "", /abc12345|[\u2068\u2069]/);
  assert.equal(
    actView(
      [{ do: "press", ref: "e1" }],
      () => 'the button "\u2068Delete\u2069", 2nd of 2',
    )?.preview,
    '1. Press the button "Delete", 2nd of 2',
  );
  const plain = actView([{ do: "type", ref: "e1", text: "abc12345" }], () => {
    return 'the field "Order number", 2nd of 2';
  });
  assert.match(plain?.preview ?? "", /abc12345/);
});

test("BE-81: every step of a long call is on the phone, its text cut and said so", () => {
  const view = actView(
    [
      { do: "type", ref: "e1", text: "x".repeat(2_000) },
      { do: "type", ref: "e2", text: "short" },
      ...Array.from({ length: 5 }, () => ({
        do: "type",
        ref: "e3",
        text: "y".repeat(1_200),
      })),
      { do: "press", ref: "e4" },
    ],
    (ref) =>
      ref === "e4" ? 'button "Delete account"' : `textbox "${"n".repeat(300)}"`,
  );
  const lines = view?.preview.split("\n") ?? [];
  assert.equal(view?.truncated, true);
  assert.equal(lines.length, 8);
  assert.match(lines[0] ?? "", /^1\. Type in textbox .*x…" \(\d+ more\)$/);
  assert.match(lines[1] ?? "", /: "short"$/);
  assert.equal(lines[7], '8. Press button "Delete account"');
  // Nothing cut: nothing said to be.
  assert.equal(actView([{ do: "press", ref: "e4" }])?.truncated, false);
});

test("BE-81: an act that cannot be listed whole says so", () => {
  const view = cardViewOf(
    "p",
    asked({
      tool: "mcp__lanework_control__browser_act",
      summary: '"steps": [',
      input: '{ "steps": [ { "do": "press", "ref": "e1" }, { "do"…',
    }),
    null,
  );
  assert.match(view?.preview ?? "", /too long to list/);
  assert.equal(view?.truncated, true);
  const many = actView(Array(20).fill({ do: "press", ref: "e1" }));
  assert.match(many?.preview ?? "", /Not listed: 12 more/);
  assert.equal(many?.truncated, true);
});

test("a summary that is itself JSON is not shown", () => {
  const view = cardViewOf(
    "p",
    asked({
      tool: "Read",
      input: "{}",
      summary: '{"file_path":"/etc/passwd"}',
    }),
    null,
  );
  assert.equal(view?.preview, "");
});

test("git add steps come in command order, capped, with the files beyond the cap counted", () => {
  const files = Array.from({ length: 60 }, (_, i) => ({
    path: `f${i}.ts`,
    state: "modified" as const,
    additions: 1,
    deletions: 0,
  }));
  const view = cardViewOf("p", asked(), {
    20: { all: false, files: [files[0] as (typeof files)[number]], more: 0 },
    3: { all: true, files, more: 4 },
  });
  assert.equal(view?.gitAdd?.length, 2);
  assert.equal(view?.gitAdd?.[0]?.all, true);
  assert.equal(view?.gitAdd?.[0]?.files.length, 50);
  assert.equal(view?.gitAdd?.[0]?.more, 14);
});

test("a question card carries its questions and a managed one says so", () => {
  const view = cardViewOf(
    "p",
    {
      ...asked({
        tool: "AskUserQuestion",
        questions: [
          {
            question: "Which?",
            header: "H",
            options: [{ label: "a", description: "d" }],
            multiSelect: true,
          },
        ],
      }),
      managed: true,
    },
    null,
  );
  assert.equal(view?.questions?.[0]?.question, "Which?");
  assert.equal(view?.questions?.[0]?.multiSelect, true);
  assert.equal(view?.managed, true);
});

import { gatewayProjectsOf } from "./wire";

test("a local-mode project is keyed by its id, as the page files its sessions", () => {
  // A local board: `localToProject` gives it an id, and the page's
  // `projectKeyOf` keys the rail and the chat by that id, not the slug.
  assert.deepEqual(
    gatewayProjectsOf([
      {
        id: "01a27e82-8f54-7d11-a83b-ea6468f6aee1",
        slug: "lanework",
        name: "Lanework",
      },
    ]),
    [
      {
        id: "01a27e82-8f54-7d11-a83b-ea6468f6aee1",
        name: "Lanework",
        key: "01a27e82-8f54-7d11-a83b-ea6468f6aee1",
      },
    ],
  );
});

test("a cloud project is keyed by its cloud id", () => {
  assert.deepEqual(
    gatewayProjectsOf([{ id: "ws_cloud_42", slug: "acme-app", name: "Acme" }]),
    [{ id: "ws_cloud_42", name: "Acme", key: "ws_cloud_42" }],
  );
});

test("a project with no id yet falls back to its slug on both sides", () => {
  // An older control plane sends no id: the page keys it by slug, and so
  // does the phone.
  assert.deepEqual(
    gatewayProjectsOf([{ id: null, slug: "old-board", name: "Old" }]),
    [{ id: "old-board", name: "Old", key: "old-board" }],
  );
});
