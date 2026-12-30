// How an engine gets the rules its conversation is given (PD-14). Its text
// goes with the process's other start-up instructions (`joinHints`): the
// system prompt for Claude and Antigravity, developer instructions for Codex,
// a session instruction for OpenCode.
//
// NOTE: Not a user turn. Those instructions are outside the history a CLI
// summarises, so a compaction cannot take the rules away and nothing has to
// be sent again after one, unlike a conductor's rules, which live in a user
// turn (`compactedSinceRules`). They sit in the cached prefix, so the text
// of a conversation is decided once and read back at every later process.
import type { ConversationAgent } from "../../../shared/conversation";

export interface StandingRules {
  /**
   * The text for one process of a conversation, or null for none.
   *
   * - A conversation that has a text gets the same bytes again.
   * - One that started without (before the rules, or with none) stays
   *   without: its prefix never changes.
   * - A new one (`fresh`) gets the list as it is now, kept at once when it
   *   already has its id; else the engine calls `keep` once it is named.
   *
   * Never throws: a list that cannot be read gives null.
   */
  textFor: (input: {
    project: string;
    agent: ConversationAgent;
    /** Null until the CLI names it. */
    conversation: string | null;
    fresh: boolean;
    /** Whether its process has the `rules_read` tool. */
    reads: boolean;
  }) => Promise<string | null>;
  /** Keep the text a newly named conversation was started with. */
  keep: (conversation: string, text: string) => void;
}
