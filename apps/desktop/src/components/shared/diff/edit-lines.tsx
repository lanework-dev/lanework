import { FileDiff } from "@pierre/diffs/react";
import { useMemo } from "react";
import { CODE_THEME } from "#/components/shared/common/code-theme";
import { useBroadcast } from "#/hooks/use-broadcast";
import { useDark } from "#/hooks/use-dark";
import { cn } from "#/lib/utils";
import { parsePatch } from "./patch-view.lines";

/** One file's changed lines, in a box that scrolls on its own. */
export function EditLines({
  patch,
  numbered,
  label,
  className,
}: {
  /** One file's unified patch. */
  patch: string;
  /** Whether its line numbers are the file's. */
  numbered: boolean;
  label: string;
  className?: string;
}) {
  const dark = useDark();
  const { maskText } = useBroadcast();
  const [parsed] = useMemo(
    () => parsePatch(maskText(patch)),
    [patch, maskText],
  );
  const options = useMemo(
    () => ({
      theme: CODE_THEME,
      themeType: dark ? ("dark" as const) : ("light" as const),
      diffStyle: "unified" as const,
      overflow: "scroll" as const,
      disableFileHeader: true,
      // An edit known only by its pieces has no numbers to say.
      disableLineNumbers: !numbered,
      hunkSeparators: numbered
        ? ("line-info-basic" as const)
        : ("simple" as const),
      // NOTE: As `PatchView`: the CSP blocks the wasm highlighter.
      preferredHighlighter: "shiki-js" as const,
    }),
    [dark, numbered],
  );
  if (!parsed) return null;
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box the keyboard must reach.
      tabIndex={0}
      className={cn(
        "border-border focus-visible:ring-accent-brand max-h-96 min-w-0 overflow-auto rounded-lg border outline-none focus-visible:ring-2",
        className,
      )}
    >
      <FileDiff fileDiff={parsed} options={options} />
    </section>
  );
}
