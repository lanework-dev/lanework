// A project's .html file as a page of the Browser tab (FE-290): which file an
// address stands for, and what may be read through it. `guests.ts` decides who
// may ask.
//
// - `file:` stays refused. A page is served on a scheme of its own, whose host
//   is a grant: an id main made up when the user opened one file, for one tab.
//   It lives in memory and ends with the tab.
// - The page's scripts are untrusted and may use the internet, so what they can
//   read, they can send away. Three things keep a neighbour's content from them:
//   the opaque origin (`PAGE_POLICY`), a scheme without `corsEnabled` or
//   `supportFetchAPI` (`PAGE_SCHEME_PRIVILEGES`), and exact content types with
//   `nosniff`.
//
// Nothing here imports Electron, so a unit test reads it as it is.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { type BrowserFile, isPageFile } from "../../../shared/browser";

export const PAGE_SCHEME = "lanework-page";

/**
 * NOTE: Never add `corsEnabled` or `supportFetchAPI`. Electron does not ask a
 * custom scheme's answer for `Access-Control-Allow-Origin`, so with the first
 * alone XHR and `import()` read every file of the grant (Electron 44). The cost:
 * module scripts and fonts beside a page do not load, as both are CORS requests.
 */
export const PAGE_SCHEME_PRIVILEGES = {
  /** Relative addresses resolve, and each grant is an origin of its own. */
  standard: true,
  /** As Chrome has a file: `crypto.subtle` and the like are there. */
  secure: true,
  /** <video> and <audio> read in parts. */
  stream: true,
} as const;

/**
 * On every answer, a picture's too: an SVG opened alone runs its scripts.
 *
 * NOTE: Never `allow-same-origin`: without it each document has an opaque
 * origin, so no storage, no cookies, and no look into another document.
 */
const PAGE_POLICY =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads allow-top-navigation-by-user-activation";

/** What a page loads, by extension. Anything else is not served. */
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

const typeOf = (path: string) => TYPES[extname(path).toLowerCase()];

/** Why a file is not shown: not there, or not one a page may load. */
export type PageFileProblem = "missing" | "refused";

export class PageFileError extends Error {
  constructor(readonly problem: PageFileProblem) {
    super(`The file is ${problem}`);
  }
}

/** One file the user opened, and its folder, for one tab. */
export interface Grant {
  id: string;
  /** The tab's `webContents.id`: no other tab may use the grant. */
  owner: number;
  /** The real path of the page's folder: nothing above it is served. */
  dir: string;
  /** That folder in the repository, "/" between and at the end; "" at its top. */
  base: string;
  /** Where the user opened the file from. */
  file: BrowserFile;
  /** What the page on screen asked for, by its path in `dir`. */
  used: Set<string>;
  /** Why the last file asked for was not served. */
  problem: PageFileProblem;
}

const grants = new Map<string, Grant>();

export function dropGrant(id: string): void {
  grants.delete(id);
}

/** `path` inside `dir`, both real; null when it is not. */
function inside(dir: string, path: string): string[] | null {
  const rel = relative(dir, path);
  if (rel === "") return [];
  if (isAbsolute(rel)) return null;
  const parts = rel.split(sep);
  return parts[0] === ".." ? null : parts;
}

/** A name in a path from outside: one level down, whatever the system. */
function isName(part: string): boolean {
  return (
    part !== "" &&
    part !== "." &&
    part !== ".." &&
    !/[/\\\0]/.test(part) &&
    // `page.html::$DATA`: a file's other streams.
    !(process.platform === "win32" && part.includes(":"))
  );
}

/**
 * Let tab `owner` show `file`, which the user opened from the app.
 *
 * @param root The folder of the project `file.path` is relative to: main's own
 *   answer, never the window's.
 * @returns The grant and the page's address.
 * @throws {PageFileError} When it is not a page in that folder.
 */
export async function grantFile(
  root: string,
  file: BrowserFile,
  owner: number,
): Promise<{ grant: Grant; url: string }> {
  const parts = file.path.split("/");
  const name = parts.at(-1) ?? "";
  if (
    !isPageFile(name) ||
    name.startsWith(".") ||
    !parts.every(isName) ||
    parts.some((part) => part.toLowerCase() === ".git")
  )
    throw new PageFileError("refused");
  const [top, dir] = await Promise.all([
    realpath(root),
    realpath(join(root, ...parts.slice(0, -1))),
  ]).catch(() => {
    throw new PageFileError("missing");
  });
  if (!inside(top, dir)) throw new PageFileError("refused");
  const grant: Grant = {
    // A letter first: a host of digits alone is read as an IPv4 address.
    id: `p${randomBytes(16).toString("hex")}`,
    owner,
    dir,
    base: parts
      .slice(0, -1)
      .map((part) => `${part}/`)
      .join(""),
    file,
    used: new Set(),
    problem: "missing",
  };
  grants.set(grant.id, grant);
  return {
    grant,
    url: `${PAGE_SCHEME}://${grant.id}/${encodeURIComponent(name)}`,
  };
}

/** Whether `url` is of the scheme at all, granted or not. */
export function isPageScheme(url: string): boolean {
  return url.toLowerCase().startsWith(`${PAGE_SCHEME}:`);
}

/** The grant `url` names; null for another scheme, or one that is over. */
export function grantOf(url: string): Grant | null {
  if (!isPageScheme(url) || !URL.canParse(url)) return null;
  const { host, username, password } = new URL(url);
  return username || password ? null : (grants.get(host) ?? null);
}

/** `url`'s names below the page's folder; null when one is not a name. */
function partsOf(url: string): string[] | null {
  try {
    const parts = new URL(url).pathname
      .slice(1)
      .split("/")
      .map(decodeURIComponent);
    return parts.every(isName) ? parts : null;
  } catch {
    return null;
  }
}

