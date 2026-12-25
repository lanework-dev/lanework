import { Alert, AlertAction, AlertDescription } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Kbd } from "#/components/ui/kbd";
import { Textarea } from "#/components/ui/textarea";
import { cn } from "#/lib/utils";

/**
 * A commit message, what it takes in, and the one button that makes it: the
 * Changes screen's commit box and Ship's Commit step.
 *
 * The placeholder is the message an empty box commits with (FE-22/D9). A
 * failure is git's own words, line breaks kept.
 */
export function CommitForm({
  message,
  onMessage,
  placeholder,
  scope,
  error,
  onDismiss,
  busy,
  disabled,
  label,
  onSubmit,
  className,
}: {
  message: string;
  onMessage: (message: string) => void;
  placeholder: string;
  /** What the commit takes, as "3 files staged". */
  scope: string;
  error: string | null;
  onDismiss: () => void;
  busy: boolean;
  disabled: boolean;
  label: string;
  onSubmit: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Textarea
        value={message}
        onChange={(event) => onMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!disabled) onSubmit();
          }
        }}
        placeholder={placeholder}
        aria-label="Commit message"
        rows={4}
        className="max-h-60 min-h-20 resize-none font-mono text-xs"
      />
      {error && (
        <Alert variant="danger">
          <AlertDescription className="whitespace-pre-wrap">
            {error}
          </AlertDescription>
          <AlertAction>
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground min-w-0 truncate text-[length:calc(11px*var(--lw-font-scale,1))]">
          {scope}
        </span>
        <Button
          size="sm"
          className="ml-auto min-w-0 shrink"
          disabled={disabled}
          onClick={onSubmit}
        >
          {busy ? (
            "Committing…"
          ) : (
            <span className="min-w-0 truncate">{label}</span>
          )}
          <Kbd className="ml-1 bg-transparent text-current opacity-70">⌘↩</Kbd>
        </Button>
      </div>
    </div>
  );
}
