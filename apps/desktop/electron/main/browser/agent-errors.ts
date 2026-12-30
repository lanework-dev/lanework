// What went wrong on an agent's page (BE-81): errors its console shows, errors
// nobody caught and requests that failed, kept in memory for one tab.
//
// NOTE: All of it is the page's to write, so each text goes through the page's
// own script first (only that knows the passwords to cut), then through here.
// A text whose document is gone can no longer be checked: it is counted, and
// never shown.
import { createHash } from "node:crypto";
import { plainLine } from "../../../shared/pick";
import { redactSecrets } from "../../hook/redact";

/** The different errors kept; a repeat only counts. */
const KEPT = 20;
/** What of a text is read at all, and what of it an agent gets. */
const READ_MAX = 4_000;
const SHOWN_MAX = 300;
/** Errors come in bursts: the page is asked about them together. */
const TOGETHER_MS = 50;

const HIDDEN = "[hidden]";

/** Something that went wrong, as the page or Chromium said it. */
export type PageError =
  | { kind: "console" | "uncaught"; text: string; source: string; line: number }
  | {
      kind: "request";
      method: string;
      url: string;
      /** The status, or the network's error. */
      outcome: string;
      /** The request for the page itself, which outlives the page before it. */
      page: boolean;
    };

interface Kept {
  key: string;
  error: PageError;
  /** Whether the document that had it is still the tab's. */
  there: () => boolean;
  origin: string;
  times: number;
  /** Its line once the page checked it; null when that is no longer possible. */
  line: string | null | undefined;
}

/**
 * Have the page cut its passwords from `texts`.
 *
 * @returns undefined when it cannot be asked now.
 */
type Clean = (texts: string[]) => Promise<string[] | undefined>;

// ── What the debugger says ──

/** A value of the page, as the debugger's `Runtime` domain describes it. */
export interface RemoteValue {
  type?: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: {
    overflow?: boolean;
    properties?: { name: string; value?: string }[];
  };
}

/** Where the page's code stood; lines from 0. */
interface CallFrame {
  url?: string;
  lineNumber?: number;
}
interface Place extends CallFrame {
  stackTrace?: { callFrames?: CallFrame[] };
}

/** How many characters the page sent with `values`, none of them read. */
export function sizeOf(values: RemoteValue[]): number {
  let size = 0;
  for (const { value, description, unserializableValue } of values)
    for (const text of [value, description, unserializableValue])
      if (typeof text === "string") size += text.length;
  return size;
}

/** `value` as the console has it; no more of it is read than can be kept. */
function valueText(value: RemoteValue): string {
  return wholeText(value).slice(0, READ_MAX);
}

function wholeText(value: RemoteValue): string {
  if (value.type === "string") return String(value.value ?? "");
  if (value.unserializableValue) return value.unserializableValue;
  if (value.type !== "object" || value.subtype === "null")
    return value.description ?? String(value.value);
  const { preview } = value;
  if (value.subtype === "error" || !preview?.properties)
    return value.description ?? "object";
  const list = value.subtype === "array";
  const parts = preview.properties.map((one) =>
    list ? (one.value ?? "") : `${one.name}: ${one.value ?? ""}`,
  );
  if (preview.overflow) parts.push("…");
  return list ? `[${parts.join(", ")}]` : `{${parts.join(", ")}}`;
}

/** What `console.error(...args)` writes: `%s` and its like are filled in. */
export function consoleText(args: RemoteValue[]): string {
  const rest = args.slice(0, 20);
  const first = rest[0];
  let head: string[] = [];
  if (first?.type === "string" && rest.length > 1) {
    rest.shift();
    head = [
      valueText(first).replace(/%[sdifoOc%]/g, (mark) => {
        if (mark === "%%") return "%";
        const value = rest.shift();
        // Colours say nothing here.
        return mark === "%c" ? "" : value ? valueText(value) : mark;
      }),
    ];
  }
  return [...head, ...rest.map(valueText)].join(" ");
}

function placeOf(from: Place): { source: string; line: number } {
  const frame = from.stackTrace?.callFrames?.[0] ?? from;
  // A page names its scripts as it likes (`sourceURL`).
  const source = (frame.url ?? "").slice(0, READ_MAX);
  return { source, line: (frame.lineNumber ?? 0) + 1 };
}

/** An error the page wrote to its console, or null for anything else there. */
export function consoleError(
  event: { type?: string; args?: RemoteValue[] } & Place,
): PageError | null {
  if (event.type !== "error" && event.type !== "assert") return null;
  return {
    kind: "console",
    text: consoleText(event.args ?? []),
    ...placeOf({ stackTrace: event.stackTrace }),
  };
}

