// Run with `bun test ./electron/main/conversation/messaging/direct.test.ts`.
//
// Claude's own message to a session of another project, with a project turned
// off (FE-301): refused with what the switch says, and nothing else is.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { directDenied } from "./direct";
import { createMessagingPolicy, messagingAnswersOf } from "./policy";

const NAMES: Record<string, string> = { "p-shop": "Shop", "p-billing": "Bill" };

/** What a conductor of Shop is told of `tool` with `input`. */
function told(off: string[], tool: string, input: unknown) {
  return directDenied(
    {
      policy: createMessagingPolicy({
        answers: {
          get: () => messagingAnswersOf({ off }),
          set: () => {},
        },
        ask: async () => "deny",
      }),
      projectOf: (pid) =>
        pid === 11 ? "p-shop" : pid === 22 ? "p-billing" : null,
      named: async (keys) => keys.map((id) => ({ id, name: NAMES[id] ?? id })),
    },
    "p-shop",
    tool,
    input,
  );
}
const to = (pid: number) => ({ to: `uds:/tmp/cc-socks/${pid}.sock` });

describe("SendMessage straight to a session of another project", () => {
  test("is refused when either project is off, in the switch's words", async () => {
    assert.match(
      (await told(["p-billing"], "SendMessage", to(22))) ?? "",
      /^Messages with other projects are turned off for Bill: /,
    );
    assert.match(
      (await told(["p-shop"], "SendMessage", to(22))) ?? "",
      /turned off for Shop: /,
    );
  });

  test("goes when both are on, or a third one is off", () => {
    assert.equal(told([], "SendMessage", to(22)), null);
    assert.equal(told(["p-docs"], "SendMessage", to(22)), null);
  });

  test("inside the project, and to a sub-agent, it always goes", () => {
    const off = ["p-shop", "p-billing"];
    assert.equal(told(off, "SendMessage", to(11)), null);
    assert.equal(told(off, "SendMessage", { to: "a1b2c3d4e5f6a7b8" }), null);
  });

  test("an address that cannot be placed is not guessed at", () => {
    const off = ["p-shop", "p-billing"];
    for (const input of [
      to(33),
      { to: "Billing lead" },
      { to: "uds:/tmp/cc-socks/22.sock.old" },
      { to: 22 },
      {},
      null,
      undefined,
    ])
      assert.equal(told(off, "SendMessage", input), null);
  });

  test("no other tool is asked about", () => {
    assert.equal(told(["p-billing"], "Bash", to(22)), null);
  });
});
