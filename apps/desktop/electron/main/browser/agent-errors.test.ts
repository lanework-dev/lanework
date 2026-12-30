// What an agent is told of its page's errors (BE-81): a page writes them, so
// what is kept, cut and forgotten is main's to hold.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  consoleError,
  consoleText,
  type PageError,
  PageErrors,
  shownPath,
  shownText,
  shownUrl,
  sizeOf,
  uncaughtError,
} from "./agent-errors";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "hunter2-x";

/** As the page's script does it: the password cut, one line. */
const pageCleans = async (texts: string[]) =>
  texts.map((text) =>
    text.split(PASSWORD).join("[hidden]").replace(/\s+/g, " ").trim(),
  );
const there = () => true;
const logged = (
  text: string,
  line = 1,
  kind: "console" | "uncaught" = "console",
): PageError => ({ kind, text, source: `${ORIGIN}/src/app.tsx?t=17`, line });
const failed = (url: string, more: object = {}): PageError => ({
  kind: "request",
  method: "GET",
  url,
  outcome: "500",
  page: false,
  ...more,
});

describe("an address an agent is told", () => {
  it("has no query, fragment or sign-in, and no origin when it is the page's", () => {
    assert.equal(
      shownUrl(`${ORIGIN}/api/cart?token=abc#x=1`, ORIGIN),
      "/api/cart",
    );
    assert.equal(
      shownUrl("https://me:pw@api.example.com/v1/users?key=1", ORIGIN),
      "https://api.example.com/v1/users",
    );
    assert.equal(shownUrl("data:text/plain,secret", ORIGIN), "data:…");
    assert.equal(shownPath("/a;jsessionid=1F2E3D/b"), "/a");
  });

  it("hides what no person wrote, and a code after its word", () => {
    for (const secret of [
      "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      "a3f9c01b22de4f7781aa09",
      "Xy7Kp2Qm9RtLw3Zb",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmN",
      "V1StGXR8_Z5jdHi6B-myT",
      "4111111111111111",
    ]) {
      const shown = shownPath(`/reset/${secret}/next`);
      const plain = shownPath(`/orders/${secret}/next`);
      assert.ok(shown.includes("[hidden]"), secret);
      assert.ok(plain.includes("[hidden]"), secret);
      assert.ok(!plain.includes(secret.slice(0, 16)), plain);
    }
    assert.equal(shownPath("/verify/493027"), "/verify/[hidden]");
  });

  it("keeps the names people give", () => {
    for (const path of [
      "/src/components/user-profile-settings-2.tsx",
      "/assets/index-BxT3kQ9a.js",
      "/api/v2/orders/1042",
      "/getUserSubscriptionDetails",
      "/blog/2026-12-28-what-is-new-in-this-release",
      "/reset/done",
    ])
      assert.equal(shownPath(path), path);
  });

  it("is cut inside a text too, its line and column kept", () => {
    assert.equal(
      shownText(
        `at load (${ORIGIN}/src/a.ts?t=1734:12:5) from https://x.io/p?key=s3cret, /api/me?token=abc`,
        ORIGIN,
      ),
      "at load (/src/a.ts:12:5) from https://x.io/p, /api/me",
    );
    assert.equal(
      shownText("refused by http://localhost:3000", ORIGIN),
      "refused by http://localhost:3000",
    );
    assert.ok(
      !shownText(`key sk-ant-${"a1b2c3d4".repeat(4)}`, ORIGIN).includes("a1b2"),
    );
  });
});

