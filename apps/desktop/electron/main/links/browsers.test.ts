// Run with `bun test apps/desktop/electron/main/links/browsers.test.ts`.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { IN_APP, SYSTEM_BROWSER } from "../../../shared/links";
import { isLinkTarget, isUserApp, linkOpener } from "./browsers";

const ARC = "/Applications/Arc.app";

/** An opener whose browsers, choice and launches are plain values. */
function setup(options: {
  saved?: string;
  found?: Record<string, string>;
  findFails?: boolean;
  launchFails?: boolean;
  noProject?: boolean;
}) {
  const state = {
    saved: options.saved ?? SYSTEM_BROWSER,
    found: new Map(Object.entries(options.found ?? {})),
    finds: 0,
    launched: [] as string[][],
    byDefault: [] as string[],
    inApp: [] as string[],
    fellBack: [] as string[],
  };
  const open = linkOpener({
    saved: () => state.saved,
    save: (target) => {
      state.saved = target;
    },
    find: async () => {
      state.finds += 1;
      if (options.findFails) throw new Error("osascript failed");
      return new Map([...state.found].map(([id, path]) => [id, { path }]));
    },
    exists: (path) => [...state.found.values()].includes(path),
    launch: async (...args) => {
      if (options.launchFails) throw new Error("open failed");
      state.launched.push(args);
    },
    openDefault: async (url) => {
      state.byDefault.push(url);
    },
    openInApp: (url) => {
      if (!options.noProject) state.inApp.push(url);
      return !options.noProject;
    },
    fellBack: (name) => state.fellBack.push(name),
  });
  return { state, open };
}

describe("linkOpener", () => {
  test("uses the system default until a browser is chosen", async () => {
    const { state, open } = setup({ found: { arc: ARC } });
    await open("https://example.com/");
    assert.deepEqual(state.byDefault, ["https://example.com/"]);
    assert.deepEqual(state.launched, []);
    assert.equal(state.finds, 0);
  });

  test("opens in the chosen browser, and looks for it once", async () => {
    const { state, open } = setup({ saved: "arc", found: { arc: ARC } });
    await open("https://example.com/a b");
    await open("http://localhost:3000");
    assert.deepEqual(state.launched, [
      ["company.thebrowser.Browser", "https://example.com/a%20b"],
      ["company.thebrowser.Browser", "http://localhost:3000/"],
    ]);
    assert.deepEqual(state.byDefault, []);
    assert.equal(state.finds, 1);
  });

  test("GitHub's sign-in keeps the system default", async () => {
    const { state, open } = setup({ saved: "arc", found: { arc: ARC } });
    await open("https://github.com/login/device");
    await open("https://github.com/login-acme/repo");
    assert.deepEqual(state.byDefault, ["https://github.com/login/device"]);
    assert.equal(state.launched.length, 1);
  });

  test("opens in Lanework when that is the choice", async () => {
    const { state, open } = setup({ saved: IN_APP });
    await open("https://example.com/a");
    await open("https://github.com/login/device");
    await open("https://example.com/b", { outside: true });
    assert.deepEqual(state.inApp, ["https://example.com/a"]);
    assert.deepEqual(state.byDefault, [
      "https://github.com/login/device",
      "https://example.com/b",
    ]);
  });

  test("with no project on screen, Lanework's links go to the default", async () => {
    const { state, open } = setup({ saved: IN_APP, noProject: true });
    await open("https://example.com/");
    assert.deepEqual(state.byDefault, ["https://example.com/"]);
    assert.equal(state.saved, IN_APP);
  });

  test("a browser that is gone falls back and says so once", async () => {
    const { state, open } = setup({ saved: "arc", found: { arc: ARC } });
    await open("https://example.com/1");
    state.found.clear();
    await Promise.all([
      open("https://example.com/2"),
      open("https://example.com/3"),
    ]);
    await open("https://example.com/4");
    assert.equal(state.launched.length, 1);
    assert.equal(state.byDefault.length, 3);
    assert.deepEqual(state.fellBack, ["Arc"]);
    assert.equal(state.saved, SYSTEM_BROWSER);
  });

  test("one that will not start keeps the choice", async () => {
    const { state, open } = setup({
      saved: "arc",
      found: { arc: ARC },
      launchFails: true,
    });
    await open("https://example.com/");
    assert.deepEqual(state.byDefault, ["https://example.com/"]);
    assert.equal(state.saved, "arc");
    assert.deepEqual(state.fellBack, []);
  });

  test("a failed look is not a browser gone", async () => {
    const { state, open } = setup({ saved: "arc", findFails: true });
    await open("https://example.com/");
    assert.equal(state.launched.length, 1);
    assert.equal(state.saved, "arc");
  });

  test("refuses anything but http(s) without credentials", async () => {
    const { state, open } = setup({ saved: "arc", found: { arc: ARC } });
    for (const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com/",
      "-a Calculator",
      "",
    ])
      await assert.rejects(open(url), /http\(s\)/);
    assert.deepEqual(state.launched, []);
    assert.deepEqual(state.byDefault, []);
  });
});

test("isLinkTarget takes known ids only", () => {
  assert.ok(isLinkTarget("system"));
  assert.ok(isLinkTarget("chrome"));
  assert.ok(isLinkTarget("lanework"));
  for (const value of ["com.google.Chrome", "/Applications/Arc.app", "", null])
    assert.ok(!isLinkTarget(value));
});

test("isUserApp leaves out browsers other tools downloaded", () => {
  assert.ok(isUserApp("/Applications/Arc.app", "/Users/me"));
  assert.ok(isUserApp("/Users/me/Applications/Arc.app", "/Users/me"));
  assert.ok(
    isUserApp(
      "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app",
    ),
  );
  assert.ok(
    !isUserApp("/Users/me/.cache/ms-playwright/Chromium.app", "/Users/me"),
  );
});
