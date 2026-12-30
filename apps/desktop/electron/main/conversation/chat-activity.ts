// What every running turn does now (FE-299): a file it reads, a command it
// runs, and its sub-agents, for the rows that list running agents.
//
// Told, never asked: kept from the events the engines emit anyway, and gone
// when the turn ends. No transcript is read and nothing is polled. An event
// only keeps a reference; the words are made when a window that follows is
// told, at most once every CHAT_ACTIVITY_MS.
//
// Nothing here imports Electron.
import { basename } from "node:path";
import { commandProgram, commandText } from "../../../shared/command-label";
import {
  type AgentStep,
  CHAT_ACTIVITY_MS,
  type ChatActivity,
  type ChatActivityChange,
  type ConversationEvent,
  STEP_DETAIL_MAX,
  type SubagentActivity,
  type ToolCall,
} from "../../../shared/conversation";
import { isClaudeSubagentId } from "../../../shared/terminal";
import { buildTurns } from "./transcript";

type Json = Record<string, unknown>;

/** The call a step is worded from: one of a turn's, or an engine's own item. */
type Call = Pick<ToolCall, "tool" | "kind" | "summary" | "input" | "filePath">;

const THINKING: AgentStep = { kind: "thinking", tool: null, detail: "" };
const WRITING: AgentStep = { kind: "writing", tool: null, detail: "" };
const COMPACTING: AgentStep = { kind: "compacting", tool: null, detail: "" };

const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** `text` as one line, no longer than a row can use. */
function cut(text: string): string {
  const flat = text
    .slice(0, STEP_DETAIL_MAX * 8)
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > STEP_DETAIL_MAX
    ? `${flat.slice(0, STEP_DETAIL_MAX - 1).trimEnd()}…`
    : flat;
}

/** A call's input as fields; `{}` for plain text or one cut short. */
function fields(input: string): Json {
  if (!input.startsWith("{")) return {};
  try {
    return record(JSON.parse(input));
  } catch {
    return {};
  }
}

/** The file a path names, never its folders. */
const fileName = (path: string) => basename(path.replaceAll("\\", "/"));

/**
 * A command's first words: from the program on, past `cd x &&` and the
 * shell's own wrapper, its absolute paths down to their last part.
 */
function commandWords(command: string): string {
  const text = commandText(command);
  const program = commandProgram(command);
  const at = program ? text.indexOf(program) : -1;
  return cut(
    (at > 0 ? text.slice(at) : text)
      .slice(0, STEP_DETAIL_MAX * 8)
      .replace(/(^|[\s='"])(?:~|\/)[^\s'"]*\/([^\s/'"]+)/g, "$1$2"),
  );
}

/** What a running call is, as a row words it. */
export function stepOf(call: Call): AgentStep {
  const { kind, tool } = call;
  const step = (detail: string): AgentStep => ({ kind, tool, detail });
  switch (kind) {
    case "read":
    case "edit":
      return step(call.filePath ? cut(fileName(call.filePath)) : "");
    case "command": {
      const input = fields(call.input);
      return step(
        // "Run the tests" is told as "Running the tests".
        cut(str(input.description).replace(/^run(ning)? /i, "")) ||
          commandWords(str(input.command) || call.summary),
      );
    }
    case "search": {
      const input = fields(call.input);
      return step(cut(str(input.pattern) || str(input.query) || call.summary));
    }
    case "agent":
      return step(cut(call.summary));
    default:
      return step("");
  }
}

/** What a Codex app-server item does; null for one that is no step. */
export function codexItemStep(item: Json): AgentStep | null {
  const call = (
    kind: Call["kind"],
    tool: string,
    summary = "",
    filePath: string | null = null,
  ) => stepOf({ kind, tool, summary, input: "", filePath });
  switch (item.type) {
    case "commandExecution":
      return call("command", "exec_command", str(item.command));
    case "fileChange": {
      const first = Array.isArray(item.changes) ? record(item.changes[0]) : {};
      return call("edit", "apply_patch", "", str(first.path) || null);
    }
    case "mcpToolCall":
      return call("mcp", `mcp__${str(item.server)}__${str(item.tool)}`);
    case "webSearch":
      return call("search", "web_search", str(item.query));
    case "imageView":
      return call("read", "view_image", "", str(item.path) || null);
    case "collabAgentToolCall":
      return call("agent", str(item.tool) || "Agent");
    case "contextCompaction":
      return COMPACTING;
    default:
      return null;
  }
}

/** The tool calls a Claude stream line holds, read as the chat reads them. */
function callsOf(line: Json): ToolCall[] {
  const turn = buildTurns([line], "").at(-1);
  return turn?.role === "assistant"
    ? turn.blocks.flatMap((block) =>
        block.type === "tools" ? block.calls : [],
      )
    : [];
}