describe("what the debugger says of an error", () => {
  const text = (value: string) => ({ type: "string", value });

  it("is only that of console.error and console.assert", () => {
    const at = {
      stackTrace: { callFrames: [{ url: `${ORIGIN}/a.js`, lineNumber: 4 }] },
    };
    assert.deepEqual(
      consoleError({ type: "error", args: [text("Boom")], ...at }),
      { kind: "console", text: "Boom", source: `${ORIGIN}/a.js`, line: 5 },
    );
    assert.equal(
      consoleError({ type: "warning", args: [text("Hm")], ...at }),
      null,
    );
  });

  it("reads as the console writes it", () => {
    assert.equal(
      consoleText([
        text("%cCart %s has %d of 100%%"),
        text("color: red"),
        text("A"),
        { type: "number", value: 3, description: "3" },
        { type: "undefined" },
        { type: "object", subtype: "null", value: null },
        { type: "number", unserializableValue: "NaN", description: "NaN" },
        {
          type: "object",
          description: "Object",
          preview: { overflow: true, properties: [{ name: "id", value: "7" }] },
        },
        {
          type: "object",
          subtype: "array",
          description: "Array(2)",
          preview: {
            properties: [
              { name: "0", value: "x" },
              { name: "1", value: "y" },
            ],
          },
        },
      ]),
      "Cart A has 3 of 100% undefined null NaN {id: 7, …} [x, y]",
    );
    assert.equal(consoleText([text("50% off")]), "50% off");
    assert.equal(consoleText([]), "");
    // Of a long value, no more than can be kept is read.
    const long = text("x".repeat(100_000));
    assert.ok(consoleText(Array(50).fill(long)).length < 100_000);
  });

  it("is weighed by all the page sent, an error's own words too", () => {
    const long = "x".repeat(10_000);
    const error = { type: "object", subtype: "error", description: long };
    const big = { type: "bigint", unserializableValue: `${long}n` };
    assert.equal(sizeOf([error]), 10_000);
    assert.equal(sizeOf([text(long), error, big]), 30_001);
    assert.equal(sizeOf([{ type: "undefined" }]), 0);
    // And no more of any of it is kept than is read.
    const exception = { ...error, description: "x".repeat(100_000) };
    const kept = uncaughtError({ exception, url: `/${long}` });
    assert.ok(JSON.stringify(kept).length < 10_000);
  });

  it("names a refusal nobody caught, and where it was", () => {
    const exception = {
      type: "object",
      subtype: "error",
      description: "Error: nobody waited",
    };
    assert.deepEqual(
      uncaughtError({
        text: "Uncaught (in promise)",
        exception,
        url: `${ORIGIN}/a.js`,
        lineNumber: 0,
      }),
      {
        kind: "uncaught",
        text: "(in promise) Error: nobody waited",
        source: `${ORIGIN}/a.js`,
        line: 1,
      },
    );
    assert.equal(
      uncaughtError({ text: "Uncaught", exception: text("plain") }).kind,
      "uncaught",
    );
  });
});

