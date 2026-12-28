// Run with `bun test apps/desktop/electron/main/browser/page-files.test.ts`.
// What a project's page may be, who may ask for its files, and what they get.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { isPageFile, parseBrowserFile } from "../../../shared/browser";
import { isAgentPage } from "../../../shared/browser-agent";
import {
  dropGrant,
  fileAt,
  type Grant,
  grantFile,
  grantOf,
  isGrantFrame,
  mayAsk,
  PAGE_SCHEME,
  PAGE_SCHEME_PRIVILEGES,
  PageFileError,
  type PageFrame,
  rangeOf,
  servePage,
} from "./page-files";

const TAB = 7;
let root: string;
let project: string;
let grant: Grant;
let base: string;

const write = (path: string, text = "x") => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
const open = (path: string) =>
  grantFile(project, { folder: 0, path }, TAB).then(({ url }) => url);
const get = (path: string, headers: Record<string, string> = {}) =>
  servePage({ url: base + path, method: "GET", headers: new Headers(headers) });

before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lanework-page-")));
  project = join(root, "project");
  write("project/docs/index.html", "<p>page</p>");
  write("project/docs/a.js", "0123456789");
  write("project/docs/sub/two.html");
  write("project/docs/.env");
  write("project/docs/.dot/a.js");
  write("project/docs/notes.md");
  write("project/above.js");
  write("project/.agents/out/index.html");
  write("project/.git/x.html");
  write("outside/secret.js");
  write("outside/page.html");
  for (const [to, at] of [
    ["outside/secret.js", "docs/out.js"],
    ["project/above.js", "docs/up.js"],
    ["project/docs/.env", "docs/env.js"],
    ["project/docs/notes.md", "docs/md.js"],
    ["project/docs/a.js", "docs/in.js"],
    ["outside", "linked"],
  ] as const)
    symlinkSync(join(root, to), join(project, at));
  const opened = await grantFile(
    project,
    { folder: 0, path: "docs/index.html" },
    TAB,
  );
  grant = opened.grant;
  base = opened.url.replace("index.html", "");
});
after(() => rmSync(root, { recursive: true }));

describe("a file the user opens", () => {
  it("is an .html file in the project, a hidden folder's too", async () => {
    assert.match(
      await open(".agents/out/index.html"),
      new RegExp(`^${PAGE_SCHEME}://p[0-9a-f]{32}/index\\.html$`),
    );
    assert.ok(isPageFile("a/B.HTM"));
    assert.ok(!isPageFile("a.html.md"));
  });

  it("is refused anywhere else", async () => {
    for (const path of [
      "../outside/page.html",
      "linked/page.html",
      "docs/../docs/index.html",
      "/etc/index.html",
      "docs/notes.md",
      "docs/.hidden.html",
      ".git/x.html",
      "docs\\index.html",
    ])
      await assert.rejects(
        open(path),
        (error) => error instanceof PageFileError,
        path,
      );
  });

  it("is named by the window with a folder and a path", () => {
    assert.deepEqual(parseBrowserFile({ folder: 1, path: "a.html", x: 1 }), {
      folder: 1,
      path: "a.html",
    });
    for (const value of [
      null,
      { path: "a.html" },
      { folder: -1, path: "a.html" },
      { folder: "session", path: "a.html" },
      { folder: 0, path: "" },
    ])
      assert.throws(() => parseBrowserFile(value), JSON.stringify(value));
  });

  it("is no page an agent may use", () => {
    assert.equal(isAgentPage(`${base}index.html`), false);
  });
});

describe("the scheme", () => {
  it("has none of the privileges that let a script read it", () => {
    assert.deepEqual(Object.keys(PAGE_SCHEME_PRIVILEGES).sort(), [
      "secure",
      "standard",
      "stream",
    ]);
  });

  it("names a file only through a live grant", async () => {
    assert.equal(fileAt(`${base}sub/two.html`)?.path, "docs/sub/two.html");
    assert.equal(grantOf(`${PAGE_SCHEME}://p${"0".repeat(32)}/a.js`), null);
    assert.equal(grantOf("https://example.com/"), null);
    const url = await open("docs/index.html");
    dropGrant(new URL(url).host);
    assert.equal(fileAt(url), null);
  });
});

