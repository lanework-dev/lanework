import { Folder01Icon } from "@hugeicons/core-free-icons";
import { Outlet, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { InstructionsMessage } from "#/components/shared/instructions/instructions-message";
import { SplitSkeleton } from "#/components/shared/loading/skeletons";
import { EmptyActionLink } from "#/components/shared/navigation/empty-action-link";
import { ListDetail } from "#/components/shared/navigation/list-detail";
import {
  ProjectBar,
  ProjectPicker,
  useSettingsList,
  useSettingsProject,
} from "#/components/shared/settings/project-picker";
import { useListDetail } from "#/hooks/use-list-detail";
import { useInstructions, useInstructionsWatch } from "#/stores/instructions";
import { InstructionsList } from "./instructions-list";

/** A message under the project bar, so another project stays a click away. */
function Framed({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ProjectBar
        title="Instructions"
        slug={slug}
        to="/settings/instructions"
      />
      {children}
    </div>
  );
}

/**
 * Settings › Instructions: the CLAUDE.md and AGENTS.md files each agent reads
 * for a project, beside the one open. Read-only.
 *
 * - The open file is in the URL (`instructions/$id`), as a memory is in
 *   Memory's: Back returns to the previous one, and an `@import` inside a
 *   file is a link to a route. The project rides along as `?project=`.
 * - Listed only while the screen is open: finding the files walks the folder
 *   and its parents, which no badge is worth.
 */
export function InstructionsLayout() {
  const slug = useSettingsProject();
  useInstructionsWatch(slug);
  const list = useInstructions((state) =>
    state.slug === slug ? state.list : null,
  );
  const error = useInstructions((state) =>
    state.slug === slug ? state.error : null,
  );
  const { id, agent } = useParams({ strict: false });
  const control = useListDetail({
    id: "lanework:instructions",
    size: "320px",
    open: id ?? agent ?? null,
    back: "Back to the instructions",
    onBack: useSettingsList("/settings/instructions"),
  });

  if (!slug)
    return (
      <Framed slug={slug}>
        <InstructionsMessage
          title="No project picked"
          description="Pick a project above to see what its agents are told."
        />
      </Framed>
    );
  if (!list)
    return error ? (
      <Framed slug={slug}>
        <InstructionsMessage
          alert
          title="The instructions could not be read"
          description={error}
        />
      </Framed>
    ) : (
      <SplitSkeleton label="Reading instructions" side="sidebar" stacks />
    );
  if (!list.folder)
    return (
      <Framed slug={slug}>
        <InstructionsMessage
          title="No folder linked"
          description="Link this project to a folder on this machine to see what its agents are told."
        >
          <EmptyActionLink
            to="/settings/projects/$slug"
            params={{ slug }}
            icon={Folder01Icon}
          >
            Open Projects
          </EmptyActionLink>
        </InstructionsMessage>
      </Framed>
    );
  if (!list.claude.length && !list.codex.length && !list.nested.length)
    return (
      <Framed slug={slug}>
        <InstructionsMessage
          title="No instructions yet"
          description="Neither Claude Code nor Codex has a CLAUDE.md or AGENTS.md to read for this project. They show up here as soon as one is written."
        />
      </Framed>
    );

  return (
    <ListDetail
      control={control}
      handle="Resize instructions list"
      windowRow={false}
      list={
        <aside
          aria-label="Instructions"
          className="bg-sidebar flex h-full min-h-0 flex-col"
        >
          <header className="window-drag-region border-sidebar-border flex h-11 shrink-0 items-center gap-2 border-b ps-3 pe-2">
            <h2 className="text-[length:calc(13px*var(--lw-font-scale,1))] font-medium">
              Instructions
            </h2>
            <div className="ml-auto min-w-0">
              <ProjectPicker slug={slug} to="/settings/instructions" />
            </div>
          </header>
          <InstructionsList slug={slug} list={list} />
        </aside>
      }
      detail={
        <div className="flex h-full min-h-0">
          <Outlet />
        </div>
      }
    />
  );
}
