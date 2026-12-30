// Where Claude Code keeps a project's memory on this machine, for the Memory
// screen's list and for the comparison of a new rule with it (PD-14).
import { join } from "node:path";
import { terminalFolder } from "../projects/session";
import { agentHomeDir } from "../test-seams";
import { memoryDir } from "./read";

/**
 * Claude Code's own home, where its `projects/` are.
 *
 * `$CLAUDE_CONFIG_DIR`, as Claude reads it, or `~/.claude`. In a dev build
 * that is under the test's fake home.
 */
function claudeHome(): string {
  if (process.env.CLAUDE_CONFIG_DIR) return process.env.CLAUDE_CONFIG_DIR;
  return join(agentHomeDir(), ".claude");
}

/** The project's folder here and its memory folder. Nulls without a folder. */
export async function resolveDir(
  project: string,
): Promise<{ folder: string | null; dir: string | null }> {
  const folder = await terminalFolder(project);
  return folder
    ? { folder, dir: await memoryDir(claudeHome(), folder) }
    : { folder: null, dir: null };
}