describe("who may ask", () => {
  const frame = (url: string, parent: PageFrame | null): PageFrame => ({
    url,
    parent,
  });
  const page = () => frame(`${base}index.html`, null);
  const web = frame("https://example.com/", null);
  const ask = (over: object) =>
    mayAsk({
      url: `${base}a.js`,
      resourceType: "script",
      webContentsId: TAB,
      frame: page(),
      initiatorOrigin: "null",
      ...over,
    });

  it("is a document of the grant, in the grant's tab", () => {
    assert.ok(ask({}));
    assert.ok(ask({ frame: frame("about:srcdoc", page()) }));
    assert.equal(ask({ webContentsId: TAB + 1 }), false);
    assert.equal(ask({ webContentsId: undefined }), false);
  });

  it("is not a web page, nor a frame one could have taken over", () => {
    for (const from of [
      web,
      frame("https://example.com/", page()),
      frame("about:srcdoc", web),
      frame("data:text/html,x", page()),
      frame("about:blank", page()),
      null,
    ])
      assert.equal(ask({ frame: from }), false, String(from?.url));
  });

  it("is not a page of another grant", async () => {
    const other = frame(await open("docs/index.html"), null);
    assert.equal(ask({ frame: other }), false);
    assert.equal(isGrantFrame(other, grant), false);
  });

  it("is main or a page of the scheme for the tab's own page", () => {
    const main = { resourceType: "mainFrame", frame: web };
    assert.ok(ask({ ...main, initiatorOrigin: undefined }));
    assert.ok(ask(main));
    assert.equal(ask({ ...main, initiatorOrigin: "https://e.com" }), false);
    const sub = { resourceType: "subFrame" };
    assert.ok(ask({ ...sub, frame: frame("", page()) }));
    assert.equal(ask({ ...sub, frame: frame("", web) }), false);
  });
});

describe("what it gets", () => {
  it("is a file of a known type, in a document that can read no other", async () => {
    const answer = await get("a.js");
    assert.equal(await answer.text(), "0123456789");
    const { headers } = answer;
    assert.match(headers.get("content-type") ?? "", /^text\/javascript/);
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("cache-control"), "no-store");
    const policy = headers.get("content-security-policy") ?? "";
    assert.match(policy, /^sandbox /);
    assert.doesNotMatch(policy, /allow-same-origin/);
    assert.equal(headers.get("access-control-allow-origin"), null);
    assert.equal((await get("in.js")).status, 200);
  });

  it("is one failed load for everything else", async () => {
    for (const path of [
      "gone.js",
      ".env",
      "%2eenv",
      ".dot/a.js",
      "notes.md",
      "sub",
      "sub/",
      "",
      "..%2fabove.js",
      "sub%2f..%2f..%2fabove.js",
      "a.js%00",
      "%",
      "out.js",
      "up.js",
      "env.js",
      "md.js",
    ])
      assert.equal((await get(path)).type, "error", path);
  });

  it("is remembered, a missing one too, for the watch", async () => {
    grant.used.clear();
    await get("in.js");
    await get("later.css");
    assert.deepEqual([...grant.used].sort(), ["a.js", "in.js", "later.css"]);
  });

  it("is a part of the file when a video asks for one", async () => {
    const part = await get("a.js", { range: "bytes=2-4" });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
    assert.equal(await part.text(), "234");
    assert.equal((await get("a.js", { range: "bytes=10-" })).status, 416);
  });
});

it("a range is one from, to, or the last of a file", () => {
  assert.equal(rangeOf(null, 10), null);
  assert.equal(rangeOf("bytes=0-1,3-4", 10), null);
  assert.deepEqual(rangeOf("bytes=3-", 10), { start: 3, end: 9 });
  assert.deepEqual(rangeOf("bytes=-4", 10), { start: 6, end: 9 });
  assert.deepEqual(rangeOf("bytes=0-99", 10), { start: 0, end: 9 });
  assert.equal(rangeOf("bytes=5-2", 10), "none");
});
