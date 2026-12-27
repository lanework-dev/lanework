// The one way a link leaves the app (FE-285). Sign-ins do not come through
// here: they call `shell.openExternal` themselves, for the default browser.
import { existsSync } from "node:fs";
import { shell } from "electron";
import { IN_APP, linkChannels, SYSTEM_BROWSER } from "../../../shared/links";
import { settingSlot } from "../app-db/settings";
import { openInTab } from "../browser/shown";
import { broadcast } from "../ipc";
import {
  findBrowsers,
  isLinkTarget,
  launchBrowser,
  linkOpener,
} from "./browsers";

const slot = settingSlot(
  "links",
  (raw): { target: string } => {
    const target = (raw as { target?: unknown } | null)?.target;
    return { target: isLinkTarget(target) ? target : SYSTEM_BROWSER };
  },
  { target: SYSTEM_BROWSER },
);

/** Whether another browser than the default can be chosen: on a Mac only. */
export const CAN_CHOOSE = process.platform === "darwin";

/** The saved choice; the default where that browser cannot be opened. */
export function savedTarget(): string {
  const { target } = slot.get();
  return CAN_CHOOSE || target === IN_APP ? target : SYSTEM_BROWSER;
}

export function saveTarget(target: string): void {
  slot.set({ target });
}

/** Open an http(s) link where the user chose. See `linkOpener`. */
export const openLink = linkOpener({
  saved: savedTarget,
  save: saveTarget,
  find: findBrowsers,
  exists: existsSync,
  launch: launchBrowser,
  openDefault: (url) => shell.openExternal(url),
  openInApp: openInTab,
  fellBack: (name) => broadcast(linkChannels.fellBack, name),
});