/** An error, or a promise's refusal, that nobody caught. */
export function uncaughtError(
  details: { text?: string; exception?: RemoteValue } & Place,
): PageError {
  return {
    kind: "uncaught",
    text: details.exception
      ? `${/promise/.test(details.text ?? "") ? "(in promise) " : ""}${valueText(details.exception)}`
      : (details.text ?? "").slice(0, READ_MAX),
    ...placeOf(details),
  };
}

// ── Addresses ──

/** Path parts after which a short code is a secret too. */
const BEFORE_CODE =
  /^(?:.*[-_])?(?:reset|password|tokens?|verify|verification|confirm|invites?|invitations?|magic|link|activate|otp|code|secret)$/i;
const UUID = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi;

/** Whether `run` reads as made by a machine: an id, a hash, a token. */
function isRandom(run: string): boolean {
  const all = run.replace(/[^A-Za-z\d]/g, "");
  if (/^\d+$/.test(all)) return all.length >= 12;
  if (run === all && all.length >= 32) return true;
  let turns = 0;
  const kind = (at: number) =>
    /\d/.test(all[at] ?? "") ? 0 : /[A-Z]/.test(all[at] ?? "") ? 1 : 2;
  for (let at = 1; at < all.length; at += 1)
    if (kind(at) !== kind(at - 1)) turns += 1;
  return turns * 4 >= all.length || (all.match(/\d+/g) ?? []).length > 1;
}

/**
 * A path without what may be a secret in it: a long part no person wrote, and
 * a code after a word such as `reset`. A file's name keeps its words.
 */
