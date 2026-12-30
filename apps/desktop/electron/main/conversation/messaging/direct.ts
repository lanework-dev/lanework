// Claude's own message to another session (`SendMessage`), which goes straight
// to that session's socket and never through the gateway: a conductor of a
// project the user turned off (FE-301) may not send one to another project's
// session, nor may one be sent to it. Pure: main passes who runs where.
//
// NOTE: Only an address that names a process Lanework runs is judged. A
// sub-agent's id, a name, and a session Lanework does not run cannot be placed
// in a project, and are let through rather than guessed at.
import type { ProjectRef } from "../../../../shared/conductor-sessions";
import type { MessagingPolicy } from "./policy";

/** `uds:/tmp/cc-socks/<pid>.sock`, a session's address, by its process. */
const SOCKET = /^uds:.*\/(\d+)\.sock$/;

export interface DirectDeps {
  policy: Pick<MessagingPolicy, "isOn" | "offReason">;
  /** The project whose conversation process `pid` runs, by its key. */
  projectOf: (pid: number) => string | null;
  /** `projects`, by their keys, as the sender may name them. */
  named: (projects: string[]) => Promise<ProjectRef[]>;
}

/**
 * Why a conductor of `project` may not run `tool` with `input`, or null: only
 * a `SendMessage` between two projects, one of them turned off, is refused.
 * Answers at once for all else, so no other tool waits.
 */
export function directDenied(
  deps: DirectDeps,
  project: string,
  tool: string,
  input: unknown,
): Promise<string | null> | null {
  if (tool !== "SendMessage") return null;
  const to = (input as { to?: unknown } | null | undefined)?.to;
  const pid = typeof to === "string" ? SOCKET.exec(to.trim())?.[1] : undefined;
  const other = pid ? deps.projectOf(Number(pid)) : null;
  if (other === null || other === project) return null;
  if (deps.policy.isOn(project) && deps.policy.isOn(other)) return null;
  return deps
    .named([project, other])
    .then((projects) => deps.policy.offReason(...projects));
}
