// The browsers a link can open in, and the choice between them (FE-285).
//
// - The list is fixed: an id from the page picks a bundle id here, so the
//   page never names an app, a path or a command.
// - An installed one is found by asking LaunchServices, which `open -b`
//   itself follows. No browser's own files are read.
//
// Nothing here imports Electron, so a unit test drives it with fakes.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { IN_APP, SYSTEM_BROWSER } from "../../../shared/links";

export interface KnownBrowser {
  id: string;
  name: string;
  bundleId: string;
}

/** Every browser the list can show, in the order it shows them. */
export const KNOWN_BROWSERS: readonly KnownBrowser[] = [
  { id: "safari", name: "Safari", bundleId: "com.apple.Safari" },
  { id: "chrome", name: "Google Chrome", bundleId: "com.google.Chrome" },
  { id: "brave", name: "Brave", bundleId: "com.brave.Browser" },
  { id: "edge", name: "Microsoft Edge", bundleId: "com.microsoft.edgemac" },
  { id: "firefox", name: "Firefox", bundleId: "org.mozilla.firefox" },
  { id: "arc", name: "Arc", bundleId: "company.thebrowser.Browser" },
  { id: "dia", name: "Dia", bundleId: "company.thebrowser.dia" },
  { id: "zen", name: "Zen", bundleId: "app.zen-browser.zen" },
  { id: "vivaldi", name: "Vivaldi", bundleId: "com.vivaldi.Vivaldi" },
  { id: "opera", name: "Opera", bundleId: "com.operasoftware.Opera" },
  { id: "orion", name: "Orion", bundleId: "com.kagi.kagimacOS" },
  {
    id: "duckduckgo",
    name: "DuckDuckGo",
    bundleId: "com.duckduckgo.macos.browser",
  },
  { id: "chromium", name: "Chromium", bundleId: "org.chromium.Chromium" },
  {
    id: "safari-preview",
    name: "Safari Technology Preview",
    bundleId: "com.apple.SafariTechnologyPreview",
  },
  {
    id: "chrome-canary",
    name: "Google Chrome Canary",
    bundleId: "com.google.Chrome.canary",
  },
  {
    id: "firefox-developer",
    name: "Firefox Developer Edition",
    bundleId: "org.mozilla.firefoxdeveloperedition",
  },
];

/** What a saved row or an id from the page may name. */
export function isLinkTarget(value: unknown): value is string {
  return (
    value === SYSTEM_BROWSER ||
    value === IN_APP ||
    KNOWN_BROWSERS.some(({ id }) => id === value)
  );
}

/**
 * LaunchServices' path for each bundle id in `argv`, with the app's icon as a
 * base64 PNG, as JSON; null for one that is not here.
 *
 * NOTE: The icon is the 32 px picture (16 pt on a Retina screen) in the
 * app's own `.icns`. `app.getFileIcon` and `iconForFile` can answer a blank
 * placeholder, which nothing here could tell from an icon.
 * NOTE: The gamma is named, since AppKit otherwise writes its inverse (2.2)
 * in the PNG and Chromium draws the icon washed out.
 */
const FIND_SCRIPT = `ObjC.import("AppKit");
function iconOf(path) {
  try {
    const bundle = $.NSBundle.bundleWithPath(path);
    const name = bundle.objectForInfoDictionaryKey("CFBundleIconFile");
    const image = $.NSImage.alloc.initWithContentsOfFile(bundle.pathForImageResource(name));
    const best = ObjC.unwrap(image.representations)
      .filter((rep) => rep.pixelsWide >= 32)
      .sort((a, b) => a.pixelsWide - b.pixelsWide)[0];
    const png = best.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({ NSImageGamma: 1 / 2.2 }));
    return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  } catch {
    return null;
  }
}
function run(argv) {
  const space = $.NSWorkspace.sharedWorkspace;
  return JSON.stringify(argv.map((id) => {
    const url = space.URLForApplicationWithBundleIdentifier(id);
    if (url.isNil()) return null;
    const path = ObjC.unwrap(url.path);
    return { path, icon: iconOf(path) };
  }));
}`;

export interface FoundBrowser {
  path: string;
  /** Its icon as a base64 PNG, when it could be read. */
  icon: string | null;
}

/**
 * Whether `path` is where a person's apps are.
 *
 * NOTE: LaunchServices also knows the browsers that other tools download for
 * themselves (Playwright's Chromium, an editor's). Those are not the user's.
 */
