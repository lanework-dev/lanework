import { ArrowDown01Icon, Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";
import {
  ChatItems,
  useHandToChat,
} from "#/components/shared/conversation/chat-items";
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
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { cn } from "#/lib/utils";
import {
  type DiffComment,
  handDiffComments,
  useDiffComments,
} from "#/stores/diff-comments";
import { commentsMessage, type Place } from "./diff-comments.utils";

const NONE: DiffComment[] = [];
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
  const handToChat = useHandToChat(slug);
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
    handToChat(chat, (to) =>
      handDiffComments(
        slug,
        comments.map(({ id }) => id),
        to,
        commentsMessage(list),
      ),
    );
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
          <ChatItems slug={slug} onChoose={send} />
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
