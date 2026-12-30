import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { cn } from "cn";
import * as React from "react";

import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
// NOTE: Local edit, see `menu-surface.ts`. A shadcn re-add removes it.
import { BACKDROP, SOLID_SURFACE } from "./menu-surface";

function AlertDialog({ ...props }: AlertDialogPrimitive.Root.Props) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

function AlertDialogTrigger({ ...props }: AlertDialogPrimitive.Trigger.Props) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  );
}

function AlertDialogPortal({ ...props }: AlertDialogPrimitive.Portal.Props) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  );
}

function AlertDialogOverlay({
  className,
  ...props
}: AlertDialogPrimitive.Backdrop.Props) {
  return (
    <AlertDialogPrimitive.Backdrop
      data-slot="alert-dialog-overlay"
      // Also over another dialog, where Base UI leaves the backdrop out: the
      // question otherwise lies white on white on what it is about.
      forceRender
      className={cn(
        BACKDROP,
        // Transitions, not keyframes: a keyframe runs on a fixed timeline, so
        // cancelling the dialog mid-open restarts instead of reversing. Base
        // UI drives these with `data-starting-style` / `data-ending-style`.
        "fixed inset-0 isolate z-50 transition-opacity duration-200 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-150",
        className,
      )}
      {...props}
    />
  );
}

type AlertDialogTone = "default" | "destructive" | "warning";

/** The icon and its rings; the button's colour follows the same tone. */
const TONES: Record<AlertDialogTone, string> = {
  default: "text-foreground",
  destructive: "text-destructive",
  warning: "text-tone-amber",
};

/**
 * What the frame tells the parts inside it: the tone, and the phrase to type
 * with what is typed so far.
 */
const AlertDialogFrame = React.createContext<{
  tone: AlertDialogTone;
  phrase: string | undefined;
  typed: string;
  setTyped: (typed: string) => void;
}>({ tone: "default", phrase: undefined, typed: "", setTyped: () => {} });

/**
 * The one frame of every confirmation (FE-295), centred, top to bottom: the
 * icon with rings fading around it, the title as a question, what it does and
 * what cannot be undone, an optional phrase to type, two equal buttons.
 *
 * @param icon Says what the action does: its menu item's icon where it has one.
 * @param tone `destructive` when something is lost or stopped, `warning` for a
 *   notice with only OK.
 * @param phrase What must be typed, letter for letter, before the action can be
 *   pressed. An empty one keeps the action off.
 */
function AlertDialogContent({
  className,
  children,
  icon,
  tone = "default",
  phrase,
  ...props
}: Omit<AlertDialogPrimitive.Popup.Props, "ref"> & {
  icon: IconSvgElement;
  tone?: AlertDialogTone;
  phrase?: string;
}) {
  const popup = React.useRef<HTMLDivElement>(null);
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Popup
        ref={popup}
        data-slot="alert-dialog-content"
        data-tone={tone}
        // The field when there is one, else the safe button: never a link or
        // the action, whatever the dialog holds above them.
        initialFocus={() =>
          popup.current?.querySelector<HTMLElement>("input, textarea") ??
          popup.current?.querySelector<HTMLElement>(
            "[data-slot=alert-dialog-cancel]",
          ) ??
          true
        }
        className={cn(
          SOLID_SURFACE,
          // `scale` and `translate` are separate properties in Tailwind v4, so
          // scaling here does not disturb the -50%/-50% centring. Exit is
          // shorter than enter: attention is already moving on.
          "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xs -translate-x-1/2 -translate-y-1/2 grid-cols-[minmax(0,1fr)] gap-3 overflow-x-hidden overflow-y-auto p-4 text-center outline-none transition-[opacity,scale] duration-200 ease-out sm:max-w-sm data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 data-ending-style:duration-150",
          // Lists and code read from the left, also in a centred dialog.
          "[&_:is(ul,ol,pre)]:text-start",
          className,
        )}
        {...props}
      >
        <AlertDialogMedia icon={icon} tone={tone} />
        <AlertDialogFrameProvider tone={tone} phrase={phrase}>
          {children}
        </AlertDialogFrameProvider>
      </AlertDialogPrimitive.Popup>
    </AlertDialogPortal>
  );
}

/** Under the popup, which unmounts when closed: each opening types anew. */
function AlertDialogFrameProvider({
  tone,
  phrase,
  children,
}: {
  tone: AlertDialogTone;
  phrase: string | undefined;
  children: React.ReactNode;
}) {
  const [typed, setTyped] = React.useState("");
  const frame = React.useMemo(
    () => ({ tone, phrase, typed, setTyped }),
    [tone, phrase, typed],
  );
  return <AlertDialogFrame value={frame}>{children}</AlertDialogFrame>;
}

