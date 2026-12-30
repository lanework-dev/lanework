import { create } from "zustand";
import { evidenceMessage } from "#/lib/board-view";
import { ipcMessage } from "#/lib/ipc-error";
import { desktopSurface } from "#/server/desktop";
import { useBoard } from "#/stores/board";
import { useWorktree } from "#/stores/worktree";
import {
  type MergeMethod,
  type ShipBranch,
  type ShipGitHub,
  shipTaskId,
} from "../../shared/git";
import type { BoardCard } from "../../shared/projects";
import type { CommitMode, WorktreeState } from "../../shared/worktree";

/**
 * Ship: one branch, from its changes to the merge and its card in Done
 * (FE-279).
 *
 * Nothing here says a step was done. What is held is the last answer of git,
 * GitHub and the board, read again on open, on focus and after every step;
 * which steps are done is worked out from it (`ship-button.utils.ts`).
 */

/** The steps, in the order the sheet lists them. */
export const SHIP_STEPS = [
  "commit",
  "push",
  "pull",
  "checks",
  "merge",
  "done",
] as const;
export type ShipStep = (typeof SHIP_STEPS)[number];

/** Moves on every open, so an answer for the last sheet lands nowhere. */
let era = 0;
/** One per read, so a slow answer cannot land on a later one. */
const ticket = { local: 0, github: 0, card: 0 };

interface ShipStore {
  slug: string | null;
  /** The working tree and the branch; null until git has answered. */
  tree: WorktreeState | null;
  branch: ShipBranch | null;
  /** Why git could not be read, or null. */
  localError: string | null;
  github: ShipGitHub | null;
  githubReading: boolean;
  /**
   * The card being shipped, with its checklist: the one the sheet was opened
   * on, or the one the branch is named for. Null when there is none.
   */
  card: BoardCard | null;
  /** The card this sheet was opened on or was given, by id. */
  cardId: string | null;
  cardError: string | null;
  /** The board's Done lane, or null when it was not read or has none. */
  doneLane: string | null;
  /** The step running now, so exactly one button says so. */
  busy: ShipStep | null;
  errors: Partial<Record<ShipStep, string>>;

  open: (slug: string, cardId: string | null) => Promise<void>;
  /** Read git, GitHub and the card again. */
  refresh: () => Promise<void>;
  /** The card to ship, chosen on the default branch in Changes. */
  chooseCard: (cardId: string | null) => Promise<void>;
  clearError: (step: ShipStep) => void;
  /** Put commits made on the default branch on a new one. */
  startBranch: (name: string) => Promise<void>;
  /** @returns Whether the commit landed. */
  commit: (request: {
    message: string;
    mode: CommitMode;
    files: string[];
    newBranch: string | null;
  }) => Promise<boolean>;
  push: () => Promise<void>;
  openPull: (title: string, body: string) => Promise<void>;
  /** Merge, then move the card to Done. */
  merge: (method: MergeMethod) => Promise<void>;
  /** Move the card to Done, once its pull request is merged. */
  finish: () => Promise<void>;
}

/** The board of the project `slug`, or null when it has none. */
function projectIdOf(slug: string): string | null {
  return (
    useBoard.getState().projects.find((entry) => entry.slug === slug)?.id ??
    null
  );
}

async function readDoneLane(project: string): Promise<string | null> {
  const { view } = useBoard.getState();
  const { columns } =
    view?.projectId === project
      ? view
      : await desktopSurface("projects").board.load(project);
  return columns.find((column) => column.role === "done")?.key ?? null;
}

