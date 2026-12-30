// Where the app's links open (FE-285): the system's default browser, or one
// the user chose.
//
// NOTE: The renderer only ever names an id main gave it. The bundle ids, the
// paths and the command stay in main (`electron/main/links/`).

export const linkChannels = {
  get: "links:get",
  set: "links:set",
  openOutside: "links:open-outside",
  /** Main → renderer: the chosen browser is gone, so the default is back. */
  fellBack: "links:fell-back",
} as const;

/** The id of the system's default browser, and what is saved until a choice. */
export const SYSTEM_BROWSER = "system";

/** The id of Lanework itself: a Browser tab of the project on screen (FE-286). */
export const IN_APP = "lanework";

/** A browser on this machine that links can open in. */
export interface LinkBrowser {
  id: string;
  name: string;
  /** Its app icon as a `data:` URL; null when it could not be read. */
  icon: string | null;
}

export interface LinkSettings {
  /** {@link SYSTEM_BROWSER}, {@link IN_APP}, or the id of one of `browsers`. */
  target: string;
  /** The browsers found here; empty where none can be chosen (not a Mac). */
  browsers: LinkBrowser[];
  /** The chosen browser's name while it is not on this Mac, else null. */
  missing: string | null;
}

export interface DesktopLinksApi {
  get: () => Promise<LinkSettings>;
  /** Rejects for an id that is not in the list. */
  set: (target: string) => Promise<LinkSettings>;
  /**
   * Open a link in the user's browser, never in Lanework: the chosen one, or
   * the system's default. Rejects for anything but an http(s) address.
   */
  openOutside: (url: string) => Promise<void>;
  /** Called once with its name when a link finds the chosen browser gone. */
  onFellBack: (listener: (name: string) => void) => () => void;
}
