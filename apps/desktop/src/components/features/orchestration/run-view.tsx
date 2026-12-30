import { Alert02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect } from "react";
import { FileOpenerProvider } from "#/components/shared/conversation/file-opener";
import { ListSkeleton } from "#/components/shared/loading/skeletons";
import { RunPanel } from "#/components/shared/orchestration/embedded-run";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import { useProjectKey } from "#/hooks/use-project-key";
import { runTabKey, useSidePane } from "#/stores/side-pane";
import { useRun } from "./run-view.data";

/**
 * A conductor's run in a tab of the side pane beside its chat (FE-310): its
 * workers, and where it stands in the bar at its foot, as a shell task's or
 * a sub-agent's. Everything the run's card in the chat does, it does.
 */
export function RunView({
  slug,
  id,
  title,
}: {
  slug: string;
  id: string;
  /** Its proposal's title; null for a run no proposal points to. */
  title: string | null;
}) {
  const project = useProjectKey(slug);
  const { run, error, put } = useRun(project, id);
  const read = run !== undefined;
  const working = run?.status === "active";
  useEffect(() => {
    if (read)
      useSidePane.getState().setRunWorking(runTabKey(slug, id), working);
  }, [read, working, slug, id]);

  if (run && project)
    return (
      // Its file badges open and reveal as the chat's do.
      <FileOpenerProvider slug={slug} project={project} conversation={run.lead}>
        <RunPanel
          pane
          slug={slug}
          project={project}
          run={run}
          title={title}
          // Never the focus's target: the timeline's card is.
          focusKey={null}
          onRun={put}
        />
      </FileOpenerProvider>
    );
  return (
    <section
      aria-label={`Orchestration run: ${title ?? "Run"}`}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      {run === null || error ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HugeiconsIcon icon={Alert02Icon} strokeWidth={1.8} />
            </EmptyMedia>
            <EmptyTitle>
              {error ? "Could not open this run" : "This run is gone"}
            </EmptyTitle>
            <EmptyDescription>
              {error ?? "Lanework no longer has it in this project."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ListSkeleton label="Reading the run" rows={3} className="p-3" />
      )}
    </section>
  );
}
