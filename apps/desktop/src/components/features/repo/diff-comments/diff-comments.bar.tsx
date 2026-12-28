import {
  Add01Icon,
  ArrowDown01Icon,
  Delete02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import type { HarnessAgent } from "#/../shared/harness";
import { userMayActOn } from "#/../shared/terminal";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { shortAge } from "#/lib/relative-time";
import { cn } from "#/lib/utils";
import { useAgentSessions } from "#/stores/agent-sessions";
import {
  chatHandoff,
  type DiffComment,
  handDiffComments,
  newChatHandoff,
  useDiffComments,
} from "#/stores/diff-comments";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { useLastConversation } from "#/stores/last-conversation";
import { useNewChats } from "#/stores/new-chats";
import { commentsMessage, type Place } from "./diff-comments.utils";

const NONE: DiffComment[] = [];
/** Conversations offered at most, newest first. */
const CHATS = 10;

interface Chat {
  id: string;
  agent: HarnessAgent;
  title: string;
  updatedAt: string | null;
}

/**
 * The conversations a comment can go to: the last one used here first, then
 * the newest. Null until they are read.
 *
 * Leaves out what has no composer to put it in: a conductor's own work, a
 * run's workers, and a harness that is off.
 */
function useChats(slug: string, project: string | null): Chat[] | null {
  useSessionListing(project, true);
  const sessions = useAgentSessions((state) =>
    project ? state.byProject[project] : undefined,
  );
  const started = useNewChats((state) => state.started);
  const last = useLastConversation((state) => state.bySlug[slug]);
  const enabled = useEnabledHarnesses();
  const runs = useOrchestrationRuns(project);
  return useMemo(() => {
    if (!sessions) return null;
    const workers = new Set(
      runs.flatMap((run) => run.tasks.map((task) => task.conversation)),
    );
    const listed: Chat[] = sessions.filter(
      (session) =>
        enabled[session.agent] !== false &&
        userMayActOn(session) &&
        !session.chainStep &&
        !session.formerConductor &&
        !workers.has(session.id),
    );
    // Just started, and not listed yet: often the last one used.
    const fresh = Object.entries(started)
      .filter(
        ([id, chat]) =>
          chat.project === project &&
          !sessions.some((entry) => entry.id === id),
      )
      .map(([id, chat]) => ({
        id,
        agent: chat.agent,
        title: chat.text.trim().split("\n", 1)[0].slice(0, 80),
        updatedAt: null,
      }));
    return [...fresh, ...listed]
      .sort((a, b) => {
        if (a.id === last || b.id === last) return a.id === last ? -1 : 1;
        return (b.updatedAt ?? "~").localeCompare(a.updatedAt ?? "~");
      })
      .slice(0, CHATS);
  }, [sessions, started, last, enabled, runs, project]);
}

/** The menu's rows. Mounted while it is open: only then are chats read. */
function ChatItems({
  slug,
  onSend,
}: {
  slug: string;
  onSend: (chat: string | null) => void;
}) {
  const project = useProjectKey(slug);
  const chats = useChats(slug, project);
  const now = Date.now();
  return (
    <>
      {chats === null && project ? (
        <ListSkeleton label="Reading the conversations" rows={3} />
      ) : (
        chats?.map((chat) => (
          <DropdownMenuItem key={chat.id} onClick={() => onSend(chat.id)}>
            <AgentMark kind={chat.agent} className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {shortAge(chat.updatedAt, now)}
            </span>
          </DropdownMenuItem>
        ))
      )}
      {chats?.length !== 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem onClick={() => onSend(null)}>
        <HugeiconsIcon
          icon={Add01Icon}
          className="size-3.5"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        New conversation
      </DropdownMenuItem>
    </>
  );
}

/**
 * How many comments wait, with Send to chat and Clear. Nothing when none do.
 *
 * Sending puts them in a conversation's composer, as one text to read, edit
 * and send there. Nothing is sent from here.
 */
export function DiffCommentsBar({
  slug,
  places,
  className,
}: {
  slug: string;
  /** Where each stands in the diff; absent when there is no diff. */
  places?: ReadonlyMap<string, Place>;
  className?: string;
}) {
  const comments = useDiffComments((state) => state.bySlug[slug]) ?? NONE;
  const remove = useDiffComments((state) => state.remove);
  const navigate = useNavigate();
  const [clearing, setClearing] = useState(false);
  const count = comments.length;
  if (!count) return null;

  const send = (chat: string | null) => {
    const list = comments
      .map((comment) => ({
        comment,
        // NOTE: With no diff left, no line of it is there as it was.
        place: places
          ? (places.get(comment.id) ?? {
              ...comment,
              outdated: false,
              order: 0,
            })
          : { ...comment, outdated: true, order: 0 },
      }))
      .sort((a, b) => a.place.order - b.place.order);
    handDiffComments(
      slug,
      comments.map(({ id }) => id),
      chat === null ? newChatHandoff(slug) : chatHandoff(chat),
      commentsMessage(list),
    );
    if (chat === null)
      void navigate({ to: "/w/$slug/agents/chat/new", params: { slug } });
    else
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: chat },
      });
  };

  const label = `${count} ${count === 1 ? "comment" : "comments"}`;
  return (
    <section
      aria-label="Comments waiting"
      className={cn("flex min-w-0 items-center gap-2", className)}
    >
      <span role="status" className="text-xs font-medium tabular-nums">
        {label}
      </span>
      <Button
        variant="ghost"
        className="ml-auto"
        onClick={() => setClearing(true)}
      >
        Clear
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button />}>
          Send to chat
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            strokeWidth={1.8}
            data-icon="inline-end"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <ChatItems slug={slug} onSend={send} />
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={clearing} onOpenChange={setClearing}>
        <AlertDialogContent icon={Delete02Icon} tone="destructive">
          <AlertDialogHeader>
            <AlertDialogTitle>Clear {label}?</AlertDialogTitle>
            <AlertDialogDescription>
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                remove(
                  slug,
                  comments.map(({ id }) => id),
                );
                setClearing(false);
              }}
            >
              Clear
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