export function shownPath(path: string): string {
  const parts = (path.split(/[?#;]/)[0] ?? "").split("/");
  return parts
    .map((part, at) =>
      /\d/.test(part) && BEFORE_CODE.test(parts[at - 1] ?? "")
        ? HIDDEN
        : part
            .replace(UUID, HIDDEN)
            .replace(/[A-Za-z\d]{12,}/g, (run) =>
              isRandom(run) ? HIDDEN : run,
            )
            .replace(/[A-Za-z\d_~-]{20,}/g, (run) =>
              /\d/.test(run) && isRandom(run) ? HIDDEN : run,
            ),
    )
    .join("/");
}

/** An address without its query, fragment and sign-in; its path alone at `origin`. */
export function shownUrl(value: string, origin: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return shownPath(value);
  }
  if (!/^(?:https?|wss?):$/.test(url.protocol)) return `${url.protocol}…`;
  const path = shownPath(url.pathname);
  return url.origin === origin ? path : `${url.protocol}//${url.host}${path}`;
}

/** Every address in `text` as {@link shownUrl} has it, its `:line:column` kept. */
export function shownText(text: string, origin: string): string {
  return (
    redactSecrets(text)
      .replace(/\b(?:data|blob):[^\s"'`<>]+/gi, (all) => `${all.slice(0, 5)}…`)
      .replace(/\b(?:https?|wss?):\/\/[^\s"'`<>)]+/gi, (all) => {
        const [, url = all, place = ""] = /^(.*?)((?::\d+){0,2}[.,:;]?)$/.exec(
          all,
        ) as RegExpExecArray;
        // `localhost:3000` ends in a port, not in a line.
        return /^\w+:\/\/[^/]+$/.test(url)
          ? all
          : `${shownUrl(url, origin)}${place}`;
      })
      // One with no scheme, or cut in two by a bracket.
      .replace(/[?#][^\s"'`<>?#=]*=[^\s"'`<>]*/g, "")
      .replace(/(?:\/[^\s"'`<>()/]+)+/g, shownPath)
  );
}

// ── The page's errors ──

/** One tab's errors, from the moment an agent has it. */
export class PageErrors {
  private kept: Kept[] = [];
  private since = 0;
  /** Different errors that were not kept. */
  private dropped = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly clean: Clean) {}

  /** `there`: whether the document that had it is still the tab's. */
  add(error: PageError, origin: string, there: () => boolean): void {
    const cut: PageError =
      error.kind === "request"
        ? { ...error, url: error.url.slice(0, READ_MAX) }
        : { ...error, text: error.text.slice(0, READ_MAX) };
    this.since += 1;
    const key = createHash("sha256")
      .update(JSON.stringify([cut, origin]))
      .digest("hex");
    const same = this.kept.find((one) => one.key === key);
    if (same) {
      same.times += 1;
      if (typeof same.line === "string") return;
      // Its first page may have gone unchecked: this one can check it.
      same.line = undefined;
      same.there = there;
    } else {
      this.kept.push({
        key,
        error: cut,
        there,
        origin,
        times: 1,
        line: undefined,
      });
      // The first ones say why, the last ones what an act did.
      if (this.kept.length > KEPT) {
        this.kept.splice(KEPT / 2, 1);
        this.dropped += 1;
      }
    }
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.check();
    }, TOGETHER_MS);
  }

  /** Forget them: the page is opened again, or gone. */
  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.kept = [];
    this.since = 0;
    this.dropped = 0;
  }

  /** How many there were since this was last asked. */
  count(): number {
    const count = this.since;
    this.since = 0;
    return count;
  }

  /** Have the page check what it has not yet. */
  async check(): Promise<void> {
    const waiting = this.kept.filter(({ line }) => line === undefined);
    if (!waiting.length) return;
    const asked = waiting.map(itsOwn);
    const texts = await this.clean(
      waiting.flatMap(({ error }, at) =>
        !asked[at]
          ? ["", ""]
          : error.kind === "request"
            ? [error.url, ""]
            : [error.text, error.source],
      ),
    );
    if (texts?.length !== waiting.length * 2) return;
    waiting.forEach((one, at) => {
      if (one.line !== undefined) return;
      // Asked again: the page may have moved on, and another one answered.
      one.line =
        asked[at] && itsOwn(one)
          ? lineOf(one, texts[at * 2] ?? "", texts[at * 2 + 1] ?? "")
          : null;
    });
  }

  /**
   * The errors since this was last asked, a line each, and then forgotten.
   *
   * @param overlay What a dev server's own error overlay says, which the
   *   outline has already: such an error is not told twice.
   */
  async take(overlay = ""): Promise<{ lines: string[]; notes: string[] }> {
    const asked = new Set(this.kept);
    await this.check();
    // One that came meanwhile, or that could not be checked, waits for the
    // next call.
    const kept = this.kept.filter(
      (one) => asked.has(one) && (one.line !== undefined || !itsOwn(one)),
    );
    this.kept = this.kept.filter((one) => !kept.includes(one));
    this.since = this.kept.reduce((sum, { times }) => sum + times, 0);
    const dropped = this.dropped;
    this.dropped = 0;
    const seen = shownText(overlay, "").replace(/\s+/g, " ");
    const lines = new Map<string, number>();
    let told = 0;
    for (const one of kept) {
      const line = one.line ?? goneLine(one.error);
      // Its message alone: no name before it, and no place after it.
      const words = line
        .replace(
          /^\w+: (?:\[[\w:-]+\] |\(in promise\) |Internal Server Error |\w*Error: )*/,
          "",
        )
        .replace(/ (?:at \S.*:\d+.*|\(\S+:\d+\))$/, "")
        .slice(0, 60);
      if (
        one.error.kind !== "request" &&
        words.length > 11 &&
        seen.includes(words)
      )
        told += 1;
      // Two that differ only in what is not shown are one.
      else lines.set(line, (lines.get(line) ?? 0) + one.times);
    }
    return {
      lines: [...lines].map(([line, times]) =>
        times > 1 ? `${line} (${times} times)` : line,
      ),
      notes: [
        ...(dropped ? [`${dropped} more were not kept`] : []),
        ...(told ? [`${told} more in the overlay on the page`] : []),
      ],
    };
  }
}

/**
 * Whether the page in the tab can check `one`. The request for a page is asked
 * of that page, which came after it.
 */
const itsOwn = ({ error, there }: Kept) =>
  (error.kind === "request" && error.page) || there();

const methodOf = (method: string) =>
  /^[A-Za-z]{1,10}$/.test(method) ? method.toUpperCase() : "?";
const outcomeOf = (outcome: string) => plainLine(outcome, 60);

function lineOf({ error, origin }: Kept, text: string, source: string): string {
  const shown = plainLine(
    error.kind === "request"
      ? redactSecrets(shownUrl(text, origin))
      : shownText(text, origin),
    SHOWN_MAX,
  );
  if (error.kind === "request")
    return `request: ${methodOf(error.method)} ${shown || "/"} ${outcomeOf(error.outcome)}`;
  const file = source && plainLine(shownUrl(source, origin), 120);
  const place = file && `${file}:${error.line}`;
  // An error's own stack says it already.
  return `${error.kind}: ${shown || "(empty)"}${place && !shown.includes(place) ? ` (${place})` : ""}`;
}

function goneLine(error: PageError): string {
  const GONE = "(not shown: its page is gone, or was the user's)";
  return error.kind === "request"
    ? `request: ${methodOf(error.method)} ${GONE} ${outcomeOf(error.outcome)}`
    : `${error.kind}: ${GONE}`;
}
