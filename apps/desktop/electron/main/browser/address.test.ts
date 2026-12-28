// Run with `bun test apps/desktop/electron/main/browser/address.test.ts`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isPageUrl, parseAddress } from "../../../shared/browser";

test("a bare host becomes https, and this machine http", () => {
  for (const [typed, url] of [
    ["example.com", "https://example.com/"],
    [" Example.com/a?b=1#c ", "https://example.com/a?b=1#c"],
    ["example.com:8443", "https://example.com:8443/"],
    ["10.0.0.4:3000", "https://10.0.0.4:3000/"],
    ["localhost", "http://localhost/"],
    ["localhost:3000/a", "http://localhost:3000/a"],
    ["app.localhost:5173", "http://app.localhost:5173/"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080/"],
    ["[::1]:8080", "http://[::1]:8080/"],
    ["http://example.com", "http://example.com/"],
    ["https://localhost:3000", "https://localhost:3000/"],
    // A name that only looks like another's shows as what it is.
    ["аpple.com", "https://xn--pple-43d.com/"],
  ])
    assert.equal(parseAddress(typed as string), url, typed);
});

test("what is no address is refused", () => {
  for (const typed of [
    "",
    "hello",
    "how to center a div",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "app://lanework/",
    "lanework-page://p0/index.html",
    "chrome://gpu",
    "about:blank",
    "mailto:a@example.com",
    "https://user:pass@example.com",
    "user@example.com",
    "localhost:notaport",
    "1.2.3",
    `example.com/${"a".repeat(5000)}`,
  ])
    assert.equal(parseAddress(typed), null, typed);
});

test("a page is http(s) without credentials", () => {
  assert.ok(isPageUrl("https://example.com/"));
  assert.ok(isPageUrl("http://localhost:3000"));
  for (const value of [
    "file:///etc/passwd",
    "app://lanework/",
    "lanework-page://p0/index.html",
    "about:blank",
    "https://u@example.com/",
    "",
    null,
    {},
  ])
    assert.ok(!isPageUrl(value));
});
