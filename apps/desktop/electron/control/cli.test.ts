// What `lanework-control` sends for an act on a page (BE-81): the user allows
// a shell command, so it does nothing that needs a card of its own to read.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { controlHelp, parseArgs, runControlCli } from "./cli";

const step = { do: "press", ref: "e1" };

describe("browser.act from a shell", () => {
  it("takes one act, and no list of them", async () => {
    const folder = mkdtempSync(join(tmpdir(), "lanework-cli-"));
    try {
      const file = join(folder, "steps.json");
      const list = JSON.stringify({ steps: [step, step] });
      writeFileSync(file, list);
      for (const input of [
        ["--input", file],
        ["--json", list],
        ["--json", '{"steps":null}'],
      ])
        assert.throws(
          () => parseArgs(["browser.act", ...input]),
          /browser_act tool, or act one at a time/,
        );
      const lines: string[] = [];
      const code = await runControlCli(
        ["browser.act", "--input", file],
        {},
        (line) => lines.push(line),
      );
      assert.equal(code, 1);
      assert.match(lines.join(), /"ok":false.*"retryable":false/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    const one = parseArgs(["browser.act", "--json", JSON.stringify(step)]);
    assert.ok(one.kind === "call");
    assert.deepEqual(one.input, step);
  });

  it("is not told of a list", () => {
    const [, act = ""] = controlHelp().split("  browser.act ");
    assert.doesNotMatch(act.split("\n  conversations.list")[0] ?? "", /steps/);
  });
});
