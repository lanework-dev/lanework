// Settings → Browser → Open links with (FE-285).
import {
  IN_APP,
  type LinkSettings,
  linkChannels,
  SYSTEM_BROWSER,
} from "../../../shared/links";
import { handle } from "../ipc";
import { arity } from "../ipc-args";
import {
  type FoundBrowser,
  findBrowsers,
  isLinkTarget,
  KNOWN_BROWSERS,
} from "./browsers";
import { CAN_CHOOSE, openLink, savedTarget, saveTarget } from "./open";

/** The browsers here, by id. @throws When macOS could not be asked. */
async function installed(): Promise<Map<string, FoundBrowser>> {
  return CAN_CHOOSE ? findBrowsers() : new Map();
}

function settings(found: Map<string, FoundBrowser>): LinkSettings {
  const browsers = KNOWN_BROWSERS.flatMap(({ id, name }) => {
    const icon = found.get(id)?.icon;
    return found.has(id)
      ? [{ id, name, icon: icon ? `data:image/png;base64,${icon}` : null }]
      : [];
  });
  const target = savedTarget();
  const missing =
    target === SYSTEM_BROWSER || target === IN_APP || found.has(target)
      ? null
      : (KNOWN_BROWSERS.find(({ id }) => id === target)?.name ?? null);
  return { target: missing ? SYSTEM_BROWSER : target, browsers, missing };
}

export function registerLinks(devUrl?: string): void {
  handle(linkChannels.get, devUrl, async (args) => {
    arity(args, 0);
    return settings(await installed());
  });

  handle(linkChannels.set, devUrl, async (args) => {
    const [target] = arity(args, 1);
    const found = await installed();
    if (
      !isLinkTarget(target) ||
      (target !== SYSTEM_BROWSER && target !== IN_APP && !found.has(target))
    )
      throw new Error("That browser is not on this Mac");
    saveTarget(target);
    return settings(found);
  });
  handle(linkChannels.openOutside, devUrl, async (args) => {
    const [url] = arity(args, 1);
    if (typeof url !== "string") throw new Error("A link is required");
    await openLink(url, { outside: true });
  });
}
