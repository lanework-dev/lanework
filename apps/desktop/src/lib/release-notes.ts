// The body of a release's notes, as What's New shows it.

/**
 * `body` without its own first heading when that only says the version:
 * Keep a Changelog's "## [0.32.0] - 2026-12-25" (from v0.10.0 on). The
 * dialog's title already says it.
 *
 * NOTE: Only a heading of `version` itself, alone or with a date. Any other
 * first line ("## Added", "## 0.9.0 brings tabs") is content and stays.
 */
export function withoutVersionHeading(body: string, version: string): string {
  const [, line, rest] =
    /^\s*(#{1,6} [^\r\n]*)(?:\r?\n|$)([\s\S]*)$/.exec(body) ?? [];
  if (line === undefined || rest === undefined) return body;
  const words = line
    .replace(/^#+/, "")
    .replace(/\[([^\]]*)\](?:\([^)]*\))?/g, "$1")
    .replace(/\d{4}-\d{2}-\d{2}/, "")
    .replace(/[\s()–—-]+$/, "")
    .trim();
  return words.replace(/^v/i, "") === version ? rest.trimStart() : body;
}
