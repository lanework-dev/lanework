// The chats something can be put in, as the rows of a menu: comments of a diff
// (FE-259), an element picked in a page (FE-311). It lands in the composer of
// the one chosen, to read and send there; nothing is sent from here.
import { Add01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import type { HarnessAgent } from "#/../shared/harness";
import { userMayActOn } from "#/../shared/terminal";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "#/components/ui/dropdown-menu";
import { useOrchestrationRuns } from "#/hooks/use-orchestration-runs";
import { useProjectKey } from "#/hooks/use-project-key";
import { useSessionListing } from "#/hooks/use-session-listing";
import { shortAge } from "#/lib/relative-time";
import { useAgentSessions } from "#/stores/agent-sessions";
import { useAgentTerminals } from "#/stores/agent-terminals";
import { chatHandoff, newChatHandoff } from "#/stores/composer-handoff";
import { useEnabledHarnesses } from "#/stores/harness-enabled";
import { useLastConversation } from "#/stores/last-conversation";
import { useNewChats } from "#/stores/new-chats";

/** Conversations offered at most, newest first. */
const CHATS = 10;

interface Chat {
  id: string;
  agent: HarnessAgent;
  title: string;
  updatedAt: string | null;
}

/**
 * The conversations on offer: the last one used here first, then the newest.
 * Null until they are read.
 *
 * Leaves out what has no composer to put it in: a conductor's own work, a
 * run's workers, one that runs in a terminal's tab, and a harness that is off.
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
  const terminals = useAgentTerminals((state) =>
    project ? state.sessions[project] : undefined,
  );
  return useMemo(() => {
    if (!sessions) return null;
    const elsewhere = new Set([
      ...runs.flatMap((run) => run.tasks.map((task) => task.conversation)),
      ...(terminals ?? []).flatMap(({ resume, exit }) =>
        resume && !exit ? [resume] : [],
      ),
    ]);
    const listed: Chat[] = sessions.filter(
      (session) =>
        enabled[session.agent] !== false &&
        userMayActOn(session) &&
        !session.chainStep &&
        !session.formerConductor &&
        !elsewhere.has(session.id),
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
  }, [sessions, started, last, enabled, runs, terminals, project]);
}

/**
 * The rows, and New conversation, which is null. Mounted while the menu is
 * open: only then are chats read.
 */
export function ChatItems({
  slug,
  onChoose,
}: {
  slug: string;
  onChoose: (chat: string | null) => void;
}) {
  const project = useProjectKey(slug);
  const chats = useChats(slug, project);
  const now = Date.now();
  const reading = chats === null && project !== null;
  return (
    <>
      {reading ? (
        <ListSkeleton label="Reading the conversations" rows={3} />
      ) : (
        chats?.map((chat) => (
          <DropdownMenuItem key={chat.id} onClick={() => onChoose(chat.id)}>
            <AgentMark kind={chat.agent} className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {shortAge(chat.updatedAt, now)}
            </span>
          </DropdownMenuItem>
        ))
      )}
      {(reading || !!chats?.length) && <DropdownMenuSeparator />}
      <DropdownMenuItem onClick={() => onChoose(null)}>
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
 * Opens the chat chosen in {@link ChatItems}, after `hand` left something for
 * its composer under the name it is given.
 */
export function useHandToChat(slug: string) {
  const navigate = useNavigate();
  return (chat: string | null, hand: (to: string) => void) => {
    hand(chat === null ? newChatHandoff(slug) : chatHandoff(chat));
    if (chat === null)
      void navigate({ to: "/w/$slug/agents/chat/new", params: { slug } });
    else
      void navigate({
        to: "/w/$slug/agents/chat/$conversation",
        params: { slug, conversation: chat },
      });
  };
}
