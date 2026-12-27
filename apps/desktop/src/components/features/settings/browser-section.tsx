import { BrowserIcon, Globe02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState } from "react";
import { IN_APP, type LinkSettings, SYSTEM_BROWSER } from "#/../shared/links";
import { ClearBrowsingData } from "#/components/shared/browser/clear-browsing-data";
import { SettingsPage } from "#/components/shared/settings/settings-page";
import { Button } from "#/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { findDesktopSurface } from "#/server/desktop";

/** One choice, in the list and on the closed control: its icon and name. */
function Target({ id, settings }: { id: string; settings: LinkSettings }) {
  const browser = settings.browsers.find((entry) => entry.id === id);
  return (
    <span className="flex items-center gap-2">
      {browser?.icon ? (
        <img src={browser.icon} alt="" className="size-4 shrink-0" />
      ) : (
        <HugeiconsIcon
          icon={id === IN_APP ? BrowserIcon : Globe02Icon}
          className="text-muted-foreground size-4 shrink-0"
          strokeWidth={1.5}
        />
      )}
      {browser?.name ?? (id === IN_APP ? "In Lanework" : "System default")}
    </span>
  );
}

/**
 * Settings → Browser: where links open (FE-285).
 *
 * Main holds the choice and finds the browsers. Where none can be chosen
 * (not a Mac) the list is the system default and Lanework itself.
 */
export function BrowserSection() {
  const [settings, setSettings] = useState<LinkSettings | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    let disposed = false;
    void findDesktopSurface("links")
      ?.get()
      .then((value) => {
        if (!disposed) setSettings(value);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  const change = (target: string) => {
    if (!settings) return;
    setSettings({ ...settings, target, missing: null });
    void findDesktopSurface("links")
      ?.set(target)
      .then(setSettings)
      // Put back what main still holds.
      .catch(() => setSettings(settings));
  };

  return (
    <>
      <SettingsPage
        title="Browser"
        description="Where Lanework opens web pages."
        sections={[
          {
            title: "Links",
            rows: [
              {
                label: "Open links with",
                description: settings?.missing
                  ? `${settings.missing} is no longer on this Mac, so links open in the system default.`
                  : "Links in chats, GitHub pages and local servers. Sign-in pages always open in the system default.",
                keywords:
                  "browser link links web url default safari chrome brave edge firefox arc github localhost",
                control: (
                  <Select
                    value={settings?.target ?? null}
                    disabled={settings === null}
                    onValueChange={(next) => change(next as string)}
                  >
                    <SelectTrigger
                      aria-label="Open links with"
                      className="min-w-40"
                    >
                      <SelectValue>
                        {(id: string | null) =>
                          id && settings ? (
                            <Target id={id} settings={settings} />
                          ) : (
                            ""
                          )
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {settings &&
                        [
                          SYSTEM_BROWSER,
                          IN_APP,
                          ...settings.browsers.map(({ id }) => id),
                        ].map((id) => (
                          <SelectItem key={id} value={id}>
                            <Target id={id} settings={settings} />
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                ),
              },
            ],
          },
          {
            title: "Pages in Lanework",
            rows: [
              {
                label: "Browsing data",
                description:
                  "Cookies, sign-ins and files kept by the pages you open in Lanework.",
                keywords: "clear browsing data cookies cache sign out logout",
                control: (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setClearing(true)}
                  >
                    Clear browsing data
                  </Button>
                ),
              },
            ],
          },
        ]}
      />
      <ClearBrowsingData open={clearing} onOpenChange={setClearing} />
    </>
  );
}