export function isUserApp(path: string, home = homedir()): boolean {
  return ["/Applications/", `${home}/Applications/`, "/System/"].some((root) =>
    path.startsWith(root),
  );
}

/** The app's environment without its own switches, for a browser it starts. */
function browserEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("LANEWORK_") && !key.startsWith("ELECTRON_"),
    ),
  );
}

function run(file: string, args: string[], timeout = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env: browserEnv(), timeout }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

/**
 * The known browsers on this Mac, by id.
 *
 * @throws When macOS could not be asked, which says nothing of any browser.
 */
export async function findBrowsers(): Promise<Map<string, FoundBrowser>> {
  const out = await run(
    "/usr/bin/osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      FIND_SCRIPT,
      ...KNOWN_BROWSERS.map(({ bundleId }) => bundleId),
    ],
    5_000,
  );
  const answers = JSON.parse(out) as (FoundBrowser | null)[];
  return new Map(
    KNOWN_BROWSERS.flatMap(({ id }, index) => {
      const found = answers[index];
      return found && isUserApp(found.path) ? [[id, found] as const] : [];
    }),
  );
}

/** Open `url` in the app `bundleId` names. Rejects when `open` refuses. */
export async function launchBrowser(
  bundleId: string,
  url: string,
): Promise<void> {
  await run("/usr/bin/open", ["-b", bundleId, url]);
}

/** `value` as an http(s) URL without credentials. @throws For another one. */
function webUrl(value: string): URL {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password
  )
    throw new Error("An http(s) link is required");
  return url;
}

/**
 * GitHub's sign-in, the device page a `gh auth login` prints included. It
 * opens where the user is signed in (FE-285/D2), as the sign-ins that never
 * come through here do.
 */
function isSignIn(url: URL): boolean {
  return url.hostname === "github.com" && /^\/login(\/|$)/.test(url.pathname);
}

export interface LinkOpenerDeps {
  /** The saved choice: {@link SYSTEM_BROWSER} or a known id. */
  saved: () => string;
  save: (target: string) => void;
  find: () => Promise<Map<string, Pick<FoundBrowser, "path">>>;
  exists: (path: string) => boolean;
  launch: (bundleId: string, url: string) => Promise<void>;
  openDefault: (url: string) => Promise<void>;
  /** Open it in Lanework; false when no project is on screen to hold it. */
  openInApp: (url: string) => boolean;
  /** The chosen browser is gone and the choice went back to the default. */
  fellBack: (name: string) => void;
}

/** Opens a link where the user chose. See {@link LinkOpenerDeps}. */
export function linkOpener(deps: LinkOpenerDeps) {
  /** Where each browser was last found, so most links ask macOS nothing. */
  const paths = new Map<string, string>();

  /** Whether `id` is on this Mac; true when macOS cannot say. */
  async function isHere(id: string): Promise<boolean> {
    const known = paths.get(id);
    if (known && deps.exists(known)) return true;
    paths.delete(id);
    try {
      const found = await deps.find();
      for (const [at, { path }] of found) paths.set(at, path);
      return found.has(id);
    } catch (error) {
      console.error("Unable to look for the browsers", error);
      return true;
    }
  }

  /**
   * Open `value` in the chosen browser, or in the system's default when none
   * is chosen, it is a sign-in, or the chosen one is gone or will not start.
   * `outside` never opens it in Lanework, for a page that is there already.
   *
   * @throws When `value` is not http(s), or the default cannot open it.
   */
  return async function openLink(
    value: string,
    { outside = false } = {},
  ): Promise<void> {
    const url = webUrl(value);
    const target = deps.saved();
    if (target === IN_APP && !outside && !isSignIn(url))
      if (deps.openInApp(url.href)) return;
    const browser = KNOWN_BROWSERS.find(({ id }) => id === target);
    if (!browser || isSignIn(url)) return deps.openDefault(value);
    if (await isHere(browser.id)) {
      try {
        // The parsed form: it starts with its scheme, so `open` can read it
        // as nothing but a URL.
        return await deps.launch(browser.bundleId, url.href);
      } catch (error) {
        console.error(`Unable to open a link in ${browser.name}`, error);
      }
    } else if (deps.saved() === target) {
      // Said once: the choice is gone with it, so the next link says nothing.
      deps.save(SYSTEM_BROWSER);
      deps.fellBack(browser.name);
    }
    return deps.openDefault(value);
  };
}
