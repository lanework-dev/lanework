// The Browser tab's profile (FE-286): one session on disk for the pages of
// every project, apart from Lanework's own. What a page may ask of the machine
// is decided here, for the whole profile, whatever page asks.
import { app, type Session, session, type WebContents } from "electron";
import { BROWSER_PARTITION } from "../../../shared/browser";
import { mayAsk, PAGE_SCHEME, servePage } from "./page-files";

/** How long after a press or a key a page may write to the clipboard. */
const PRESS_MS = 5_000;

/** When each page last had a press or a key from the user. */
const pressed = new WeakMap<WebContents, number>();

export function notePress(contents: WebContents): void {
  pressed.set(contents, Date.now());
}

/** Whether the user pressed something in this page within `ms`. */
export function pressedWithin(contents: WebContents, ms: number): boolean {
  return Date.now() - (pressed.get(contents) ?? 0) < ms;
}

/** A press opens one thing: the next asks for another. */
export function spendPress(contents: WebContents): void {
  pressed.delete(contents);
}

/**
 * Everything is refused but one: writing plain text and pictures to the
 * clipboard, right after the user pressed something in the page. That is a
 * Copy button; it reads nothing, and a page cannot do it on its own.
 *
 * Camera, microphone, screen, location, notifications, reading the clipboard,
 * full screen (a page could draw Lanework itself), pointer and keyboard lock,
 * USB, HID, serial, MIDI, sensors, local fonts and opening another app all
 * fall under "refused", and so does anything Chromium adds later.
 */
function allowed(contents: WebContents | null, permission: string): boolean {
  return (
    permission === "clipboard-sanitized-write" &&
    contents !== null &&
    pressedWithin(contents, PRESS_MS)
  );
}

let profile: Session | null = null;
let refusedDownload: (contents: WebContents) => void = () => {};

/** Hear of each download refused, with the page it came from. */
export function onDownloadRefused(
  listener: (contents: WebContents) => void,
): void {
  refusedDownload = listener;
}

let mayLoad: (contents: number, url: string) => Promise<boolean> = async () =>
  true;

/**
 * Say whether a tab may load `url`, before it is sent (BE-77): the page
 * itself, at its first address and at every one a server sends it on to.
 */
export function onPageRequest(
  ask: (contents: number, url: string) => Promise<boolean>,
): void {
  mayLoad = ask;
}

/** A request of a page that failed (BE-81): nothing of its headers or body. */
export type FailedRequest = Pick<
  Electron.OnCompletedListenerDetails,
  "method" | "url" | "resourceType" | "frame"
> & {
  /** The status, or the network's error. */
  outcome: string;
};

let requestFailed: (contents: number, request: FailedRequest) => void =
  () => {};

/** Hear of each request of a page that failed, whoever has the page. */
export function onRequestFailed(listener: typeof requestFailed): void {
  requestFailed = listener;
}

/** The profile's session, guarded before its first page. */
export function browserProfile(): Session {
  if (profile) return profile;
  const ses = session.fromPartition(BROWSER_PARTITION);
  ses.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowed(contents, permission)),
  );
  ses.setPermissionCheckHandler((contents, permission) =>
    allowed(contents, permission),
  );
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  // Not in this version: nothing asks where to save, and nothing is saved.
  ses.on("will-download", (event, _item, contents) => {
    event.preventDefault();
    if (contents) refusedDownload(contents);
  });
  // NOTE: What a page loads for itself (scripts, frames, `fetch`) is not asked.
  ses.webRequest.onBeforeRequest(
    { urls: ["<all_urls>"], types: ["mainFrame"] },
    ({ webContentsId, url }, callback) => {
      if (webContentsId === undefined) return callback({});
      mayLoad(webContentsId, url).then(
        (ok) => callback({ cancel: !ok }),
        () => callback({ cancel: true }),
      );
    },
  );
  const failed = (
    details: Omit<FailedRequest, "outcome"> & { webContentsId?: number },
    outcome: string,
  ) => {
    const { webContentsId: id, method, url, resourceType, frame } = details;
    if (id !== undefined)
      requestFailed(id, { method, url, resourceType, frame, outcome });
  };
  ses.webRequest.onCompleted((details) => {
    if (details.statusCode >= 400) failed(details, String(details.statusCode));
  });
  // One that was called off did not fail.
  ses.webRequest.onErrorOccurred((details) => {
    if (details.error !== "net::ERR_ABORTED") failed(details, details.error);
  });
  // A project's own pages (FE-290), in this session and in no other: elsewhere
  // the scheme has no handler. Each request is asked who makes it, whatever
  // its kind; `onBeforeRequest` has one listener, and that one is taken.
  ses.webRequest.onBeforeSendHeaders(
    { urls: [`${PAGE_SCHEME}://*/*`] },
    (details, callback) => callback({ cancel: !mayAsk(details) }),
  );
  ses.protocol.handle(PAGE_SCHEME, servePage);
  // `file:` has a handler of Electron's own in every session.
  ses.protocol.handle("file", () => new Response(null, { status: 403 }));
  // A page is told it is in Chrome, not which app this is and its version.
  ses.setUserAgent(
    ses
      .getUserAgent()
      .split(" ")
      .filter(
        (part) =>
          !part.startsWith("Electron/") &&
          !part.toLowerCase().startsWith(`${app.getName().toLowerCase()}/`) &&
          !/^(@?lanework)/i.test(part),
      )
      .join(" "),
  );
  profile = ses;
  return ses;
}

/** Forget everything the pages stored, and every login they hold. */
export async function clearProfile(): Promise<void> {
  const ses = browserProfile();
  await ses.closeAllConnections();
  await Promise.all([
    ses.clearStorageData(),
    ses.clearCache(),
    ses.clearAuthCache(),
    ses.clearHostResolverCache(),
  ]);
}

/** Write the cookies out now: at quit, Chromium's own timer may be too late. */
export function flushProfile(): void {
  void profile?.cookies.flushStore().catch(() => {});
}
