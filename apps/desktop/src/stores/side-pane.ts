import { create } from "zustand";
import type { BrowserFile } from "#/../shared/browser";
import type { ConversationAgent, PeerTurn } from "#/../shared/conversation";
import type { BackgroundTask } from "#/../shared/terminal";
import { readStored, writeStored } from "#/lib/stored";

/** A linked folder past the primary: its index, and where it is. */
export interface LinkedFolder {
  index: number;
  path: string;
}

export type SidePaneItem =
  | {
      kind: "subagent";
      slug: string;
      conversation: string;
      sub: string;
      agent?: ConversationAgent;
      run?: string | null;
      /** As its transcript was last read; the rail's listing is newer. */
      working?: boolean;
      title?: string;
    }
  | {
      /** A background shell, monitor or workflow of a conversation (FE-294). */
      kind: "task";
      slug: string;
      conversation: string;
      /** As it was last read: the tab's name and mark, and its first frame. */
      task: BackgroundTask;
      title?: string;
    }
  | {
      /** A run a conductor's chat started, by id (FE-310). */
      kind: "run";
      slug: string;
      id: string;
      /** As it was last read: it is active, for the tab's mark. */
      working?: boolean;
      /** Its proposal's; a run no proposal points to has none. */
      title?: string;
    }
  | {
      kind: "conversation";
      slug: string;
      id: string;
      title?: string;
    }
  | {
      kind: "side-chat";
      slug: string;
      id: string;
      title?: string;
    }
  | {
      /** Messages of a sender with no conversation to open, as clicked. */
      kind: "reports";
      slug: string;
      conductor: string;
      turns: PeerTurn[];
      title?: string;
    }
  | {
      kind: "launcher";
      slug: string;
      id: string;
      title?: string;
    }
  | {
      kind: "changes";
      slug: string;
      title?: string;
    }
  | {
      kind: "terminal";
      slug: string;
      sessionId: string;
      title?: string;
    }
  | {
      kind: "files";
      slug: string;
      title?: string;
    }
  | {
      /** One file alone, without the tree; each file has its own tab. */
      kind: "file";
      slug: string;
      path: string;
      /** The linked folder it is in, past the primary. */
      folder?: LinkedFolder;
      title?: string;
    }
  | {
      /**
       * A file of a conversation's own worktree, read only (FE-257/D4a).
       * `seq` moves on each open, so the same file again scrolls again.
       */
      kind: "session-file";
      slug: string;
      conversation: string;
      path: string;
      line?: number;
      seq: number;
      title?: string;
    }
  | {
      /**
       * A web page (FE-286). `url` is what it opens with, null until there is
       * one; where the page is now is in `stores/browser.ts`.
       */
      kind: "browser";
      slug: string;
      id: string;
      url: string | null;
      /**
       * The project's file it opens with instead (FE-290), its `url` then
       * blank. Never the address main serves it at, which ends with the app.
       */
      file?: BrowserFile | null;
      title?: string;
    };

export type SidePaneTab = SidePaneItem & { key: string };
export type SidePaneSubagentTab = Extract<SidePaneTab, { kind: "subagent" }>;
export type SidePaneTaskTab = Extract<SidePaneTab, { kind: "task" }>;
export type SidePaneRunTab = Extract<SidePaneTab, { kind: "run" }>;
export type SidePaneFileTab = Extract<SidePaneTab, { kind: "file" }>;
export type SidePaneBrowserTab = Extract<SidePaneTab, { kind: "browser" }>;

export function subagentTabKey(
  slug: string,
  conversation: string,
  sub: string,
): string {
  return `sub:${slug}:${conversation}:${sub}`;
}

export function taskTabKey(
  slug: string,
  conversation: string,
  task: string,
): string {
  return `task:${slug}:${conversation}:${task}`;
}

export function runTabKey(slug: string, id: string): string {
  return `run:${slug}:${id}`;
}

export function conversationTabKey(slug: string, id: string): string {
  return `conv:${slug}:${id}`;
}

export function sideChatTabKey(slug: string, id: string): string {
  return `side-chat:${slug}:${id}`;
}

export function launcherTabKey(slug: string, id: string): string {
  return `launcher:${slug}:${id}`;
}

export function changesTabKey(slug: string): string {
  return `changes:${slug}`;
}

