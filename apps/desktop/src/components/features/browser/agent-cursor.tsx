import { useLayoutEffect, useRef, useState } from "react";
import type { AgentCursor as Cursor } from "#/../shared/browser-agent";
import { AGENT_LABELS, type ConversationAgent } from "#/../shared/conversation";
import { AgentMark } from "#/components/shared/agents/agent-mark";
import { cn } from "#/lib/utils";
import { useBrowser } from "#/stores/browser";

/** The room the pill needs beside the arrow, and below it. */
const PILL = { width: 124, height: 44 };
/** The arrow never stands closer to an edge than this. */
const EDGE = 4;

interface Place {
  x: number;
  y: number;
  /** Counts the acts: each press has a ring of its own. */
  turn: number;
}

/**
 * The arrow and its pill, over the page at `cursor`.
 *
 * It is placed when it is told where to go, and then stands, as a pointer
 * does, while the panel is resized; only an edge moves it.
 */
function Mark({ cursor, agent }: { cursor: Cursor; agent: ConversationAgent }) {
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [place, setPlace] = useState<Place | null>(null);
  // A tab that comes back on screen does not ring for a press long done.
  const [first] = useState(cursor);

  useLayoutEffect(() => {
    const node = layer.current;
    if (!node) return;
    const measure = () =>
      setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = layer.current;
    if (node)
      setPlace((was) => ({
        x: cursor.x * node.clientWidth,
        y: cursor.y * node.clientHeight,
        turn: (was?.turn ?? 0) + 1,
      }));
  }, [cursor]);

  const x = Math.max(EDGE, Math.min(place?.x ?? 0, size.width - EDGE));
  const y = Math.max(EDGE, Math.min(place?.y ?? 0, size.height - EDGE));
  return (
    // Under every press: the user's own reaches the page, and pauses the agent.
    <div ref={layer} aria-hidden="true" className="browser-cursor">
      {place && (
        <div
          data-testid="agent-cursor"
          className="absolute top-0 left-0 transition-transform duration-[250ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none"
          style={{ transform: `translate3d(${x}px, ${y}px, 0)` }}
        >
          <div className="animate-in fade-in-0 motion-reduce:animate-none">
            {cursor.pressed && cursor !== first && (
              <span
                key={place.turn}
                className="absolute -top-3 -left-3 size-6 animate-[ping_0.45s_cubic-bezier(0,0,0.2,1)_1_forwards] rounded-full border-2 border-(--agent-cursor) motion-reduce:hidden"
              />
            )}
            <svg
              viewBox="0 0 24 24"
              // A thin white edge, so it reads on any page.
              className="absolute -top-1 -left-1 size-[25px] fill-(--agent-cursor) stroke-white drop-shadow-sm"
              strokeWidth="1.6"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4.7 3.8c-.6-.2-1.1.3-.9.9l5.3 14.6c.3.7 1.2.7 1.4 0l1.9-5.3c.1-.4.4-.7.8-.8l5.3-1.9c.7-.2.7-1.1 0-1.4z" />
            </svg>
            <span
              className={cn(
                "absolute flex h-7 items-center gap-1.5 rounded-full bg-(--agent-cursor) pr-3 pl-1 text-[13px] font-medium whitespace-nowrap text-white shadow-md",
                x + PILL.width > size.width ? "right-2" : "left-4",
                y + PILL.height > size.height ? "bottom-2" : "top-3",
              )}
            >
              <span className="bg-background flex size-5 shrink-0 items-center justify-center rounded-full">
                <AgentMark kind={agent} className="size-3.5" />
              </span>
              {AGENT_LABELS[agent]}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** The cursor of the agent that uses `tab`'s page, while it is on screen. */
export function AgentCursor({ tab }: { tab: string }) {
  const cursor = useBrowser((state) => state.cursors[tab]);
  const agent = useBrowser((state) => state.agents[tab]?.agent);
  return cursor && agent ? <Mark cursor={cursor} agent={agent} /> : null;
}