interface Sub {
  id: string;
  agent: string | null;
  title: string;
  type: string | null;
  since: number;
  /** Its call was answered and it runs on: only its own notice ends it. */
  background: boolean;
  /** Its unanswered calls by id, each with the line that made it. */
  calls: Map<string, Json>;
  /** The tool its last progress notice named, when no line did. */
  lastTool: string | null;
  /** The stream said something of it, so its silence means thinking. */
  heard: boolean;
}

interface Live {
  project: string;
  conversation: string;
  since: number;
  writing: boolean;
  compacting: boolean;
  /** The newest call not answered yet. */
  call: ToolCall | null;
  /** Codex's open items, which no `turn` event tells. */
  items: Map<string, AgentStep>;
  subs: Map<string, Sub>;
}

function subStep(sub: Sub): AgentStep | null {
  const [id, line] = [...sub.calls].at(-1) ?? [];
  if (line) {
    const call = callsOf(line).find((entry) => entry.id === id);
    return call ? stepOf(call) : THINKING;
  }
  if (sub.lastTool) {
    const [call] = callsOf({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "last", name: sub.lastTool, input: {} },
        ],
      },
    });
    if (call) return { ...stepOf(call), detail: "" };
  }
  return sub.heard ? THINKING : null;
}

function stepNow(live: Live): AgentStep {
  if (live.compacting) return COMPACTING;
  const item = [...live.items.values()].at(-1);
  if (item) return item;
  if (live.call) return stepOf(live.call);
  return live.writing ? WRITING : THINKING;
}

export interface ChatActivityDeps<Follower> {
  /** The thread a native session belongs to, as the page names it. */
  headOf: (conversation: string) => string;
  send: (to: Follower, change: ChatActivityChange) => void;
  now?: () => number;
}