export function terminalTabKey(slug: string, sessionId: string): string {
  return `terminal:${slug}:${sessionId}`;
}

export function filesTabKey(slug: string): string {
  return `files:${slug}`;
}

export function reportsTabKey(slug: string, conductor: string): string {
  return `reports:${slug}:${conductor}`;
}

export function fileTabKey(
  slug: string,
  path: string,
  folder?: LinkedFolder,
): string {
  return `file:${slug}#${folder?.index ?? 0}:${path}`;
}

export function sessionFileTabKey(
  slug: string,
  conversation: string,
  path: string,
): string {
  return `session-file:${slug}:${conversation}:${path}`;
}

export function browserTabKey(slug: string, id: string): string {
  return `browser:${slug}:${id}`;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function upsertTab(
  tabs: SidePaneTab[],
  nextTab: SidePaneTab,
  replaceKey?: string,
): SidePaneTab[] {
  const alreadyExists = tabs.some((tab) => tab.key === nextTab.key);
  if (replaceKey && tabs.some((tab) => tab.key === replaceKey)) {
    if (alreadyExists) {
      return tabs.filter((tab) => tab.key !== replaceKey);
    }
    return tabs.map((tab) => (tab.key === replaceKey ? nextTab : tab));
  }
  return alreadyExists ? tabs : [...tabs, nextTab];
}

const WIDTH_KEY = "lanework:side-pane-width";
const DEFAULT_WIDTH = 40;
const MIN_WIDTH = 20;
const MAX_WIDTH = 70;

function readWidth(): number {
  const saved = Number(readStored(WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
    return saved;
  }
  return DEFAULT_WIDTH;
}

interface SidePaneSnapshot {
  open: boolean;
  tabs: SidePaneTab[];
  activeId: string | null;
}

/** The panel off the screen; its tabs are the caller's to keep or drop. */
const SHUT = { open: false, expanded: false } as const;

function terminalTab(slug: string, sessionId: string): SidePaneTab {
  return {
    kind: "terminal",
    slug,
    sessionId,
    title: "Terminal",
    key: terminalTabKey(slug, sessionId),
  };
}

/**
 * The projects whose panel showed terminals when the window last reloaded,
 * and the shell each had in front (null: another kind of tab).
 *
 * In `sessionStorage`: a reload keeps the shells, a restart ends them.
 */
const RELOAD_KEY = "lanework:side-pane-terminals";

function readReload(): Record<string, string | null> {
  try {
    const saved: unknown = JSON.parse(
      globalThis.sessionStorage.getItem(RELOAD_KEY) ?? "{}",
    );
    return typeof saved === "object" && saved !== null
      ? (saved as Record<string, string | null>)
      : {};
  } catch {
    return {};
  }
}

function saveReload(state: SidePaneState): void {
  const panes = { ...state.byProject };
  // The snapshot of the project on screen is older than the state itself.
  if (state.slug) panes[state.slug] = state;
  // A project not opened since the last reload still waits for its tabs.
  const showing = { ...reloaded };
  for (const [slug, pane] of Object.entries(panes)) {
    if (!pane?.open || !pane.tabs.some((tab) => tab.kind === "terminal"))
      continue;
    const active = pane.tabs.find((tab) => tab.key === pane.activeId);
    showing[slug] = active?.kind === "terminal" ? active.sessionId : null;
  }
  try {
    globalThis.sessionStorage.setItem(RELOAD_KEY, JSON.stringify(showing));
  } catch {
    // Storage unavailable: the tabs come back, in a closed panel.
  }
}

/** Read once per load; an entry goes once its project's tabs are back. */
const reloaded = readReload();

interface SidePaneState {
  slug: string | null;
  byProject: Record<string, SidePaneSnapshot | undefined>;
  open: boolean;
  tabs: SidePaneTab[];
  activeId: string | null;
  width: number;
  /** It covers the page beside the rail, until the page is asked for again. */
  expanded: boolean;
  setProject: (slug: string | null) => void;
  /**
   * One tab for each of `slug`'s shells, as the host lists them: a missing one
   * is added, one whose shell is gone goes. It opens nothing, but for a panel
   * that a reload closed.
   */
  syncTerminals: (slug: string, sessionIds: readonly string[]) => void;
  setWidth: (width: number) => void;
  setExpanded: (expanded: boolean) => void;
  togglePane: () => void;
  openPane: () => void;
  openSubagent: (
    item: Omit<Extract<SidePaneItem, { kind: "subagent" }>, "kind">,
  ) => void;
  /** Whether a sub-agent's tab still works, as last read, for its mark. */
  setSubagentWorking: (key: string, working: boolean) => void;
  /** Shows a background task of `conversation`: one tab per task. */
  openTask: (slug: string, conversation: string, task: BackgroundTask) => void;
  /** Conversation `conversation`'s tasks as now read, for the tabs of them. */
  updateTasks: (
    slug: string,
    conversation: string,
    tasks: BackgroundTask[],
  ) => void;
  /** Shows a run of `slug`: one tab per run. */
  openRun: (item: Omit<Extract<SidePaneItem, { kind: "run" }>, "kind">) => void;
  /** Whether a run's tab is of an active one, as last read, for its mark. */
  setRunWorking: (key: string, working: boolean) => void;
  /** A run's title, for a tab opened before its proposal was read. */
  nameRun: (key: string, title: string) => void;
  openConversation: (
    item: Omit<Extract<SidePaneItem, { kind: "conversation" }>, "kind">,
  ) => void;
  openLauncher: (slug: string) => void;
  openSideChat: (slug: string, replaceKey?: string) => void;
  promoteSideChat: (
    key: string,
    conversationId: string,
    title?: string,
  ) => void;
  openChanges: (slug: string, replaceKey?: string) => void;
  openTerminal: (slug: string, sessionId: string, replaceKey?: string) => void;
  openFiles: (slug: string, replaceKey?: string) => void;
  /** Shows a file alone, without the tree, in a tab of its own. */
  openFile: (slug: string, path: string, folder?: LinkedFolder) => void;
  /** A file tab's file is now at `path`: its tab stays where it is. */
  moveFile: (key: string, path: string) => void;
  /** Shows a file of conversation `conversation`'s worktree, read only. */
  openSessionFile: (
    slug: string,
    conversation: string,
    path: string,
    line?: number,
  ) => void;
  /** Shows a sender's messages; its next row takes the same tab over. */
  openReports: (slug: string, conductor: string, turns: PeerTurn[]) => void;
  /** Shows a web page in a new tab; an empty one with no `url`. */
  openBrowser: (slug: string, url: string | null, replaceKey?: string) => void;
  /** Shows a project's file as a page in a new tab (FE-290). */
  openBrowserFile: (slug: string, file: BrowserFile) => void;
  /**
   * Adds an agent's Browser tab (BE-77), blank, to `slug`'s panel. It is shown
   * at once only in a panel that is open on that project and that the user is
   * not at work in: no project changes, no panel opens, nothing takes the keys.
   */
  addAgentTab: (slug: string, id: string) => void;
  /** Opens a Browser tab with another page the next time it has none. */
  setBrowserPage: (key: string, page: string | BrowserFile) => void;
  selectTab: (key: string) => void;
  /** Puts a tab at `to` in the strip; past either end, nothing moves. */
  moveTab: (key: string, to: number) => void;
  closeTab: (key: string) => void;
  /** Closes the panel and its tabs, but for the terminals: their shells run on. */
  closeAll: () => void;
}

/** `tab` opened in `slug`'s panel, which need not be the one on screen. */
function openIn(
  state: SidePaneState,
  slug: string,
  tab: SidePaneTab,
  replaceKey?: string,
): Partial<SidePaneState> {
  if (state.slug !== slug)
    return {
      byProject: {
        ...state.byProject,
        [slug]: {
          open: true,
          tabs: upsertTab(state.byProject[slug]?.tabs ?? [], tab, replaceKey),
          activeId: tab.key,
        },
      },
    };
  return {
    open: true,
    tabs: upsertTab(state.tabs, tab, replaceKey),
    activeId: tab.key,
  };
}

/** The tab `slug`'s panel has in front, or null with none. */
export function frontTab(
  { tabs, activeId }: Pick<SidePaneState, "tabs" | "activeId">,
  slug: string | undefined,
): SidePaneTab | null {
  const own = tabs.filter((tab) => tab.slug === slug);
  return own.find((tab) => tab.key === activeId) ?? own[0] ?? null;
}

/** Every Browser tab, of every project: their pages stay open (FE-286). */
export function browserTabs(
  state: Pick<SidePaneState, "slug" | "tabs" | "byProject">,
): SidePaneBrowserTab[] {
  return [
    ...state.tabs,
    // The snapshot of the project on screen is older than `tabs`.
    ...Object.entries(state.byProject).flatMap(([slug, saved]) =>
      slug === state.slug ? [] : (saved?.tabs ?? []),
    ),
  ].filter((tab) => tab.kind === "browser");
}

export const useSidePane = create<SidePaneState>((set) => ({
  slug: null,
  byProject: {},
  open: false,
  tabs: [],
  activeId: null,
  width: readWidth(),
  expanded: false,
  setProject: (slug) =>
    set((state) => {
      if (state.slug === slug) return state;
      const byProject = state.slug
        ? {
            ...state.byProject,
            [state.slug]: {
              open: state.open,
              tabs: state.tabs,
              activeId: state.activeId,
            },
          }
        : state.byProject;
      const next = slug ? byProject[slug] : undefined;
      return {
        slug,
        byProject,
        open: next?.open ?? false,
        tabs: next?.tabs ?? [],
        activeId: next?.activeId ?? null,
        expanded: false,
      };
    }),
  syncTerminals: (slug, sessionIds) => {
    const front = reloaded[slug];
    delete reloaded[slug];
    set((state) => {
      if (state.slug !== slug) return state;
      const kept = state.tabs.filter(
        (tab) => tab.kind !== "terminal" || sessionIds.includes(tab.sessionId),
      );
      const missing = sessionIds
        .map((id) => terminalTab(slug, id))
        .filter(({ key }) => !kept.some((tab) => tab.key === key));
      if (kept.length === state.tabs.length && missing.length === 0)
        return state;
      const tabs = [...kept, ...missing];
      if (tabs.length === 0) return { ...SHUT, tabs, activeId: null };
      // Open already: whoever opened it chose what is in front.
      const reopen = front !== undefined && !state.open;
      const wanted =
        reopen && front ? terminalTabKey(slug, front) : state.activeId;
      return {
        open: state.open || reopen,
        tabs,
        activeId:
          tabs.find((tab) => tab.key === wanted)?.key ?? tabs[0]?.key ?? null,
      };
    });
  },
  setExpanded: (expanded) => set({ expanded }),
  setWidth: (width) => {
    const clamped = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));
    writeStored(WIDTH_KEY, String(clamped));
    set({ width: clamped });
  },
  togglePane: () => set((state) => (state.open ? SHUT : { open: true })),
  openPane: () => set({ open: true }),
  openSubagent: (item) =>
    set((state) => {
      const key = subagentTabKey(item.slug, item.conversation, item.sub);
      if (state.slug !== item.slug)
        return openIn(state, item.slug, { kind: "subagent", ...item, key });
      const existing = state.tabs.find((tab) => tab.key === key);
      if (existing) {
        const updated = state.tabs.map((tab) =>
          tab.key === key && tab.kind === "subagent"
            ? {
                ...tab,
                agent: item.agent ?? tab.agent,
                run: item.run !== undefined ? item.run : tab.run,
                title: item.title ?? tab.title,
              }
            : tab,
        );
        return { open: true, tabs: updated, activeId: key };
      }
      return {
        open: true,
        tabs: [...state.tabs, { kind: "subagent", ...item, key }],
        activeId: key,
      };
    }),
  setSubagentWorking: (key, working) =>
    set((state) => {
      const at = state.tabs.findIndex((tab) => tab.key === key);
      const tab = state.tabs[at];
      if (tab?.kind !== "subagent" || (tab.working ?? false) === working)
        return state;
      return { tabs: state.tabs.with(at, { ...tab, working }) };
    }),
  openTask: (slug, conversation, task) =>
    set((state) => {
      const key = taskTabKey(slug, conversation, task.id);
      const tab: SidePaneTab = { kind: "task", slug, conversation, task, key };
      const tabs = state.tabs.some((item) => item.key === key)
        ? state.tabs.map((item) => (item.key === key ? tab : item))
        : [...state.tabs, tab];
      return { open: true, tabs, activeId: key };
    }),
  updateTasks: (slug, conversation, tasks) =>
    set((state) => {
      let changed = false;
      const tabs = state.tabs.map((tab) => {
        if (
          tab.kind !== "task" ||
          tab.slug !== slug ||
          tab.conversation !== conversation
        )
          return tab;
        // No longer listed: nothing says it still runs.
        const task = tasks.find((entry) => entry.id === tab.task.id) ?? {
          ...tab.task,
          status: "lost" as const,
        };
        changed = true;
        return { ...tab, task };
      });
      return changed ? { tabs } : state;
    }),
  openRun: (item) =>
    set((state) => {
      const key = runTabKey(item.slug, item.id);
      const opened = openIn(state, item.slug, { kind: "run", ...item, key });
      if (!opened.tabs) return opened;
      // Open already: it goes by the name its row has now.
      return {
        ...opened,
        tabs: opened.tabs.map((tab) =>
          tab.key === key && tab.kind === "run"
            ? { ...tab, title: item.title ?? tab.title }
            : tab,
        ),
      };
    }),
  setRunWorking: (key, working) =>
    set((state) => {
      const at = state.tabs.findIndex((tab) => tab.key === key);
      const tab = state.tabs[at];
      if (tab?.kind !== "run" || (tab.working ?? false) === working)
        return state;
      return { tabs: state.tabs.with(at, { ...tab, working }) };
    }),
  nameRun: (key, title) =>
    set((state) => {
      const at = state.tabs.findIndex((tab) => tab.key === key);
      const tab = state.tabs[at];
      if (tab?.kind !== "run" || tab.title === title) return state;
      return { tabs: state.tabs.with(at, { ...tab, title }) };
    }),
  openConversation: (item) =>
    set((state) => {
      const key = conversationTabKey(item.slug, item.id);
      const existing = state.tabs.find((tab) => tab.key === key);
      if (existing) {
        const updated = item.title
          ? state.tabs.map((tab) =>
              tab.key === key ? { ...tab, title: item.title } : tab,
            )
          : state.tabs;
        return { open: true, tabs: updated, activeId: key };
      }
      return {
        open: true,
        tabs: [...state.tabs, { kind: "conversation", ...item, key }],
        activeId: key,
      };
    }),
  openLauncher: (slug) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = launcherTabKey(slug, id);
      return {
        open: true,
        tabs: [
          ...state.tabs,
          { kind: "launcher", slug, id, title: "New tab", key },
        ],
        activeId: key,
      };
    }),
  openSideChat: (slug, replaceKey) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = sideChatTabKey(slug, id);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "side-chat", slug, id, title: "Side chat", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  promoteSideChat: (key, conversationId, title) =>
    set((state) => {
      const target = state.tabs.find((tab) => tab.key === key);
      if (!target) return state;
      const nextKey = conversationTabKey(target.slug, conversationId);
      const tabs = state.tabs.map((tab) =>
        tab.key === key
          ? {
              kind: "conversation" as const,
              slug: target.slug,
              id: conversationId,
              title: title ?? tab.title,
              key: nextKey,
            }
          : tab,
      );
      return {
        tabs,
        activeId: state.activeId === key ? nextKey : state.activeId,
      };
    }),
  openChanges: (slug, replaceKey) =>
    set((state) => {
      const key = changesTabKey(slug);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "changes", slug, title: "Changes", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  openTerminal: (slug, sessionId, replaceKey) =>
    set((state) =>
      openIn(state, slug, terminalTab(slug, sessionId), replaceKey),
    ),
  openFiles: (slug, replaceKey) =>
    set((state) => {
      const key = filesTabKey(slug);
      return {
        open: true,
        tabs: upsertTab(
          state.tabs,
          { kind: "files", slug, title: "Files", key },
          replaceKey,
        ),
        activeId: key,
      };
    }),
  openFile: (slug, path, folder) =>
    set((state) => {
      const key = fileTabKey(slug, path, folder);
      return {
        open: true,
        tabs: upsertTab(state.tabs, {
          kind: "file",
          slug,
          path,
          folder,
          title: fileName(path),
          key,
        }),
        activeId: key,
      };
    }),
  moveFile: (key, path) =>
    set((state) => {
      const tab = state.tabs.find((item) => item.key === key);
      if (tab?.kind !== "file") return state;
      const nextKey = fileTabKey(tab.slug, path, tab.folder);
      return {
        tabs: upsertTab(
          state.tabs,
          { ...tab, path, title: fileName(path), key: nextKey },
          key,
        ),
        activeId: state.activeId === key ? nextKey : state.activeId,
      };
    }),
  openSessionFile: (slug, conversation, path, line) =>
    set((state) => {
      const key = sessionFileTabKey(slug, conversation, path);
      const tab: SidePaneTab = {
        kind: "session-file",
        slug,
        conversation,
        path,
        line,
        seq: Date.now(),
        title: fileName(path),
        key,
      };
      const tabs = state.tabs.some((item) => item.key === key)
        ? state.tabs.map((item) => (item.key === key ? tab : item))
        : [...state.tabs, tab];
      return { open: true, tabs, activeId: key };
    }),
  openReports: (slug, conductor, turns) =>
    set((state) => {
      const key = reportsTabKey(slug, conductor);
      const tab: SidePaneTab = {
        kind: "reports",
        slug,
        conductor,
        turns,
        title: conductor,
        key,
      };
      const tabs = state.tabs.some((item) => item.key === key)
        ? state.tabs.map((item) => (item.key === key ? tab : item))
        : [...state.tabs, tab];
      return { open: true, tabs, activeId: key };
    }),
  openBrowser: (slug, url, replaceKey) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = browserTabKey(slug, id);
      return openIn(
        state,
        slug,
        { kind: "browser", slug, id, url, key },
        replaceKey,
      );
    }),
  openBrowserFile: (slug, file) =>
    set((state) => {
      const id = crypto.randomUUID();
      const key = browserTabKey(slug, id);
      const url = "about:blank";
      return openIn(state, slug, { kind: "browser", slug, id, url, file, key });
    }),
  addAgentTab: (slug, id) =>
    set((state) => {
      const key = browserTabKey(slug, id);
      const tab: SidePaneTab = {
        kind: "browser",
        slug,
        id,
        url: "about:blank",
        key,
      };
      if (state.slug !== slug) {
        const saved = state.byProject[slug];
        return {
          byProject: {
            ...state.byProject,
            [slug]: {
              open: saved?.open ?? false,
              tabs: [...(saved?.tabs ?? []), tab],
              activeId: saved?.activeId ?? key,
            },
          },
        };
      }
      const busy =
        !state.open ||
        document.activeElement?.closest('[data-testid="side-pane"],webview') !=
          null;
      return {
        tabs: [...state.tabs, tab],
        activeId: busy ? (state.activeId ?? key) : key,
      };
    }),
  setBrowserPage: (key, page) =>
    set((state) => {
      const next =
        typeof page === "string"
          ? { url: page, file: null }
          : { url: "about:blank", file: page };
      const change = (tabs: SidePaneTab[]) =>
        tabs.map((tab) =>
          tab.key === key && tab.kind === "browser" ? { ...tab, ...next } : tab,
        );
      return {
        tabs: change(state.tabs),
        byProject: Object.fromEntries(
          Object.entries(state.byProject).map(([slug, saved]) => [
            slug,
            saved && { ...saved, tabs: change(saved.tabs) },
          ]),
        ),
      };
    }),
  selectTab: (key) =>
    set((state) =>
      state.tabs.some((tab) => tab.key === key)
        ? { open: true, activeId: key }
        : state,
    ),
  moveTab: (key, to) =>
    set((state) => {
      const from = state.tabs.findIndex((tab) => tab.key === key);
      const tab = state.tabs[from];
      if (!tab || from === to || to < 0 || to >= state.tabs.length)
        return state;
      const tabs = state.tabs.toSpliced(from, 1).toSpliced(to, 0, tab);
      return { tabs };
    }),
  closeTab: (key) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.key === key);
      if (index === -1) return state;
      const next = state.tabs.filter((tab) => tab.key !== key);
      if (next.length === 0) return { ...SHUT, tabs: [], activeId: null };
      const activeId =
        state.activeId === key
          ? (next[Math.min(index, next.length - 1)]?.key ?? null)
          : state.activeId;
      return { tabs: next, activeId };
    }),
  closeAll: () =>
    set((state) => {
      const tabs = state.tabs.filter((tab) => tab.kind === "terminal");
      const front = tabs.find((tab) => tab.key === state.activeId) ?? tabs[0];
      return { ...SHUT, tabs, activeId: front?.key ?? null };
    }),
}));

globalThis.addEventListener?.("pagehide", () =>
  saveReload(useSidePane.getState()),
);