/** The project's file a granted address shows, for the window; else null. */
export function fileAt(url: string): BrowserFile | null {
  const grant = grantOf(url);
  const parts = grant && partsOf(url);
  return grant && parts
    ? { ...grant.file, path: grant.base + parts.join("/") }
    : null;
}

// ── Who may ask ──

/** As much of Electron's `WebFrameMain` as is read here. */
export interface PageFrame {
  url: string;
  parent: PageFrame | null;
}

/**
 * Whether `frame` shows a document of the grant.
 *
 * NOTE: `about:srcdoc` is its parent's text, and only a parent can make one.
 * No other address without a site counts: a web page in a frame can take its
 * own frame to `data:` or `about:blank`, and stay a web page.
 */
export function isGrantFrame(
  frame: PageFrame | null | undefined,
  grant: Grant,
): boolean {
  let at = frame ?? null;
  while (at?.url === "about:srcdoc") at = at.parent;
  return at !== null && grantOf(at.url) === grant;
}

/** As much of a request as is read here (Electron's `webRequest` details). */
export interface PageRequest {
  url: string;
  resourceType: string;
  webContentsId?: number;
  frame?: PageFrame | null;
  initiatorOrigin?: string;
}

/**
 * Whether a request for the scheme is a page's own: of the tab the grant is
 * for, from a document of the grant. Asked before anything is looked up, so a
 * page that may not ask is told the same of every file.
 */
export function mayAsk(request: PageRequest): boolean {
  const grant = grantOf(request.url);
  if (!grant || grant.owner !== request.webContentsId) return false;
  const { resourceType, frame, initiatorOrigin } = request;
  if (resourceType === "mainFrame")
    // None: main started it. "null": a page of the scheme, or of a site in a
    // sandbox, which `guests.ts` stopped by its frame before this.
    return initiatorOrigin === undefined || initiatorOrigin === "null";
  // A frame to be: what holds it is what counts, and `guests.ts` saw who asked.
  if (resourceType === "subFrame") return isGrantFrame(frame?.parent, grant);
  return isGrantFrame(frame, grant);
}

// ── What it gets ──

/** A file opened for the page, and what was checked of it. */
interface Opened {
  handle: FileHandle;
  size: number;
  type: string;
}

/**
 * Open the file `parts` names below the grant's folder.
 *
 * NOTE: What is checked is what was opened: the real path is taken, opened
 * without following a link, and taken again; the file there must still be the
 * one the handle has. A link swapped in at any moment fails one of the three.
 *
 * @throws {PageFileError}
 */
async function openFile(grant: Grant, parts: string[]): Promise<Opened> {
  const asked = join(grant.dir, ...parts);
  const real = await realpath(asked).catch(() => {
    throw new PageFileError("missing");
  });
  const names = inside(grant.dir, real);
  const type = typeOf(real);
  if (
    !names?.length ||
    !type ||
    !typeOf(asked) ||
    [...parts, ...names].some((name) => name.startsWith("."))
  )
    throw new PageFileError("refused");
  // A link's target written to counts too, as the watch names it.
  grant.used.add(names.join("/"));
  const handle = await open(
    real,
    // Not blocked by a named pipe, which `isFile` then refuses.
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  ).catch(() => {
    throw new PageFileError("missing");
  });
  try {
    const [has, there, again] = await Promise.all([
      handle.stat({ bigint: true }),
      lstat(real, { bigint: true }),
      realpath(asked),
    ]);
    if (
      !has.isFile() ||
      again !== real ||
      has.ino !== there.ino ||
      has.dev !== there.dev
    )
      throw new PageFileError("refused");
    return { handle, size: Number(has.size), type };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error instanceof PageFileError ? error : new PageFileError("missing");
  }
}

/**
 * The bytes a `Range` header asks for.
 *
 * @returns null for the whole file: no header, or one that is not a single
 *   range; `"none"` for one past the end.
 */
export function rangeOf(
  header: string | null,
  size: number,
): { start: number; end: number } | "none" | null {
  const [, from = "", to = ""] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (!from && !to) return null;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start > end || start >= size ? "none" : { start, end };
}

/**
 * Answer a request {@link mayAsk} let through. Whatever is wrong is one and
 * the same failed load to the page; the tab learns more from `grant.problem`.
 */
export async function servePage(request: {
  url: string;
  method: string;
  headers: Headers;
}): Promise<Response> {
  const grant = grantOf(request.url);
  const parts = partsOf(request.url);
  if (!grant || request.method !== "GET") return Response.error();
  if (!parts) {
    grant.problem = "refused";
    return Response.error();
  }
  // Before it is there: a file that comes later brings the page up to date.
  grant.used.add(parts.join("/"));
  let file: Opened;
  try {
    file = await openFile(grant, parts);
  } catch (error) {
    grant.problem = error instanceof PageFileError ? error.problem : "missing";
    return Response.error();
  }
  const { handle, size, type } = file;
  const headers: Record<string, string> = {
    "Content-Type": type,
    "Content-Security-Policy": PAGE_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Accept-Ranges": "bytes",
  };
  const range = rangeOf(request.headers.get("range"), size);
  if (range === "none") {
    await handle.close();
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": `bytes */${size}` },
    });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  headers["Content-Length"] = String(end - start + 1);
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  if (size === 0) {
    await handle.close();
    return new Response(null, { headers });
  }
  // Closes the handle at its end, and when the page stops reading.
  const bytes = Readable.toWeb(handle.createReadStream({ start, end }));
  return new Response(bytes as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers,
  });
}