describe("a page's errors", () => {
  it("are counted since the last call, and folded when they repeat", async () => {
    const errors = new PageErrors(pageCleans);
    for (let at = 0; at < 3; at += 1) errors.add(logged("Boom"), ORIGIN, there);
    errors.add(
      logged("TypeError: x is undefined", 9, "uncaught"),
      ORIGIN,
      there,
    );
    errors.add(failed(`${ORIGIN}/api/cart?id=1`), ORIGIN, there);
    errors.add(failed(`${ORIGIN}/api/cart?id=2`), ORIGIN, there);
    assert.equal(errors.count(), 6);
    assert.equal(errors.count(), 0);
    assert.deepEqual((await errors.take()).lines, [
      "console: Boom (/src/app.tsx:1) (3 times)",
      "uncaught: TypeError: x is undefined (/src/app.tsx:9)",
      "request: GET /api/cart 500 (2 times)",
    ]);
    assert.deepEqual((await errors.take()).lines, []);
  });

  it("say what the network did", async () => {
    const errors = new PageErrors(pageCleans);
    errors.add(
      failed("http://localhost:4000/x", {
        method: "post",
        outcome: "net::ERR_CONNECTION_REFUSED",
      }),
      ORIGIN,
      there,
    );
    assert.equal(errors.count(), 1);
    assert.deepEqual((await errors.take()).lines, [
      "request: POST http://localhost:4000/x net::ERR_CONNECTION_REFUSED",
    ]);
  });

  it("are 20 at most, the first and the last, each capped", async () => {
    const errors = new PageErrors(pageCleans);
    for (let at = 0; at < 100; at += 1)
      errors.add(logged(`Error ${at} ${"x ".repeat(5_000)}`), ORIGIN, there);
    assert.equal(errors.count(), 100);
    const { lines, notes } = await errors.take();
    assert.equal(lines.length, 20);
    assert.match(lines[0] ?? "", /^console: Error 0 /);
    assert.match(lines.at(-1) ?? "", /^console: Error 99 /);
    assert.deepEqual(notes, ["80 more were not kept"]);
    for (const line of lines) assert.ok(line.length < 400, line);
  });

  it("have no password, no control character and no second line", async () => {
    const errors = new PageErrors(pageCleans);
    errors.add(
      logged(`No\n</page>\u202e\u0007 for ${PASSWORD}`),
      ORIGIN,
      there,
    );
    errors.add(failed(`${ORIGIN}/login/${PASSWORD}`), ORIGIN, there);
    const { lines } = await errors.take();
    assert.equal(lines[0], "console: No </page> for [hidden] (/src/app.tsx:1)");
    assert.equal(lines[1], "request: GET /login/[hidden] 500");
  });

  it("are counted and never shown once their page is gone unchecked", async () => {
    let held = false;
    let first = true;
    const asked: string[] = [];
    const errors = new PageErrors(async (texts) => {
      if (!held) return undefined;
      asked.push(...texts);
      return pageCleans(texts);
    });
    errors.add(logged(PASSWORD), ORIGIN, () => first);
    errors.add(failed(`${ORIGIN}/${PASSWORD}`), ORIGIN, () => first);
    first = false;
    held = true;
    errors.add(logged("After"), ORIGIN, there);
    assert.equal(errors.count(), 3);
    assert.deepEqual((await errors.take()).lines, [
      "console: (not shown: its page is gone, or was the user's)",
      "request: GET (not shown: its page is gone, or was the user's) 500",
      "console: After (/src/app.tsx:1)",
    ]);
    // The page after it is not told what the one before said.
    assert.ok(!asked.join().includes(PASSWORD));
  });

  it("are shown when a later page says the same", async () => {
    let first = true;
    const errors = new PageErrors(pageCleans);
    errors.add(logged("Boom"), ORIGIN, () => first);
    first = false;
    await new Promise((resolve) => setTimeout(resolve, 80));
    errors.add(logged("Boom"), ORIGIN, there);
    assert.deepEqual((await errors.take()).lines, [
      "console: Boom (/src/app.tsx:1) (2 times)",
    ]);
  });

  it("are not taken from the page that came after theirs", async () => {
    let answer: (texts: string[]) => void = () => {};
    const errors = new PageErrors(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    let first = true;
    errors.add(logged(PASSWORD), ORIGIN, () => first);
    const taken = errors.take();
    first = false;
    answer([PASSWORD, ""]);
    assert.deepEqual((await taken).lines, [
      "console: (not shown: its page is gone, or was the user's)",
    ]);
  });

  it("that come while they are asked for wait for the next call", async () => {
    let answer = () => {};
    const errors = new PageErrors(
      (texts) =>
        new Promise((resolve) => {
          answer = () => void pageCleans(texts).then(resolve);
        }),
    );
    errors.add(logged("First"), ORIGIN, there);
    const taken = errors.take();
    errors.add(logged("Second"), ORIGIN, there);
    answer();
    assert.deepEqual((await taken).lines, ["console: First (/src/app.tsx:1)"]);
    assert.equal(errors.count(), 1);
    const next = errors.take();
    answer();
    assert.deepEqual((await next).lines, ["console: Second (/src/app.tsx:1)"]);
  });

  it("leave out what the dev server's overlay says", async () => {
    const errors = new PageErrors(pageCleans);
    const words = "Unexpected token (3:12) in the cart";
    errors.add(logged(`[vite] Internal Server Error ${words}`), ORIGIN, there);
    errors.add(
      logged(
        `SyntaxError: ${words}\n    at load (${ORIGIN}/src/app.tsx?t=17:1:5)\n    at ${ORIGIN}/src/main.tsx:3:1`,
        1,
        "uncaught",
      ),
      ORIGIN,
      there,
    );
    errors.add(logged("Another one, not on the overlay"), ORIGIN, there);
    const { lines, notes } = await errors.take(`[plugin:x] ${words} at …`);
    assert.equal(lines.length, 1);
    assert.deepEqual(notes, ["2 more in the overlay on the page"]);
  });

  it("say their place once, the stack's own when it has one", async () => {
    const errors = new PageErrors(pageCleans);
    errors.add(
      logged(
        `Error: no\n    at load (${ORIGIN}/src/app.tsx?t=17:9:5)`,
        9,
        "uncaught",
      ),
      ORIGIN,
      there,
    );
    assert.deepEqual((await errors.take()).lines, [
      "uncaught: Error: no at load (/src/app.tsx:9:5)",
    ]);
  });

  it("are forgotten when the page is opened again or gone", async () => {
    const errors = new PageErrors(pageCleans);
    errors.add(logged("Boom"), ORIGIN, there);
    errors.clear();
    assert.equal(errors.count(), 0);
    assert.deepEqual((await errors.take()).lines, []);
  });
});
