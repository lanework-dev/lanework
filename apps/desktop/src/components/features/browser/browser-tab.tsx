import {
  Alert02Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  CursorInWindowIcon,
  CursorPointer01Icon,
  Delete02Icon,
  Globe02Icon,
  MoreHorizontalIcon,
  Refresh01Icon,
  SourceCodeIcon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type BrowserAction,
  type BrowserPage,
  type BrowserProblem,
  isLocalPage,
  isPageUrl,
  parseAddress,
} from "#/../shared/browser";
import { ClearBrowsingData } from "#/components/shared/browser/clear-browsing-data";
import { Spinner } from "#/components/shared/common/spinner";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import { Kbd } from "#/components/ui/kbd";
import { GLASS_SURFACE } from "#/components/ui/menu-surface";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { cn } from "#/lib/utils";
import { findDesktopSurface } from "#/server/desktop";
import {
  navigateTab,
  openPageCode,
  pageHost,
  pickInto,
  useBrowser,
} from "#/stores/browser";
import type { SidePaneBrowserTab } from "#/stores/side-pane";
import { PickedFor } from "./browser-tab.picked";

function ToolButton({
  label,
  keys,
  icon,
  pressed,
  ...props
}: {
  label: string;
  keys?: string;
  icon: IconSvgElement;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={pressed}
            className={cn(
              "text-muted-foreground hover:text-foreground shrink-0",
              pressed &&
                "bg-primary/10 text-accent-brand hover:text-accent-brand",
            )}
            {...props}
          />
        }
      >
        <HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {keys && <Kbd>{keys}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * An address at rest: its real host first, whole or cut at the start, so a
 * long name never hides the domain it ends in.
 */
function RestingAddress({ url }: { url: string }) {
  if (!isPageUrl(url)) return <span className="truncate">{url}</span>;
  const parsed = new URL(url);
  const rest = parsed.pathname + parsed.search + parsed.hash;
  return (
    <>
      {parsed.protocol === "http:" && !isLocalPage(parsed) && (
        <span className="text-muted-foreground shrink-0">http://</span>
      )}
      <span dir="rtl" className="max-w-full shrink-0 truncate">
        <bdi dir="ltr">{parsed.host}</bdi>
      </span>
      {rest !== "/" && (
        <span className="text-muted-foreground min-w-0 truncate">
          {rest.slice(0, 500)}
        </span>
      )}
    </>
  );
}

/** A project's file at rest: its name whole, its folder as far as it fits. */
function RestingPath({ path }: { path: string }) {
  const at = path.lastIndexOf("/") + 1;
  return (
    <>
      {at > 0 && (
        <span className="text-muted-foreground min-w-0 truncate">
          {path.slice(0, at)}
        </span>
      )}
      <span className="max-w-full shrink-0 truncate">{path.slice(at)}</span>
    </>
  );
}

/** Where the page is: `path` for a project's file, whose `url` is empty. */
function AddressBar({
  tab,
  url: address,
  path,
}: {
  tab: string;
  url: string;
  path: string | null;
}) {
  const url = path ?? address;
  const field = useRef<HTMLInputElement>(null);
  // Null while the bar only says where the page is.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!url) field.current?.focus();
  }, [url]);

  return (
    <form
      className="relative min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (path !== null && (draft ?? path) === path) {
          // Not an address to go to: `report.html` would read as a site.
          field.current?.blur();
          return useBrowser.setState({ focusing: tab });
        }
        const address = parseAddress(draft ?? url);
        if (!address) return setRefused(true);
        setDraft(null);
        field.current?.blur();
        navigateTab(tab, address);
      }}
    >
      <Input
        ref={field}
        aria-label="Address"
        aria-invalid={refused}
        data-testid="browser-address"
        value={draft ?? url}
        placeholder="Address or localhost:3000"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onFocus={(event) => {
          setDraft(url);
          event.currentTarget.select();
        }}
        onBlur={() => {
          setDraft(null);
          setRefused(false);
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          setRefused(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          event.currentTarget.blur();
          // Back to the page, as in any browser.
          useBrowser.setState({ focusing: tab });
        }}
        // The text must not fade: it would show through the address at rest.
        className={cn(
          "h-7 transition-[border-color,background-color]",
          draft === null && url && "text-transparent",
        )}
      />
      {draft === null && url && (
        <span
          aria-hidden="true"
          data-testid="browser-address-resting"
          className="pointer-events-none absolute inset-0 flex items-center overflow-hidden px-2 text-xs/relaxed whitespace-nowrap"
        >
          {path === null ? (
            <RestingAddress url={url} />
          ) : (
            <RestingPath path={path} />
          )}
        </span>
      )}
      {refused && (
        <p
          role="alert"
          className={cn(
            GLASS_SURFACE,
            "absolute inset-x-0 top-full z-50 mt-1 rounded-md px-2 py-1.5 text-xs/relaxed",
          )}
        >
          Not an address. Try example.com or localhost:3000.
        </p>
      )}
    </form>
  );
}

