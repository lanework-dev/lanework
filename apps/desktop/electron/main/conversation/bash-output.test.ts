// Run with `bun test ./electron/main/conversation/bash-output.test.ts`.
//
// A conductor's Bash results are capped (BE-80/D7a) unless the user has a
// limit of their own, wherever they set it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { DEFAULT_SETTINGS } from "../../../shared/conversation";
import { BASH_OUTPUT_MAX, bashOutputCap } from "./bash-output";
import { engineArgs } from "./engine-args";

const dir = mkdtempSync(join(tmpdir(), "bash-output-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

let made = 0;
/** A home, a checkout with a folder in it, and an organisation's folder. */
function place(files: Record<string, string> = {}) {
  const root = join(dir, String(++made));
  mkdirSync(join(root, "repo", ".git"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return (env: Record<string, string | undefined> = {}) =>
    bashOutputCap(env, join(root, "repo", "app"), join(root, "home"), [
      join(root, "managed"),
    ]);
}

describe("the cap on one Bash result", () => {
  test("8,000 characters when the user set nothing", async () => {
    assert.equal(BASH_OUTPUT_MAX, 8_000);
    assert.equal(await place()(), 8_000);
    assert.equal(
      await place({ "home/.claude/settings.json": '{"model":"opus"}' })(),
      8_000,
    );
  });

  test("the variable wins, even empty", async () => {
    assert.equal(await place()({ BASH_MAX_OUTPUT_LENGTH: "50000" }), null);
    assert.equal(await place()({ BASH_MAX_OUTPUT_LENGTH: "" }), null);
  });

  for (const file of [
    "home/.claude/settings.json",
    "home/.claude/remote-settings.json",
    "repo/app/.claude/settings.json",
    "repo/.claude/settings.json",
    "repo/.claude/settings.local.json",
    "managed/managed-settings.json",
    "managed/managed-settings.d/10-shell.json",
  ])
    test(`a limit in ${file} wins`, async () => {
      assert.equal(
        await place({ [file]: '{"bashOutputMaxChars":20000}' })(),
        null,
      );
      assert.equal(
        await place({ [file]: '{"env":{"BASH_MAX_OUTPUT_LENGTH":""}}' })(),
        null,
      );
    });

  test("one above the checkout is another project's", async () => {
    assert.equal(
      await place({
        ".claude/settings.json": '{"bashOutputMaxChars":20000}',
      })(),
      8_000,
    );
  });

  test("CLAUDE_CONFIG_DIR moves the user's file", async () => {
    const root = join(dir, "config");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "settings.json"), '{"bashOutputMaxChars":9000}');
    assert.equal(await place()({ CLAUDE_CONFIG_DIR: root }), null);
  });

  test("a file that cannot be read sets nothing, and stops nothing", async () => {
    for (const text of ["{ broken", "", "null", "[]", '"text"', '{"env":3}'])
      assert.equal(
        await place({ "home/.claude/settings.json": text })(),
        8_000,
        text,
      );
  });
});

describe("how it reaches the CLI", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const argsWith = (max: number | null, fast = false) =>
    engineArgs(
      session,
      { ...DEFAULT_SETTINGS, fast },
      false,
      true,
      null,
      null,
      false,
      null,
      null,
      true,
      null,
      false,
      [],
      [],
      null,
      false,
      false,
      [],
      max,
    );

  test("one --settings argument, with what was in it before", () => {
    const args = argsWith(8_000, true);
    assert.equal(args.filter((arg) => arg === "--settings").length, 1);
    assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1] ?? ""), {
      fastMode: true,
      bashOutputMaxChars: 8_000,
    });
  });

  test("nothing when there is no cap to pass", () => {
    assert.equal(argsWith(null).includes("--settings"), false);
  });
});
