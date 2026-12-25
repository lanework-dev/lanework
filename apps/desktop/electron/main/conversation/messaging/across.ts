// Messages between two projects (BE-73): which other projects a conversation
// may name, and what it learns of one. Pure: main passes the account's
// projects and the other project's rows.
//
// NOTE: What leaves here reaches an agent working in a project the user may
// keep apart from this one. Each answer is built field by field, never by
// spreading a row, so a new field of a row never crosses by itself.

import { conductorRole } from "../../../../shared/assistant";
import type {
  ProjectRef,
  ReachableElsewhere,
} from "../../../../shared/conductor-sessions";
import type { TeamLead } from "../../../../shared/orchestration";
import type { Project } from "../../../../shared/projects";
import { MessagingError } from "./gateway";

type Listed = Pick<Project, "id" | "slug" | "name">;

/** The key the app files a project's conversations under. */
const keyOf = (project: Listed): string => project.id ?? project.slug;

/**
 * Only a conductor's own conversation (the Assistant's included) reaches
 * another project.
 *
 * @throws {MessagingError} For any other conversation.
 */
export function assertMayCross(
  conductor: string | null,
): asserts conductor is string {
  if (conductor === null)
    throw new MessagingError(
      "Only the Assistant or a conductor may reach another project (project). Leave project out, or ask your conductor or the user.",
    );
}

/**
 * The caller's own project, and the others that `reaches` accepts, as an
 * agent may name them.
 *
 * @param own - The caller's project: its key, or its slug.
 * @param reaches - Whether a project, by its key, has a conductor to message.
 * @throws {MessagingError} When the caller's project is not one of them: the
 *   user could not be told where the message comes from.
 */
export async function projectsAround(
  projects: readonly Listed[],
  own: string,
  reaches: (key: string) => boolean | Promise<boolean>,
): Promise<{ own: ProjectRef; others: ProjectRef[] }> {
  const mine =
    projects.find((project) => keyOf(project) === own) ??
    projects.find((project) => project.slug === own);
  if (!mine)
    throw new MessagingError(
      "This project is not in the user's list now, so it cannot reach another one.",
    );
  const others: ProjectRef[] = [];
  for (const project of projects) {
    const id = keyOf(project);
    if (project === mine || others.some((other) => other.id === id)) continue;
    if (await reaches(id)) others.push({ id, name: project.name });
  }
  return { own: { id: keyOf(mine), name: mine.name }, others };
}

/**
 * The project `id` names among `others`.
 *
 * @throws {MessagingError} When it names none: the same answer for a project
 *   that does not exist and for one with no conductor to message.
 */
export function namedProject(
  others: readonly ProjectRef[],
  id: string,
): ProjectRef {
  const found = others.find((project) => project.id === id);
  if (!found)
    throw new MessagingError(
      `"${id}" is no other project with a conductor to message. Call conversations.list with "project":"all" for their ids.`,
    );
  return found;
}

/** What the sender learns of one conductor conversation, and no more. */
export function elsewhereRow(
  conversation: string,
  lead: Pick<TeamLead, "name" | "instructions">,
  status: ReachableElsewhere["status"],
): ReachableElsewhere {
  return {
    to: conversation,
    name: lead.name,
    role: conductorRole(lead),
    status,
  };
}