export const useShip = create<ShipStore>((set, get) => {
  /** The git read under way or last done, for GitHub's to be laid against. */
  let local = Promise.resolve();

  function readLocal(): Promise<void> {
    local = readGit();
    return local;
  }

  async function readGit(): Promise<void> {
    const { slug } = get();
    if (!slug) return;
    const mine = ++ticket.local;
    try {
      const tree = await desktopSurface("worktree").status(slug);
      const branch =
        tree.kind === "ready"
          ? await desktopSurface("ship").branch(slug)
          : null;
      if (mine === ticket.local) set({ tree, branch, localError: null });
    } catch (error) {
      if (mine === ticket.local)
        set({
          localError: ipcMessage(error, "The repository could not be read."),
        });
    }
  }

  async function readGitHub(): Promise<void> {
    const { slug } = get();
    if (!slug) return;
    const mine = ++ticket.github;
    set({ githubReading: true });
    try {
      const github = await desktopSurface("ship").github(slug);
      if (mine !== ticket.github) return;
      set({ github, githubReading: false });
      // GitHub may name another default branch than this machine knew. Main has
      // it now, so git's half is asked again and says so. Either read may end
      // first.
      await local;
      const { branch } = get();
      if (
        mine === ticket.github &&
        github.kind === "ready" &&
        branch &&
        branch.onDefault !== (branch.name === github.base)
      )
        await readLocal();
    } catch (error) {
      if (mine === ticket.github)
        set({
          githubReading: false,
          github: {
            kind: "blocked",
            reason: "failed",
            message: ipcMessage(error, "GitHub could not be read."),
          },
        });
    }
  }

  /** The card by id, else the one the branch is named for. */
  async function readCard(): Promise<void> {
    const { slug, cardId, branch } = get();
    const project = slug && projectIdOf(slug);
    const taskId = shipTaskId(branch?.name ?? null);
    const mine = ++ticket.card;
    if (!project || (!cardId && !taskId)) {
      set({ card: null, cardError: null });
      return;
    }
    try {
      const { board } = desktopSurface("projects");
      const [card, doneLane] = await Promise.all([
        cardId
          ? board.card(project, cardId)
          : board.lookup(project, taskId ?? ""),
        readDoneLane(project),
      ]);
      if (mine === ticket.card) set({ card, doneLane, cardError: null });
    } catch (error) {
      if (mine === ticket.card)
        set({ cardError: ipcMessage(error, "The issue could not be read.") });
    }
  }

  /** Read everything a write may have moved, git first: it is the quick one. */
  async function readAll(): Promise<void> {
    const git = readLocal();
    const github = readGitHub();
    await git;
    await readCard();
    await github;
  }

  /**
   * Run one step, then read again whether it landed or not: a step can fail
   * half-way (a branch made, then a hook that refused the commit).
   */
  async function step(
    name: ShipStep,
    fallback: string,
    run: (slug: string) => Promise<void>,
  ): Promise<boolean> {
    const { slug, busy, errors } = get();
    if (!slug || busy) return false;
    const mine = era;
    set({ busy: name, errors: { ...errors, [name]: undefined } });
    let failure: string | null = null;
    try {
      await run(slug);
    } catch (error) {
      failure = ipcMessage(error, fallback);
    }
    // The Changes screen shows the same repository.
    if (useWorktree.getState().slug === slug) {
      void useWorktree.getState().refresh();
      void useWorktree.getState().loadBranches(slug);
    }
    if (mine !== era) return failure === null;
    if (failure !== null) set({ errors: { ...get().errors, [name]: failure } });
    // The button stays busy until the new state is on screen, so the step
    // cannot be pressed a second time on what it looked like before.
    await (name === "commit" ? readLocal().then(readCard) : readAll());
    if (mine === era) set({ busy: null });
    if (name === "commit" && mine === era) void readGitHub();
    return failure === null;
  }

  return {
    slug: null,
    tree: null,
    branch: null,
    localError: null,
    github: null,
    githubReading: false,
    card: null,
    cardId: null,
    cardError: null,
    doneLane: null,
    busy: null,
    errors: {},

    open: async (slug, cardId) => {
      const now = get();
      // A sheet closed and opened again while a step runs still belongs to
      // that step, which reads everything when it ends.
      if (now.busy && now.slug === slug && now.cardId === cardId) return;
      era++;
      set({
        slug,
        cardId,
        tree: null,
        branch: null,
        localError: null,
        github: null,
        githubReading: false,
        card: null,
        cardError: null,
        doneLane: null,
        busy: null,
        errors: {},
      });
      await readAll();
    },

    refresh: async () => {
      if (!get().busy) await readAll();
    },

    chooseCard: async (cardId) => {
      set({ cardId, card: null });
      await readCard();
    },

    clearError: (name) =>
      set((state) => ({ errors: { ...state.errors, [name]: undefined } })),

    startBranch: async (name) => {
      const from = get().branch?.name;
      if (!from) return;
      await step("commit", "The branch was not made.", (slug) =>
        desktopSurface("ship").startBranch(slug, from, name),
      );
    },

    commit: async (request) => {
      const branch = get().branch?.name;
      if (!branch) return false;
      const done = await step("commit", "That did not commit.", (slug) =>
        desktopSurface("ship").commit(slug, { ...request, branch }),
      );
      // The commit box's draft was this commit's message.
      if (done && useWorktree.getState().slug === get().slug)
        useWorktree.getState().setMessage("");
      return done;
    },

    push: async () => {
      const { branch } = get();
      if (!branch?.name || !branch.head) return;
      const request = { branch: branch.name, head: branch.head };
      await step("push", "That did not push.", (slug) =>
        desktopSurface("ship").push(slug, request),
      );
    },

    openPull: async (title, body) => {
      const { branch, github } = get();
      if (!branch?.name || !branch.head || github?.kind !== "ready") return;
      const request = {
        branch: branch.name,
        head: branch.head,
        base: github.base,
        title,
        body,
      };
      await step("pull", "The pull request was not opened.", (slug) =>
        desktopSurface("ship").openPull(slug, request),
      );
    },

    merge: async (method) => {
      const { github } = get();
      if (github?.kind !== "ready" || !github.pull) return;
      const { number, headSha } = github.pull;
      const mine = era;
      const merged = await step("merge", "That did not merge.", (slug) =>
        desktopSurface("ship").merge(slug, { number, method, headSha }),
      );
      // NOTE: The merge stands whatever the board answers; a refusal is shown
      // on its own step.
      if (merged && mine === era && get().card) await get().finish();
    },

    finish: async () => {
      const { card } = get();
      if (!card) return;
      await step("done", "The issue did not move.", async (slug) => {
        const project = projectIdOf(slug);
        if (!project) throw new Error("This project has no board.");
        const lane = await readDoneLane(project);
        if (!lane) throw new Error("This board has no Done lane.");
        if (card.columnKey === lane) return;
        const answer = await desktopSurface("projects").board.move(
          project,
          card.id,
          lane,
        );
        if (answer.kind === "needs-evidence")
          throw new Error(evidenceMessage(answer.keys));
        if (answer.kind !== "ok") throw new Error(answer.message);
        const { active, refreshDetail, poll } = useBoard.getState();
        if (active?.id !== project) return;
        void refreshDetail(card.id);
        void poll();
      });
    },
  };
});