/** Radius and opacity of each ring, from the icon outwards. */
const RINGS = [
  [34, 0.28],
  [50, 0.18],
  [66, 0.12],
  [82, 0.08],
  [98, 0.05],
] as const;

/**
 * The icon in its tinted circle, and the rings around it. Decoration, so all
 * of it is hidden from a screen reader.
 *
 * NOTE: The drawing's top edge is the dialog's, which is what cuts the rings,
 * and its centre (120, 56) is the circle's. The mask ends it above the title.
 */
function AlertDialogMedia({
  icon,
  tone,
}: {
  icon: IconSvgElement;
  tone: AlertDialogTone;
}) {
  return (
    <div
      data-slot="alert-dialog-media"
      aria-hidden="true"
      className={cn(
        "mx-auto mt-5 mb-1 flex size-10 items-center justify-center rounded-full bg-current/10",
        TONES[tone],
      )}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 240 104"
        className={cn(
          "pointer-events-none absolute top-0 left-1/2 h-26 w-60 -translate-x-1/2 fill-none stroke-current mask-b-from-60%",
          // Black or white draws a stronger line than red at one opacity.
          tone === "default" && "opacity-60",
        )}
      >
        {RINGS.map(([radius, opacity]) => (
          <circle key={radius} cx={120} cy={56} r={radius} opacity={opacity} />
        ))}
      </svg>
      <HugeiconsIcon icon={icon} strokeWidth={1.8} className="size-5" />
    </div>
  );
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn("grid grid-cols-[minmax(0,1fr)] gap-1.5", className)}
      {...props}
    />
  );
}

/**
 * The buttons, in reading order: the safe one, the action, an alternative.
 * Two share a row at equal widths; when a label is too long for its half they
 * stack instead.
 */
function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { phrase } = React.use(AlertDialogFrame);
  return (
    <>
      {phrase !== undefined && <AlertDialogPhrase phrase={phrase} />}
      <div
        data-slot="alert-dialog-footer"
        className={cn("mt-1 flex flex-wrap gap-2", className)}
        {...props}
      />
    </>
  );
}

/** The field the phrase is typed into, for what is worth a second thought. */
function AlertDialogPhrase({ phrase }: { phrase: string }) {
  const { typed, setTyped } = React.use(AlertDialogFrame);
  const id = React.useId();
  return (
    <div
      data-slot="alert-dialog-phrase"
      className="grid gap-1.5 text-start text-xs/relaxed"
    >
      <label htmlFor={id} className="text-muted-foreground wrap-anywhere">
        Type{" "}
        <span className="font-mono font-semibold text-foreground">
          {phrase}
        </span>{" "}
        to confirm.
      </label>
      <Input
        id={id}
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        className="h-8"
      />
    </div>
  );
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        // Clamped: some titles quote a chat's title or a whole command.
        "line-clamp-3 font-heading text-base/snug font-medium text-balance wrap-anywhere",
        className,
      )}
      {...props}
    />
  );
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(
        "text-xs/relaxed text-balance wrap-anywhere text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** Half the row, more when its label needs it, all of it when alone. */
const FOOTER_BUTTON = "grow basis-[calc(50%-0.25rem)]";

/** What was asked for: solid red in a `destructive` dialog. */
function AlertDialogAction({
  className,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size">) {
  const { tone, phrase, typed } = React.use(AlertDialogFrame);
  const locked = phrase !== undefined && (phrase === "" || typed !== phrase);
  return (
    <Button
      data-slot="alert-dialog-action"
      size="lg"
      disabled={disabled || locked}
      className={cn(
        // `bg-clip-border`: the button's transparent border otherwise lets
        // the popup show through as a 1px ring around the fill.
        "bg-clip-border",
        tone === "destructive" &&
          "bg-destructive-solid text-white hover:bg-[color-mix(in_oklch,var(--destructive-solid),black_12%)] focus-visible:border-destructive focus-visible:ring-destructive/40",
        FOOTER_BUTTON,
        className,
      )}
      {...props}
    />
  );
}

/** A second way on, quieter than the action: a full row under the two. */
function AlertDialogAlternative({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button
      data-slot="alert-dialog-alternative"
      variant="outline"
      size="lg"
      className={cn("basis-full", className)}
      {...props}
    />
  );
}

/** The safe way out, which has the focus on open when there is no field. */
function AlertDialogCancel({
  className,
  ...props
}: AlertDialogPrimitive.Close.Props) {
  return (
    <AlertDialogPrimitive.Close
      data-slot="alert-dialog-cancel"
      className={cn(FOOTER_BUTTON, className)}
      render={<Button variant="outline" size="lg" />}
      {...props}
    />
  );
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogAlternative,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
};
