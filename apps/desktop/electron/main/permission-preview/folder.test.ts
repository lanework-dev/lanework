// Run with `bun test ./electron/main/permission-preview/folder.test.ts`.
//
// Which folder a command's leading `cd` lets a card read (FE-298).
import assert from "node:assert/strict";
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
import { after, before, test } from "node:test";
import { readableFolder } from "./folder";

let home = "";
const at = (path: string) => join(home, path);
const read = (path: string) =>
  readableFolder(path, at("app"), [at("app"), at("linked"), at("gone")], home);

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "lanework-folder-")));
  for (const path of ["app/web", "linked/sub", "other", "app-two"])
    await mkdir(at(path), { recursive: true });
  await writeFile(at("app/file"), "");
  await symlink(at("other"), at("app/out"));
  await symlink(at("linked"), at("other/in"));
});
after(() => rm(home, { recursive: true, force: true }));

test("a folder inside a linked one is read, by its real path", async () => {
  assert.equal(await read(at("app")), at("app"));
  assert.equal(await read("web"), at("app/web"));
  assert.equal(await read("~/linked/sub"), at("linked/sub"));
  assert.equal(await read(at("other/in")), at("linked"));
});

test("any other is not", async () => {
  for (const path of [
    at("other"),
    at("app-two"),
    "..",
    "../other",
    "~",
    "/",
    "out",
    "file",
    "missing",
    at("gone"),
    "web\0",
  ])
    assert.equal(await read(path), null, path);
});
