// Run with `bun test ./electron/main/permission-preview/edit.test.ts`.
//
// What a file tool's permission card shows (FE-293), against real files in a
// temporary folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { EditPreview } from "../../../shared/permission-preview";
import { editPreview } from "./edit";

let home = "";
let folder = "";
const at = (path: string) => join(folder, path);

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "lanework-edit-")));
  folder = join(home, "app");
  await mkdir(join(home, "notes"), { recursive: true });
  await mkdir(folder);
});
after(() => rm(home, { recursive: true, force: true }));

async function preview(tool: string, input: unknown): Promise<EditPreview> {
  const shown = await editPreview(tool, input, folder, home);
  assert.ok(shown);
  return shown;
}
/** The patch without its two file lines. */
const body = ({ patch }: EditPreview) => patch.split("\n").slice(2, -1);
const said = ({ notes }: EditPreview) => notes.map((note) => note.text);
const counts = ({ added, removed }: EditPreview) => [added, removed];
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

describe("a file tool's permission card (FE-293)", () => {
  test("a new file is all added", async () => {
    const shown = await preview("Write", {
      file_path: at("src/new.ts"),
      content: "one\ntwo\n",
    });
    assert.equal(shown.verb, "create");
    assert.equal(shown.path, "src/new.ts");
    assert.deepEqual(body(shown), ["@@ -0,0 +1,2 @@", "+one", "+two"]);
    assert.deepEqual(shown.notes, []);
  });

  test("a Write over a file shows only what differs", async () => {
    await writeFile(at("over.ts"), numbered(20));
    const shown = await preview("Write", {
      file_path: at("over.ts"),
      content: numbered(20).replace("line 10\n", "ten\n"),
    });
    assert.equal(shown.verb, "overwrite");
    assert.deepEqual(counts(shown), [1, 1]);
    assert.deepEqual(body(shown), [
      "@@ -7,7 +7,7 @@",
      " line 7",
      " line 8",
      " line 9",
      "-line 10",
      "+ten",
      " line 11",
      " line 12",
      " line 13",
    ]);
  });

  test("a Write of what is there says so", async () => {
    await writeFile(at("same.ts"), "one\n");
    const shown = await preview("Write", {
      file_path: at("same.ts"),
      content: "one\n",
    });
    assert.equal(shown.patch, "");
    assert.deepEqual(said(shown), [
      "The file already holds exactly this: nothing changes.",
    ]);
  });

  test("an Edit has the file's own line numbers", async () => {
    await writeFile(at("long.ts"), numbered(900));
    const shown = await preview("Edit", {
      file_path: at("long.ts"),
      old_string: "line 731\n",
      new_string: "changed\n",
    });
    assert.equal(shown.numbered, true);
    assert.equal(body(shown)[0], "@@ -728,7 +728,7 @@");
  });

  test("replace_all takes every place, also past what two texts are compared for", async () => {
    await writeFile(at("all.ts"), "a\nb\na\n");
    const few = await preview("Edit", {
      file_path: at("all.ts"),
      old_string: "a",
      new_string: "z",
      replace_all: true,
    });
    assert.deepEqual(counts(few), [2, 2]);

    await writeFile(at("many.ts"), "a\nb\n".repeat(800));
    const many = await preview("Edit", {
      file_path: at("many.ts"),
      old_string: "a",
      new_string: "z",
      replace_all: true,
    });
    assert.deepEqual(counts(many), [800, 800]);
    assert.deepEqual(many.notes, []);
  });

  test("MultiEdit applies its edits in order", async () => {
    await writeFile(at("multi.ts"), "one\ntwo\n");
    const shown = await preview("MultiEdit", {
      file_path: at("multi.ts"),
      edits: [
        { old_string: "one", new_string: "first" },
        { old_string: "first\ntwo", new_string: "first\nsecond" },
      ],
    });
    assert.deepEqual(body(shown), [
      "@@ -1,2 +1,2 @@",
      "-one",
      "-two",
      "+first",
      "+second",
    ]);
  });

  test("an old text that is missing, or there twice, is said, unnumbered", async () => {
    await writeFile(at("twice.ts"), "a\nb\na\n");
    const edit = (old_string: string) =>
      preview("Edit", {
        file_path: at("twice.ts"),
        old_string,
        new_string: "z",
      });
    const missing = await edit("nothing");
    assert.equal(missing.numbered, false);
    assert.deepEqual(missing.notes, [
      {
        text: "The text to replace is not in the file as written here, so this may fail.",
        warn: true,
      },
    ]);
    const twice = await edit("a");
    assert.equal(twice.numbered, false);
    assert.match(said(twice)[0] ?? "", /in the file 2 times, not once/);
    const gone = await preview("Edit", {
      file_path: at("no-such.ts"),
      old_string: "a",
      new_string: "b",
    });
    assert.match(said(gone)[0] ?? "", /^The file is not there/);
  });

  test("a long change is cut, its counts whole", async () => {
    const shown = await preview("Write", {
      file_path: at("huge.ts"),
      content: numbered(4_200),
    });
    assert.deepEqual(counts(shown), [4_200, 0]);
    assert.equal(shown.left, 1_200);
  });

  test("line endings and a last newline are said, not drawn", async () => {
    await writeFile(at("crlf.ts"), "one\r\ntwo\r\n");
    const over = await preview("Write", {
      file_path: at("crlf.ts"),
      content: "one\n2",
    });
    assert.deepEqual(counts(over), [1, 1]);
    assert.deepEqual(said(over), [
      "Removes the newline at the end of the file.",
      "Line endings change from CRLF to LF.",
    ]);
    // An Edit keeps the file's own.
    const edit = await preview("Edit", {
      file_path: at("crlf.ts"),
      old_string: "one\ntwo",
      new_string: "one\n2",
    });
    assert.deepEqual(counts(edit), [1, 1]);
    assert.deepEqual(edit.notes, []);
  });

  test("what is no text, too large or no file is not read as one", async () => {
    await writeFile(at("logo.png"), Buffer.from([137, 80, 0, 1]));
    await writeFile(at("big.txt"), "x\n".repeat(1_100_000));
    execFileSync("mkfifo", [at("pipe")]);
    const why = async (path: string) =>
      said(await preview("Write", { file_path: at(path), content: "x\n" }))[0];
    assert.match((await why("logo.png")) ?? "", /is not text/);
    assert.match((await why("big.txt")) ?? "", /is over 2 MB/);
    assert.match((await why("pipe")) ?? "", /is not a regular file/);
  });

  test("a file elsewhere, and where a link leads, are said", async () => {
    await writeFile(join(home, "notes/todo.md"), "one\n");
    await symlink(join(home, "notes/todo.md"), at("todo.md"));
    await symlink(join(home, "notes/later.md"), at("later.md"));
    const outside = await preview("Write", {
      file_path: "~/notes/todo.md",
      content: "two\n",
    });
    assert.equal(outside.path, "~/notes/todo.md");
    assert.deepEqual(said(outside), ["Outside the folder this chat works in."]);
    const link = await preview("Write", {
      file_path: at("todo.md"),
      content: "two\n",
    });
    assert.equal(link.verb, "overwrite");
    assert.deepEqual(said(link), [
      "Leads through a link to ~/notes/todo.md",
      "Outside the folder this chat works in.",
    ]);
    // Also a link to nothing yet: that is where the file would be made.
    const dangling = await preview("Write", {
      file_path: at("later.md"),
      content: "two\n",
    });
    assert.equal(dangling.verb, "create");
    assert.equal(said(dangling)[0], "Leads through a link to ~/notes/later.md");
  });

  test("hidden characters are written out, an emoji's own are not", async () => {
    const shown = await preview("Write", {
      file_path: at("hidden.ts"),
      content: "user\u202E\u200B\n👩‍💻\n",
    });
    assert.deepEqual(body(shown).slice(1), ["+user<U+202E><U+200B>", "+👩‍💻"]);
    assert.deepEqual(said(shown), [
      "Hidden characters are written out, such as <U+202E>.",
    ]);
  });

  test("a notebook shows its cell's lines", async () => {
    await writeFile(
      at("book.ipynb"),
      JSON.stringify({
        cells: [
          { id: "aa", cell_type: "markdown", source: ["# Hi"] },
          {
            id: "bb",
            cell_type: "code",
            source: ["import os\n", "print(1)"],
            outputs: [{}],
          },
        ],
      }),
    );
    const shown = await preview("NotebookEdit", {
      notebook_path: at("book.ipynb"),
      cell_id: "bb",
      new_source: "import os\nprint(2)",
    });
    assert.deepEqual(body(shown), [
      "@@ -1,2 +1,2 @@",
      " import os",
      "-print(1)",
      "+print(2)",
    ]);
    assert.deepEqual(said(shown), [
      "In cell 2 of 2. Lines are counted in the cell.",
      "Its saved output is cleared.",
    ]);
  });

  test("an input that is no edit, or another tool's, has no preview", async () => {
    const none = (tool: string, input: unknown) =>
      editPreview(tool, input, folder, home);
    assert.equal(await none("Edit", { file_path: at("all.ts") }), null);
    assert.equal(await none("Write", { content: "x" }), null);
    assert.equal(await none("Read", { file_path: at("all.ts") }), null);
  });
});
