import { useParams } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { BROWSER_PARTITION } from "#/../shared/browser";
import { AgentCursor } from "#/components/features/browser/agent-cursor";
import { useProjectKey } from "#/hooks/use-project-key";
import { cn } from "#/lib/utils";
import { findDesktopSurface } from "#/server/desktop";
import {
  closePage,
  openAgentTab,
  setAgent,
  setClearing,
  setCursor,
  setPage,
  useBrowser,
} from "#/stores/browser";
import { notify } from "#/stores/notify";
import {
  browserTabs,
  type SidePaneBrowserTab,
  useSidePane,
} from "#/stores/side-pane";

/** Electron's own element, as far as it is used here. */
type PageElement = HTMLElement & { getWebContentsId: () => number };

/**
 * One tab's page. It covers the tab's place while that is on screen
 * (`.browser-page`, app.css) and is not drawn at all otherwise.
 */
function Page({ tab }: { tab: SidePaneBrowserTab & { url: string } }) {
  const element = useRef<PageElement>(null);
  const project = useProjectKey(tab.slug) ?? tab.slug;
  const visible = useBrowser(
    (state) => state.shown === tab.key && !state.pages[tab.key]?.problem,
  );
  const focusing = useBrowser((state) => state.focusing === tab.key);
  // An agent's page is laid out and drawn while it works, seen or not.
  const working = useBrowser(
    (state) => state.agents[tab.key]?.state === "working",
  );
  const expanded = useSidePane((state) => state.expanded);
  const [contentsId, setContentsId] = useState<number | null>(null);
  const attached = contentsId !== null;

  useLayoutEffect(() => {
    const page = element.current;
    if (!page) return;
    let again: ReturnType<typeof setTimeout> | undefined;
    // NOTE: `did-attach` can come before the element knows its page's id, and
    // asking for it then throws: in an effect that took every page down.
    const onAttach = () => {
      clearTimeout(again);
      try {
        setContentsId(page.getWebContentsId());
      } catch {
        again = setTimeout(onAttach, 20);
      }
    };
    page.addEventListener("did-attach", onAttach);
    return () => {
      clearTimeout(again);
      page.removeEventListener("did-attach", onAttach);
    };
  }, []);
  useEffect(() => {
    if (contentsId === null) return;
    void findDesktopSurface("browser")
      ?.attach({
        tab: tab.key,
        slug: tab.slug,
        project,
        contentsId,
        file: tab.file,
      })
      .then((state) => setPage(tab.key, state))
      .catch((error) => console.error("A page has no tab", error));
  }, [contentsId, tab.key, tab.slug, tab.file, project]);
  useEffect(() => {
    if (!attached || !visible || !focusing) return;
    element.current?.focus();
    useBrowser.setState({ focusing: null });
  }, [attached, visible, focusing]);
  // A page that leaves the screen (an error, its own pop-up) gives the keys
  // up: to the page that takes its place, else to the window.
  useEffect(() => {
    const page = element.current;
    if (!page || !visible) return;
    return () => {
      if (document.activeElement !== page) return;
      page.blur();
      window.focus();
      const { shown } = useBrowser.getState();
      if (shown !== tab.key) useBrowser.setState({ focusing: shown });
    };
  }, [visible, tab.key]);

  return (
    <>
      <webview
        ref={element as React.RefObject<never>}
        // Before `src`: a page's profile is fixed once it starts to load.
        partition={BROWSER_PARTITION}
        src={tab.url}
        data-testid="browser-page"
        data-tab={tab.key}
        className={cn(
          "browser-page",
          // Over the card's whole width it has both of its lower corners.
          expanded && "rounded-bl-[calc(var(--radius)-1px)]",
          !visible && (working ? "browser-page-behind" : "browser-page-away"),
        )}
        inert={!visible}
      />
      {visible && <AgentCursor tab={tab.key} />}
    </>
  );
}

/** Put the caret in the address bar on screen, its text selected. */
function focusAddress(): void {
  const field = document.querySelector<HTMLInputElement>(
    'input[data-testid="browser-address"]',
  );
  field?.focus();
  field?.select();
}