export function createChatActivity<Follower>(deps: ChatActivityDeps<Follower>) {
  const now = deps.now ?? Date.now;
  /** The running turns, by project and native session. */
  const running = new Map<string, Live>();
  const followers = new Set<Follower>();
  /** What the followers were last told of each thread, as sent. */
  const told = new Map<string, string>();
  /** The threads that changed since. */
  const dirty = new Map<string, { project: string; conversation: string }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sentAt = Number.NEGATIVE_INFINITY;

  const keyOf = (project: string, conversation: string) =>
    `${project}\0${conversation}`;

  const shown = (live: Live): ChatActivity => ({
    project: live.project,
    conversation: deps.headOf(live.conversation),
    since: live.since,
    step: stepNow(live),
    subagents: [...live.subs.values()].map(
      (sub): SubagentActivity => ({
        id: sub.id,
        agent: sub.agent,
        title: sub.title,
        type: sub.type,
        since: sub.since,
        step: subStep(sub),
      }),
    ),
  });

  /** Every running thread as it stands, by its head's key. */
  const snapshot = () => {
    const out = new Map<string, ChatActivity>();
    for (const live of running.values()) {
      const activity = shown(live);
      out.set(keyOf(activity.project, activity.conversation), activity);
    }
    return out;
  };

  const flush = () => {
    timer = null;
    sentAt = now();
    const changed: ChatActivity[] = [];
    const ended: ChatActivityChange["ended"] = [];
    // Two sessions of one thread overlap while it is handed on: the newer
    // one, which came last, is the thread's.
    const heads = new Map<string, Live>();
    for (const live of running.values())
      heads.set(keyOf(live.project, deps.headOf(live.conversation)), live);
    for (const { project, conversation } of dirty.values()) {
      const head = deps.headOf(conversation);
      const key = keyOf(project, head);
      const live = heads.get(key);
      if (!live) {
        if (told.delete(key)) ended.push({ project, conversation: head });
        continue;
      }
      const activity = shown(live);
      const said = JSON.stringify(activity);
      if (told.get(key) === said) continue;
      told.set(key, said);
      changed.push(activity);
    }
    dirty.clear();
    if (!changed.length && !ended.length) return;
    for (const follower of followers) deps.send(follower, { changed, ended });
  };

  /** Tell the followers of `live` soon; nothing at all with none. */
  const touch = ({ project, conversation }: Live) => {
    if (!followers.size) return;
    dirty.set(keyOf(project, conversation), { project, conversation });
    timer ??= setTimeout(flush, Math.max(0, sentAt + CHAT_ACTIVITY_MS - now()));
  };

  const liveOf = (project: string, conversation: string) =>
    running.get(keyOf(project, conversation));

  /** Take in a running turn's newest calls: what runs, and its sub-agents. */
  const takeCalls = (live: Live, calls: readonly ToolCall[]) => {
    live.writing = false;
    live.call = null;
    const waited = new Set<string>();
    for (const call of calls) {
      if (call.output !== null) {
        const sub = live.subs.get(call.id);
        if (sub && /^Async agent launched/.test(call.output))
          sub.background = true;
        continue;
      }
      live.call = call;
      if (call.kind !== "agent") continue;
      waited.add(call.id);
      if (live.subs.has(call.id)) continue;
      const input = fields(call.input);
      live.subs.set(call.id, {
        id: call.id,
        agent: isClaudeSubagentId(call.subagent) ? call.subagent : null,
        title: cut(call.summary) || "Sub-agent",
        type: cut(str(input.subagent_type)) || null,
        since: (call.startedAt && Date.parse(call.startedAt)) || now(),
        background: false,
        calls: new Map(),
        lastTool: null,
        heard: false,
      });
    }
    for (const [id, sub] of live.subs)
      if (!sub.background && !waited.has(id)) live.subs.delete(id);
  };

  return {
    /** An engine's event, as every listener in main hears it. */
    onEvent(event: ConversationEvent): void {
      const { project, conversation } = event;
      const key = keyOf(project, conversation);
      let live = running.get(key);
      switch (event.type) {
        case "state": {
          const { engine } = event;
          if (engine.state !== "running" && engine.state !== "starting") {
            if (live && running.delete(key)) touch(live);
            return;
          }
          const compacting = "compacting" in engine && !!engine.compacting;
          if (live?.compacting === compacting) return;
          live ??= {
            project,
            conversation,
            since: now(),
            writing: false,
            compacting,
            call: null,
            items: new Map(),
            subs: new Map(),
          };
          live.compacting = compacting;
          running.set(key, live);
          touch(live);
          return;
        }
        case "delta":
          // Text streams in many pieces: only the first says something new.
          if (!live || live.writing) return;
          live.writing = true;
          live.call = null;
          touch(live);
          return;
        case "turn": {
          if (!live) return;
          const last =
            event.turn.role === "assistant" ? event.turn.blocks.at(-1) : null;
          takeCalls(live, last?.type === "tools" ? last.calls : []);
          touch(live);
          return;
        }
        default:
          return;
      }
    },

    /** A Codex item started, or was completed. */
    item(project: string, conversation: string, item: Json, done: boolean) {
      const live = liveOf(project, conversation);
      const id = str(item.id);
      if (!live || !id) return;
      live.writing = false;
      if (done) live.items.delete(id);
      else {
        const step = codexItemStep(item);
        if (step) live.items.set(id, step);
      }
      touch(live);
    },

    /**
     * A line of Claude's stream that is a sub-agent's own, or a notice of
     * one: neither is in the turn the page gets.
     */
    aside(project: string, conversation: string, line: Json): void {
      const live = liveOf(project, conversation);
      if (!live?.subs.size) return;
      const sub = live.subs.get(
        str(line.parent_tool_use_id) || str(line.tool_use_id),
      );
      if (line.type === "system") {
        const task = str(line.task_id);
        const known =
          sub ?? [...live.subs.values()].find((entry) => entry.agent === task);
        if (!known) return;
        if (isClaudeSubagentId(task)) known.agent = task;
        if (line.subtype === "task_progress") {
          known.lastTool = str(line.last_tool_name) || null;
          known.heard = true;
        } else if (line.subtype === "task_notification")
          live.subs.delete(known.id);
        touch(live);
        return;
      }
      if (!sub) return;
      sub.heard = true;
      sub.lastTool = null;
      const content = record(line.message).content;
      for (const part of Array.isArray(content) ? (content as Json[]) : []) {
        if (part?.type === "tool_use" && typeof part.id === "string")
          sub.calls.set(part.id, line);
        else if (part?.type === "tool_result")
          sub.calls.delete(str(part.tool_use_id));
      }
      touch(live);
    },

    /** Tell `follower` of every change from now on; answers what runs. */
    follow(follower: Follower): ChatActivity[] {
      // What the others are still owed goes first: `told` is all of them's.
      if (timer) {
        clearTimeout(timer);
        flush();
      }
      followers.add(follower);
      const all = snapshot();
      for (const [key, activity] of all)
        told.set(key, JSON.stringify(activity));
      return [...all.values()];
    },

    unfollow(follower: Follower): void {
      followers.delete(follower);
      if (followers.size) return;
      if (timer) clearTimeout(timer);
      timer = null;
      dirty.clear();
      told.clear();
    },
  };
}

export type ChatActivityLedger = ReturnType<typeof createChatActivity>;
