// FE-311: which chat an element goes to, when it was picked with none beside
// the page.
import { type ReactNode, useEffect, useRef } from "react";
import {
  ChatItems,
  useHandToChat,
} from "#/components/shared/conversation/chat-items";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { useBrowser } from "#/stores/browser";
import { handPick, sayNotAdded } from "#/stores/composer-handoff";
import type { SidePaneBrowserTab } from "#/stores/side-pane";

/**
 * Asks it under the Pick button, which is `children`, as soon as the element
 * is picked. Closed with no choice, the element is dropped, and a notice says
 * so.
 */
export function PickedFor({
  tab,
  children,
}: {
  tab: SidePaneBrowserTab;
  children: ReactNode;
}) {
  const picked = useBrowser((state) =>
    state.picked?.tab === tab.key ? state.picked : null,
  );
  const handToChat = useHandToChat(tab.slug);
  const around = useRef<HTMLSpanElement | null>(null);
  // The chat chosen takes the keys; else they go back to the button.
  const chosen = useRef(false);

  const drop = () =>
    useBrowser.setState((state) =>
      state.picked?.tab === tab.key ? { picked: null } : {},
    );
  // The tab left the screen: so did the question.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `drop` is its own each render, and only the tab matters.
  useEffect(() => drop, [tab.key]);
  useEffect(() => {
    if (!picked) return;
    chosen.current = false;
    // The page had the keys, for Esc: the list needs them now.
    window.focus();
    around.current?.querySelector("button")?.focus();
  }, [picked]);

  return (
    <span ref={around} className="relative flex shrink-0">
      {children}
      <DropdownMenu
        open={picked !== null}
        onOpenChange={(open) => {
          if (open) return;
          drop();
          if (!chosen.current) sayNotAdded(tab.slug);
        }}
      >
        {/* Where the list hangs, and its name: the button itself picks. */}
        <DropdownMenuTrigger
          nativeButton={false}
          tabIndex={-1}
          aria-hidden="true"
          aria-label="Add the element to a chat"
          className="pointer-events-none absolute inset-0"
          render={<span />}
        />
        <DropdownMenuContent
          align="end"
          className="w-72"
          finalFocus={() =>
            chosen.current ? false : around.current?.querySelector("button")
          }
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>Add the element to a chat</DropdownMenuLabel>
            <ChatItems
              slug={tab.slug}
              onChoose={(chat) => {
                if (!picked) return;
                const { picture, hints } = picked;
                chosen.current = true;
                handToChat(chat, (to) =>
                  handPick(to, { picture, hints }, tab.slug),
                );
              }}
            />
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