/** A key the page did not get, as if pressed in the window. */
function pressInWindow(key: string): void {
  const mac = navigator.userAgent.includes("Mac");
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code: `Key${key.toUpperCase()}`,
      metaKey: mac,
      ctrlKey: !mac,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** A press in the page, for whatever closes on one outside it. */
function pressOnPage(): void {
  const { shown } = useBrowser.getState();
  const page = document.querySelector(
    `[data-testid="browser-page"][data-tab="${CSS.escape(shown ?? "")}"]`,
  );
  if (!page) return;
  const init = { bubbles: true, cancelable: true, button: 0 };
  page.dispatchEvent(
    new PointerEvent("pointerdown", { ...init, pointerType: "mouse" }),
  );
  page.dispatchEvent(new MouseEvent("mousedown", init));
  page.dispatchEvent(new MouseEvent("click", init));
}

/**
 * Every open page of the Browser tabs (FE-286), of every project.
 *
 * NOTE: At the root, not in the panel: a `<webview>` that leaves the document
 * loses its page. Here one lives through another tab, project, conversation
 * or Settings, and only its tab's end ends it.
 */
export function BrowserPages() {
  const tabs = useSidePane(useShallow(browserTabs));
  const epoch = useBrowser((state) => state.epoch);
  const clearing = useBrowser((state) => state.clearing);
  // Where a link "in Lanework" opens: nowhere in Settings, or at the picker.
  const { slug } = useParams({ strict: false }) as { slug?: string };
  useEffect(() => {
    const surface = findDesktopSurface("browser");
    void surface?.setProject(slug ?? null);
    return () => void surface?.setProject(null);
  }, [slug]);

  useEffect(() => {
    const surface = findDesktopSurface("browser");
    if (!surface) return;
    const stops = [
      surface.onPage(setPage),
      surface.onOpenTab((project, url) =>
        useSidePane.getState().openBrowser(project, url),
      ),
      surface.onKey((key, pressed) => {
        // The window has the keys now, but this document still says the page.
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        if (pressed === "l") focusAddress();
        else if (pressed === "w") closePage(key);
        else pressInWindow(pressed);
      }),
      surface.onPressed(pressOnPage),
      surface.onDownloadRefused(() =>
        notify("warning", "Lanework does not download files", {
          description: "Open the page in your browser to save it.",
          project: null,
        }),
      ),
      surface.onClearing(setClearing),
      surface.onAgent(setAgent),
      surface.onAgentTab(openAgentTab),
      surface.onAgentCursor(setCursor),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);

  // Main lets an agent wait for its cursor only on the page that is seen.
  const watched = useBrowser(({ shown, pages }) =>
    shown !== null && !pages[shown]?.problem ? shown : null,
  );
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const tell = () =>
      void findDesktopSurface("browser")
        ?.watch(watched, still.matches)
        .catch(() => {});
    tell();
    still.addEventListener("change", tell);
    return () => still.removeEventListener("change", tell);
  }, [watched]);

  // What opens over the window while a page is seen may lie on that page:
  // its glass goes denser (`over-page`, app.css).
  useLayoutEffect(() => {
    if (watched === null) return;
    document.documentElement.dataset.webPage = "";
    return () => {
      delete document.documentElement.dataset.webPage;
    };
  }, [watched]);

  // What is known of a page goes with its tab.
  useEffect(() => {
    const { pages } = useBrowser.getState();
    const keys = new Set(tabs.map((tab) => tab.key));
    const kept = Object.entries(pages).filter(([key]) => keys.has(key));
    if (kept.length < Object.keys(pages).length)
      useBrowser.setState({ pages: Object.fromEntries(kept) });
  }, [tabs]);

  // One opened now could keep something of what is being cleared.
  if (clearing) return null;
  return tabs.map((tab) =>
    tab.url === null ? null : (
      // What it opens with is part of it: a later address goes through main.
      <Page
        key={`${epoch}:${tab.key}:${tab.url}`}
        tab={{ ...tab, url: tab.url }}
      />
    ),
  );
}