const PAGE_KEYS: Record<string, BrowserAction | undefined> = {
  r: "reload",
  "[": "back",
  "]": "forward",
};

const REASONS: Record<string, string> = {
  ERR_NAME_NOT_RESOLVED: "No site has this name.",
  ERR_CONNECTION_REFUSED: "Nothing is listening there.",
  ERR_CONNECTION_TIMED_OUT: "It took too long to answer.",
  ERR_INTERNET_DISCONNECTED: "This computer is offline.",
};

function said(
  { kind, code }: BrowserProblem,
  host: string,
): { title: string; description: string } {
  if (kind === "certificate")
    return {
      title: "This connection is not private",
      description: `The certificate of ${host} cannot be trusted, so the page was not opened (${code}).`,
    };
  if (kind === "file")
    return code === "refused"
      ? {
          title: "This file cannot open as a page",
          description:
            "Only .html files open here, with the pictures, styles and scripts in their folder.",
        }
      : {
          title: "The file is gone",
          description: "It was moved or deleted.",
        };
  if (kind === "crashed")
    return {
      title: "This page crashed",
      description: "The rest of Lanework is not affected.",
    };
  return {
    title: `Cannot open ${host}`,
    description: REASONS[code] ?? `The page did not load (${code}).`,
  };
}

function Notice({
  icon,
  title,
  description,
  children,
}: {
  /** The spinner, for something under way. */
  icon: IconSvgElement | "busy";
  title: string;
  description: string;
  children?: ReactNode;
}) {
  const busy = icon === "busy";
  return (
    <Empty role={busy ? "status" : undefined}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {busy ? (
            <Spinner kind="scanning" />
          ) : (
            <HugeiconsIcon icon={icon} strokeWidth={1.8} aria-hidden="true" />
          )}
        </EmptyMedia>
        <EmptyTitle className="max-w-full break-words">{title}</EmptyTitle>
        <EmptyDescription className="max-w-full break-words">
          {description}
        </EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

/** The user's browser by name, once main has said which it is. */
function useOutsideName(): string {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    void findDesktopSurface("links")
      ?.get()
      .then(({ target, browsers }) => {
        const chosen = browsers.find(({ id }) => id === target);
        if (!disposed) setName(chosen?.name ?? null);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  return name ?? "your browser";
}

/** The page's place: `BrowserPages` draws the page over it. */
function PageSlot({ tab, page }: { tab: string; page?: BrowserPage }) {
  const problem = page?.problem ?? null;
  const act = (action: BrowserAction) =>
    void findDesktopSurface("browser")?.act(tab, action);
  if (!problem)
    return (
      <div
        className="browser-slot min-h-0 flex-1"
        data-testid="browser-slot"
        aria-busy={!page || page.loading}
      />
    );
  const { title, description } = said(problem, pageHost(page?.url) ?? "it");
  return (
    <Notice icon={Alert02Icon} title={title} description={description}>
      <Button variant="outline" size="sm" onClick={() => act("reload")}>
        {problem.kind === "crashed" || problem.kind === "file"
          ? "Reload"
          : "Try again"}
      </Button>
    </Notice>
  );
}

/** Which chat's agent has the page (BE-77), and the user's way to take it. */
function AgentBar({ tab }: { tab: string }) {
  const agent = useBrowser((state) => state.agents[tab]);
  if (!agent) return null;
  const paused = agent.state === "paused";
  return (
    <div
      role="status"
      data-testid="browser-agent"
      className="border-border bg-muted/40 flex min-h-9 shrink-0 items-center gap-2 border-b py-1 pr-2 pl-3 text-xs"
    >
      {agent.state === "working" ? (
        <Spinner className="text-foreground size-3.5" />
      ) : (
        <HugeiconsIcon
          icon={paused ? UserIcon : CursorPointer01Icon}
          className="text-muted-foreground size-3.5 shrink-0"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      )}
      <span className="text-muted-foreground flex min-w-0 flex-1 gap-1">
        <span className="shrink-0">
          {paused ? "You have control from" : "Used by"}
        </span>
        <span className="text-foreground truncate font-medium">
          {agent.title}
        </span>
      </span>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={() =>
          void findDesktopSurface("browser")
            ?.control(tab, !paused)
            .catch(() => {})
        }
      >
        {paused ? "Hand back" : "Take control"}
      </Button>
    </div>
  );
}

/** A web page in the side panel (FE-286): its toolbar, and its place. */
export function BrowserTab({ tab }: { tab: SidePaneBrowserTab }) {
  const page = useBrowser((state) => state.pages[tab.key]);
  const picking = useBrowser((state) => state.picking === tab.key);
  const outside = useOutsideName();
  const [asking, setAsking] = useState(false);
  const clearing = useBrowser((state) => state.clearing);
  // A page has no address of its own until it starts to load.
  // An agent's tab is blank until main has it (BE-77).
  const file = (page ? page.file : tab.file) ?? null;
  const url = file ? "" : page?.url || tab.url || "";
  const router = useRouter();
  const showCode = () => {
    if (!file) return;
    const inMain = router.matchRoute({
      to: "/w/$slug/files",
      params: { slug: tab.slug },
    });
    void openPageCode(tab.slug, file, Boolean(inMain)).catch(() => {});
  };
  const act = (action: BrowserAction) =>
    void findDesktopSurface("browser")?.act(tab.key, action);

  useEffect(() => {
    useBrowser.setState({ shown: tab.key });
    return () =>
      useBrowser.setState(({ shown }) =>
        shown === tab.key ? { shown: null } : {},
      );
  }, [tab.key]);

  // As main does for the same keys in the page (`takeKey`). Taken here, ⌘R
  // does not reach the menu, which would load all of Lanework again.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && picking) {
      event.preventDefault();
      return void findDesktopSurface("browser")?.cancelPick(tab.key);
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const action = PAGE_KEYS[event.key.toLowerCase()];
    if (!action || (event.shiftKey && action !== "reload")) return;
    event.preventDefault();
    if (page && !event.repeat) act(action);
  };

  return (
    <section
      aria-label="Web page"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
    >
      <div
        role="toolbar"
        aria-label="Page"
        className="border-border flex h-10 shrink-0 items-center gap-0.5 border-b px-2"
      >
        <ToolButton
          label="Back"
          keys="⌘["
          icon={ArrowLeft01Icon}
          disabled={!page?.canGoBack}
          onClick={() => act("back")}
        />
        <ToolButton
          label="Forward"
          keys="⌘]"
          icon={ArrowRight01Icon}
          disabled={!page?.canGoForward}
          onClick={() => act("forward")}
        />
        {page?.loading ? (
          <ToolButton
            label="Stop"
            icon={Cancel01Icon}
            onClick={() => act("stop")}
          />
        ) : (
          <ToolButton
            label="Reload"
            keys="⌘R"
            icon={Refresh01Icon}
            disabled={!page}
            onClick={() => act("reload")}
          />
        )}
        <div className="mx-1 flex min-w-0 flex-1">
          <AddressBar tab={tab.key} url={url} path={file?.path ?? null} />
        </div>
        <PickedFor tab={tab}>
          <ToolButton
            label={picking ? "Stop picking" : "Pick an element for the chat"}
            keys={picking ? "Esc" : undefined}
            icon={CursorInWindowIcon}
            pressed={picking}
            disabled={!page || page.problem !== null}
            onClick={() => void pickInto(tab.key)}
          />
        </PickedFor>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label="More"
                className="text-muted-foreground hover:text-foreground shrink-0"
              />
            }
          >
            <HugeiconsIcon
              icon={MoreHorizontalIcon}
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {/* No way out for a file: main hands no .html to another app
                (`DOCUMENT_TYPES`), as its default one runs the scripts. */}
            {file ? (
              <DropdownMenuItem
                disabled={page?.problem?.code === "missing"}
                onClick={showCode}
              >
                <HugeiconsIcon icon={SourceCodeIcon} strokeWidth={1.8} />
                View code
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                disabled={!isPageUrl(url)}
                onClick={() =>
                  void findDesktopSurface("links")
                    ?.openOutside(url)
                    .catch(() => {})
                }
              >
                <HugeiconsIcon icon={ArrowUpRight01Icon} strokeWidth={1.8} />
                Open in {outside}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={clearing}
              onClick={() => setAsking(true)}
            >
              <HugeiconsIcon icon={Delete02Icon} strokeWidth={1.8} />
              Clear browsing data
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <AgentBar tab={tab.key} />
      {clearing ? (
        <Notice
          icon="busy"
          title="Clearing browsing data"
          description="Pages open again once it is done."
        />
      ) : url || file ? (
        <PageSlot tab={tab.key} page={page} />
      ) : (
        <Notice
          icon={Globe02Icon}
          title="Open a page"
          description="Type an address, or open one of this project’s ports."
        />
      )}
      <ClearBrowsingData open={asking} onOpenChange={setAsking} />
    </section>
  );
}
