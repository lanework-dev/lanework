import { Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { SplitSkeleton } from "#/components/shared/loading/skeletons";
import { MemoryMessage } from "#/components/shared/memory/memory-message";
import { EmptyActionLink } from "#/components/shared/navigation/empty-action-link";
import {
  BackHeader,
  ListDetail,
} from "#/components/shared/navigation/list-detail";
import {
  ProjectBar,
  ProjectPicker,
  useSettingsList,
  useSettingsProject,
} from "#/components/shared/settings/project-picker";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "#/components/ui/tooltip";
import { useListDetail } from "#/hooks/use-list-detail";
import { shortPath } from "#/lib/memory";
import { memoryCount, useMemory, useMemoryWatch } from "#/stores/memory";
import { useRules, useRulesWatch } from "#/stores/rules";
import { MemoryList } from "./memory-list";
import { RulesView } from "./rules-view";

/** The Rules' row, beside the memories' file names. */
const RULES_ROW = "rules";

/**
 * Settings › Memory: the rules every agent is given (PD-14), and what Claude
 * Code saved about a project, read-only.
 *
 * - The open memory is in the URL (`memory/$file`), as a commit is in
 *   History's: Back returns to the previous one, and a link inside a memory
 *   is a link to a route. The project rides along as `?project=`.
 * - The rules are the screen with no file in the URL, once their row was
 *   clicked; they need no folder and no memory.
 * - The list is read while the screen is open ({@link useMemoryWatch}), which
 *   keeps it current as main reports writes.
 */
export function MemoryLayout() {
  const slug = useSettingsProject();
  useMemoryWatch(slug || undefined);
  useRulesWatch(slug || undefined);
  const { file } = useParams({ strict: false });
  const navigate = useNavigate();
  const list = useMemory((state) => (state.slug === slug ? state.list : null));
  const error = useMemory((state) =>
    state.slug === slug ? state.error : null,
  );
  const waiting = useRules((state) =>
    state.slug === slug
      ? (state.list?.rules.filter((rule) => rule.status === "pending").length ??
        0)
      : 0,
  );
  const reveal = useMemory((state) => state.reveal);
  const [revealError, setRevealError] = useState<string | null>(null);
  const picked = useRules((state) => state.open);
  const setPicked = useRules((state) => state.setOpen);
  const rulesOpen = picked && file === undefined;
  // The pick outlives the screen; a narrow one still starts with its list.
  const [rulesRead, setRulesRead] = useState(false);
  const toList = useSettingsList("/settings/memory");
  const control = useListDetail({
    id: "lanework:memory",
    size: "300px",
    open: rulesOpen ? (rulesRead ? RULES_ROW : null) : (file ?? null),
    back: "Back to the memories",
    onRead: () => setRulesRead(rulesOpen),
    onBack: () => {
      setPicked(false);
      if (file !== undefined) toList();
    },
  });

  if (!slug)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ProjectBar title="Memory" slug={slug} to="/settings/memory" />
        <MemoryMessage
          title="No project picked"
          description="Pick a project above to see its rules and what Claude remembers about it."
        />
      </div>
    );
  if (!list && !error)
    return <SplitSkeleton label="Reading memory" side="sidebar" stacks />;

  const { dir = null, entries = [] } = list ?? {};

  /** Why there is no memory to read. */
  const message = !list ? (
    <MemoryMessage
      alert
      title="The memory could not be read"
      description={error ?? ""}
    />
  ) : !dir ? (
    <MemoryMessage
      title="No folder linked"
      description="Link this project to a folder on this machine to see what Claude remembers about it."
    >
      <EmptyActionLink
        to="/settings/projects/$slug"
        params={{ slug }}
        icon={Folder01Icon}
      >
        Open Projects
      </EmptyActionLink>
    </MemoryMessage>
  ) : !entries.length ? (
    <MemoryMessage
      title="No memory yet"
      description={`Claude Code saves what it learns about this project in ${shortPath(dir)}. It shows up here as soon as it does.`}
    />
  ) : null;

  return (
    <ListDetail
      control={control}
      handle="Resize memory list"
      windowRow={false}
      list={
        <aside
          aria-label="Memory"
          className="bg-sidebar flex h-full min-h-0 flex-col"
        >
          <header className="window-drag-region border-sidebar-border flex h-11 shrink-0 items-center gap-2 border-b ps-3 pe-2">
            <h2 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              Memory
            </h2>
            {entries.length > 0 && (
              <span className="text-muted-foreground text-xs tabular-nums">
                {memoryCount(list)}
              </span>
            )}
            <div className="ml-auto min-w-0">
              <ProjectPicker slug={slug} to="/settings/memory" />
            </div>
            {dir && entries.length > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground shrink-0"
                      aria-label="Reveal in Finder"
                      onClick={() => {
                        setRevealError(null);
                        reveal(slug).catch((failed: unknown) =>
                          setRevealError(
                            failed instanceof Error
                              ? failed.message
                              : "Could not open the memory folder.",
                          ),
                        );
                      }}
                    />
                  }
                >
                  <HugeiconsIcon
                    icon={Folder01Icon}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </TooltipTrigger>
                <TooltipContent className="break-all">
                  Reveal {shortPath(dir)} in Finder
                </TooltipContent>
              </Tooltip>
            )}
          </header>
          {revealError && (
            <p role="alert" className="text-destructive px-3 pt-2 text-xs">
              {revealError}
            </p>
          )}
          <div className="border-sidebar-border border-b p-1.5">
            <button
              type="button"
              data-row={RULES_ROW}
              aria-current={rulesOpen ? "page" : undefined}
              onClick={() => {
                setPicked(true);
                setRulesRead(true);
                control.show();
                if (file !== undefined)
                  void navigate({
                    to: "/settings/memory",
                    search: { project: slug },
                  });
              }}
              className="hover:bg-foreground/[0.04] aria-[current]:bg-foreground/[0.06] focus-visible:ring-accent-brand flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-1.5 py-2 text-left outline-none focus-visible:ring-2"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[length:calc(13px*var(--lw-font-scale,1))]">
                  Rules
                </span>
                <span className="text-muted-foreground truncate text-xs">
                  Given to every agent
                </span>
              </span>
              {waiting > 0 && (
                <Badge className="self-center tabular-nums">
                  {waiting} suggested
                </Badge>
              )}
            </button>
          </div>
          {list && entries.length > 0 && <MemoryList slug={slug} list={list} />}
          {/* The one column on screen has to say it. */}
          {control.narrow && message}
        </aside>
      }
      detail={
        <div className="flex h-full min-h-0">
          {rulesOpen ? (
            <RulesView key={slug} slug={slug} />
          ) : message ? (
            <BackHeader>{message}</BackHeader>
          ) : (
            <Outlet />
          )}
        </div>
      }
    />
  );
}
