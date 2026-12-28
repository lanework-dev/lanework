// What an agent may ask of a page (BE-77), before main looks at the page.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentAddress,
  BROWSER_PARSERS,
  browserTool,
  isAgentKey,
  isAgentPage,
  portOf,
} from "../../../shared/browser-agent";
import { isLaneworkProcess } from "../terminal/ports";

describe("a page an agent may open", () => {
  it("is on this machine, by a name that means nothing else", () => {
    for (const url of [
      "localhost:3000",
      "http://localhost:3000/a?b=1",
      "http://app.localhost:3000/",
      "127.0.0.1:8080/x",
      "http://[::1]:3000/",
    ])
      assert.ok(agentAddress(url), url);
  });

  it("is not another site, another scheme or a lookalike", () => {
    for (const url of [
      "example.com",
      "https://localhost.example.com/",
      "http://localhost@example.com/",
      "http://0.0.0.0:3000/",
      "http://192.168.1.2:3000/",
      "file:///etc/passwd",
      "app://lanework/",
      "lanework-page://p0/index.html",
      "javascript:alert(1)",
      "",
      null,
    ])
      assert.equal(agentAddress(url), null, String(url));
    assert.equal(isAgentPage("about:blank"), false);
  });

  it("names its port, given or not", () => {
    assert.equal(portOf("http://localhost:3000/"), 3000);
    assert.equal(portOf("http://localhost/"), 80);
    assert.equal(portOf("https://localhost/"), 443);
  });
});

describe("what an act takes", () => {
  const act = BROWSER_PARSERS["browser.act"].parse;

  it("needs a ref to press, type and choose, and a text where one is used", () => {
    assert.deepEqual(act({ do: "press", ref: "e5" }), {
      do: "press",
      ref: "e5",
    });
    for (const input of [
      { do: "press" },
      { do: "press", ref: "#buy" },
      { do: "type", ref: "e1" },
      { do: "choose", text: "Large" },
      { do: "scroll" },
      { do: "run", text: "alert(1)" },
    ])
      assert.throws(() => act(input), JSON.stringify(input));
  });

  it("presses one key, never a text", () => {
    for (const key of ["Enter", "Meta+k", "Control+Shift+P", "a", "+"])
      assert.ok(isAgentKey(key), key);
    for (const key of ["hello", "Meta+", "F5", ""])
      assert.equal(isAgentKey(key), false, key);
  });
});

describe("Lanework's own processes", () => {
  it("are its apps, bare Electron and the agents' services", () => {
    for (const [name, args] of [
      ["Lanework", "/Applications/Lanework.app/Contents/MacOS/Lanework"],
      ["Electron", "/x/electron/dist/Electron.app/Contents/MacOS/Electron ."],
      ["node", "node /usr/local/bin/opencode serve"],
      ["codex", "codex app-server"],
    ] as const)
      assert.ok(isLaneworkProcess(name, args), args);
  });

  it("are not a project's dev server", () => {
    for (const args of [
      "node node_modules/.bin/vite",
      "python3 -m http.server",
    ])
      assert.equal(
        isLaneworkProcess(args.split(" ")[0] ?? "", args),
        false,
        args,
      );
  });
});

describe("a browser tool's name in a chat", () => {
  it("is only one of ours", () => {
    assert.equal(browserTool("mcp__lanework_control__browser_act"), "act");
    assert.equal(browserTool("mcp__lanework_control__file_history"), null);
    assert.equal(browserTool("mcp__other__browser_open"), null);
  });
});
