import type { TerminalKind } from "#/../shared/terminal";

/** What each kind is called, and what an agent tab is named after. */
export const TERMINAL_KIND_LABELS: Record<TerminalKind, string> = {
  shell: "Terminal",
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};
