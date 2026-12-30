// A conductor's roll-over (BE-80): its Claude chat moves to a fresh session
// by itself before it compacts, so the user talks on in one chat for weeks.
//
// - When: past ROLL_AT of where the CLI compacts, idle for ROLL_IDLE_MS, and
//   nothing typed (`rollBusy` is the one answer to "idle").
// - How: the old session writes a handoff, a new one starts from it and
//   answers once, and only then does the thread move. Until that moment the
//   old session is whole and running, so every failure is a way back to it.
// - A message always wins: the thread's gate is closed for the whole roll,
//   so one that comes waits there, calls the roll off, and is then the old
//   session's, idle again. Once the thread is moving it is the new one's.
//   It is never beside the handoff's turn, and never lost.
//
// Nothing here imports Electron: main hands in what it reads and does.
import { parseHandoff } from "../../../shared/conductor-prompt";
import { ROLL_HANDOFF_MAX } from "../../../shared/conductor-roll";
import type {
  ConversationEvent,
  EngineState,
  PermissionRequest,
} from "../../../shared/conversation";
import type { ThreadGate } from "./thread-gate";
import type { TurnOutcome } from "./usage-limits";

/** How full a chat is moved, as a part of where it compacts (D1). */
export const ROLL_AT = 0.7;
/** How long it must have been idle (D1). */
export const ROLL_IDLE_MS = 3 * 60_000;
/** How often the idle ones are looked at. */
const SWEEP_MS = 30_000;
/** How much fuller, as a part of the point, before a failed roll is tried again (D8). */
const RETRY_GROWTH = 0.05;
/** How much a new session must have grown before it may move in its turn. */
const NEXT_GROWTH = 0.25;
/** How long the handoff may take to write. */
const ASK_MS = 5 * 60_000;
/** How long the new session may take to answer. */
const READY_MS = 2 * 60_000;
/**
 * How long each step of a way back may take: a beat past the longest stop
 * (the wait for a turn to end, then the engine's own close).
 */
const STOP_MS = 25_000;
/** How long the move itself may take: a few reads and one small write. */
const MOVE_MS = 10_000;
/** How long an ask on its way to a booting CLI holds a stop, and a message. */
const SENT_MS = 5_000;
/** What the ask may use: a note it keeps, and the search that loads it. */
const ASK_TOOLS = new Set([
  "ToolSearch",
  "mcp__lanework_control__memory_append",
]);
/** How long a late write of a hidden turn is still told to no one. */
const HUSH_MS = 20_000;

// ─── Idle ───────────────────────────────────────────────────────────────────

/** Everything that may keep a conductor's chat busy, as main reads it. */
export interface RollState {
  /** Its newest session's engine. */
  engine: EngineState;
  /** A turn runs, though the engine has not said so yet. */
  working: boolean;
  /** A message is on its way to it. */
  sending: boolean;
  /** Permissions and questions waiting on the user. */
  asked: number;
  /** A plan waits for the user's approval. */
  plan: boolean;
  /** A session start waits for the user's Allow. */
  paidStart: boolean;
  /** Background shells, monitors and agents it left running. */
  background: number;
  /** A session it started runs, or a report of one is still owed to it. */
  session: boolean;
  /** A chain of its sessions runs or waits. */
  chain: boolean;
  /** An orchestration run it leads is active or paused. */
  run: boolean;
  /** A usage limit stopped it, and a continue is planned. */
  limit: boolean;
  /** It is being reset, edited, or moved to another agent. */
  changing: boolean;
  /** Its composer holds something not sent yet. */
  typing: boolean;
}

export type RollBusy =
  | "turn"
  | "terminal"
  | "queue"
  | "sending"
  | "question"
  | "plan"
  | "paid-start"
  | "background"
  | "session"
  | "chain"
  | "run"
  | "limit"
  | "changing"
  | "typing";

/**
 * What keeps a conductor's chat from being moved now, or null when it is
 * idle. The only place that says what "idle" is.
 */
export function rollBusy(state: RollState): RollBusy | null {
  const { engine } = state;
  if (engine.state === "terminal") return "terminal";
  if (
    state.working ||
    engine.state === "running" ||
    engine.state === "starting"
  )
    return "turn";
  // NOTE: Paused messages too: they are the user's, and wait for Resume.
  if (engine.queue?.length || engine.paused) return "queue";
  if (state.sending) return "sending";
  if (state.asked > 0) return "question";
  if (state.plan) return "plan";
  if (state.paidStart) return "paid-start";
  if (state.background > 0) return "background";
  if (state.session) return "session";
  if (state.chain) return "chain";
  if (state.run) return "run";
  if (state.limit) return "limit";
  if (state.changing) return "changing";
  if (state.typing) return "typing";
  return null;
}

// ─── The roll ───────────────────────────────────────────────────────────────

/** A context's fill: what it holds, and where its CLI compacts, in tokens. */
export interface RollFill {
  used: number;
  compactAt: number;
}

export interface ConductorRollDeps {
  /** Settings: on or off, read at each look. */
  enabled: () => boolean;
  gate: ThreadGate;
  /**
   * The conductor (team lead id) whose own chat session `native` is, when
   * it runs on Claude; else null.
   */
  conductorOf: (project: string, native: string) => Promise<string | null>;
  /** The newest session's fill; null when it is not known. */
  fillOf: (
    project: string,
    native: string,
    conductor: string,
  ) => Promise<RollFill | null>;
  /** What `rollBusy` decides on, read now. */
  look: (
    project: string,
    native: string,
    conductor: string,
  ) => Promise<RollState>;
  /** A turn of `native` runs now; asked with nothing awaited after it. */
  working: (project: string, native: string) => boolean;
  /**
   * Ask the old session for its handoff; done once the CLI has the turn.
   *
   * @param live Whether the roll is still on: asked with nothing awaited
   *   between it and the send, which is not made when it is not.
   */
  ask: (project: string, native: string, live: () => boolean) => Promise<void>;
  /** Wait until `native`'s turn ended: its answer, null for none. */
  answer: (project: string, native: string) => Promise<string | null>;
  /** Stop the turn {@link ask} began, if it runs, and wait until it is over. */
  halt: (project: string, native: string) => Promise<void>;
  /** A new session's id. */
  freshId: () => string;
  /**
   * Start session `fresh` as `conductor`'s, from the old one's handoff; done
   * once the CLI has its first turn. `live` as for {@link ask}.
   */
  start: (
    roll: {
      project: string;
      native: string;
      fresh: string;
      conductor: string;
      handoff: string;
    },
    live: () => boolean,
  ) => Promise<void>;
  /**
   * Make `fresh` the thread's newest session and let the old one go. The
   * gate's `newestOf` says whether it is, whatever comes of this.
   *
   * @param signal Aborted when it takes too long: a link not on disk yet is
   *   taken back in the same tick, and none is made later.
   * @throws When the link could not be recorded: nothing moved.
   */
  move: (
    roll: {
      project: string;
      head: string;
      native: string;
      fresh: string;
      handoff: string;
    },
    signal: AbortSignal,
  ) => Promise<void>;
  /** End and archive a new session that never joined. */
  drop: (project: string, fresh: string) => Promise<void>;
  /** Answer a permission or question of a hidden turn with a no. */
  refuse: (project: string, native: string, request: PermissionRequest) => void;
  /** Tell the page and every listener where `native` stands now. */
  settled: (project: string, native: string) => void;
  now?: () => number;
  /** Default: {@link ROLL_IDLE_MS} and {@link SWEEP_MS}. */
  idleMs?: number;
  sweepMs?: number;
  /**
   * Default: {@link ASK_MS}, {@link READY_MS}, {@link STOP_MS} and
   * {@link MOVE_MS}.
   */
  limits?: { ask?: number; ready?: number; stop?: number; move?: number };
  /** Told why a roll was given up on, for the log. */
  log?: (message: string) => void;
}

interface Roll {
  project: string;
  head: string;
  native: string;
  fresh: string | null;
  /** `moving`: the thread's link is being written, too late to call it off. */
  phase: "asking" | "starting" | "moving";
  calledOff: boolean;
  /** Another session's message is answered in the old one's running turn. */
  taken: boolean;
  /** Rejects when the roll is called off. */
  off: Promise<never>;
  callOff: () => void;
  /** Settled once the thread is open again. */
  done: Promise<void>;
}

/** The roll was called off: no failure. */
class CalledOff extends Error {}

/**
 * How full a new session must be before it moves in its turn: one that is
 * full from the start (a small limit, a long block) is left to the CLI.
 */
const nextFloor = (start: RollFill): number =>
  start.used + start.compactAt * NEXT_GROWTH;

export class ConductorRolls {
  /** Conductors' chats seen going idle, by thread head. */
  private idle = new Map<string, { project: string; at: number }>();
  /** Rolls under way, by thread head. */
  private rolls = new Map<string, Roll>();
  /** Sessions whose turns are a roll's own: nothing they do is shown. */
  private quiet = new Set<string>();
  /** Until when a late write of a hidden turn is no news, by session. */
  private hushed = new Map<string, number>();
  /** How a hidden turn failed, by session. */
  private failures = new Map<string, string>();
  /** How full each chat must be before the next roll, by thread head. */
  private floors = new Map<string, number>();
  /**
   * Chats moved and not looked at since, by thread head: `moved` until a
   * turn anyone sees (the user's, a report's, a peer's) began.
   */
  private rested = new Map<string, "moved" | "talked">();
  private sweeping = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly limits: {
    ask: number;
    ready: number;
    stop: number;
    move: number;
  };

  constructor(private readonly deps: ConductorRollDeps) {
    this.limits = {
      ask: ASK_MS,
      ready: READY_MS,
      stop: STOP_MS,
      move: MOVE_MS,
      ...deps.limits,
    };
    deps.gate.onSend((head) => void this.yield(head));
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Look at the idle chats every {@link SWEEP_MS}, until the app quits. */
  follow(): void {
    if (this.timer) return;
    this.timer = setInterval(
      () => void this.sweep(),
      this.deps.sweepMs ?? SWEEP_MS,
    );
    this.timer.unref();
  }

  /** The app quits: nothing starts any more, and nothing moves. */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.idle.clear();
    for (const roll of this.rolls.values())
      if (roll.phase !== "moving") roll.callOff();
  }

  /** Whether `native` runs a turn of a roll's own now, shown to no one. */
  hides(native: string): boolean {
    return this.quiet.has(native);
  }

  /** Whether an end of a turn of `native` is told to no one. */
  hushes(native: string): boolean {
    return (
      this.quiet.has(native) || (this.hushed.get(native) ?? 0) > this.now()
    );
  }

  /** Whether `id`'s thread is being moved now. */
  rolling(id: string): boolean {
    return this.rolls.has(this.deps.gate.headOf(id));
  }

  /**
   * An engine's event, before anyone else hears it.
   *
   * @returns Whether it is a roll's own: then no one else may.
   */
  onEvent(event: ConversationEvent): boolean {
    const native = event.conversation;
    if (typeof native !== "string") return false;
    if (this.quiet.has(native)) {
      // Nobody sees a hidden turn's question, so nobody could answer it.
      if (event.type === "permission")
        this.deps.refuse(event.project, native, event.request);
      return true;
    }
    if (event.type !== "state") return false;
    const head = this.deps.gate.headOf(native);
    const { state } = event.engine;
    if (state === "running" || state === "starting") {
      this.idle.delete(head);
      this.hushed.delete(native);
      if (this.rested.has(head)) this.rested.set(head, "talked");
    } else if (
      !this.idle.has(head) &&
      native === this.deps.gate.newestOf(native)
    )
      this.idle.set(head, { project: event.project, at: this.now() });
    return false;
  }

  /**
   * How a turn ended, before the usage limits hear it: a hidden turn that
   * failed must not show a limit the user never ran into.
   *
   * @returns Whether it is a roll's own.
   */
  onOutcome(outcome: TurnOutcome): boolean {
    const native = outcome.conversation;
    if (!native || !this.quiet.has(native)) return false;
    if (outcome.failure)
      this.failures.set(native, "The hidden turn did not go through.");
    return true;
  }

  /**
   * Call off the roll of `id`'s thread, if one runs: the user's own act (a
   * message, a Stop, a Reset, another agent) comes first. One that is moving
   * already is waited for instead.
   *
   * @returns Once the thread is as it stays: a session idle and shown.
   */
  async yield(id: string): Promise<void> {
    const head = this.deps.gate.headOf(id);
    // Whatever the user does starts the idle minutes again.
    const idle = this.idle.get(head);
    if (idle) this.idle.set(head, { ...idle, at: this.now() });
    const roll = this.rolls.get(head);
    if (!roll) return;
    if (roll.phase !== "moving") roll.callOff();
    await roll.done;
  }

  /**
   * Another Claude session's message was taken in by `native` itself, past
   * the gate: the CLI answers it in the turn that runs there now. That turn
   * is the user's to see from here on, whatever it began as, so the roll is
   * off and nothing stops it. The new session would not know of the message.
   *
   * NOTE: Called before the engine tells its next event, so none of the
   * peer's turn is held back.
   */
  reached(native: string): void {
    const roll = this.rolls.get(this.deps.gate.headOf(native));
    if (!roll || roll.native !== native || roll.phase === "moving") return;
    roll.taken = true;
    this.quiet.delete(native);
    this.failures.delete(native);
    roll.callOff();
  }

  /**
   * Why `native` may not run `tool` now: a hidden turn only writes, whatever
   * its permission mode or the project's rules would let it do. The ask may
   * keep notes, as it is told to; the new session's first turn does nothing.
   *
   * @returns Null when it may.
   */
  denies(native: string, tool: string): string | null {
    if (!this.quiet.has(native)) return null;
    const asked = this.rolls.get(this.deps.gate.headOf(native));
    if (asked?.native === native && ASK_TOOLS.has(tool)) return null;
    return "No tool runs in this turn: nobody sees it. Reply as you were asked.";
  }

  /** Whether `native` is a new session no thread has yet. */
  joining(native: string): boolean {
    for (const roll of this.rolls.values())
      if (roll.fresh === native) return true;
    return (
      this.quiet.has(native) && !this.rolls.has(this.deps.gate.headOf(native))
    );
  }

  /**
   * {@link yield} for something that takes hold of one session: null when
   * that session is in no roll, so the caller goes on at once.
   */
  taking(native: string): Promise<void> | undefined {
    const roll = this.rolls.get(this.deps.gate.headOf(native));
    return roll ? this.yield(native) : undefined;
  }

  /** Move every chat that is full and has been idle for long enough. */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      // NOTE: One at a time: two at once would only spend twice as fast.
      for (const [head, { project, at }] of [...this.idle]) {
        if (!this.deps.enabled()) return;
        if (this.now() - at < (this.deps.idleMs ?? ROLL_IDLE_MS)) continue;
        await this.consider(project, head).catch((error: unknown) =>
          this.deps.log?.(`Unable to look at a conductor's chat: ${error}`),
        );
      }
    } finally {
      this.sweeping = false;
    }
  }

  private async consider(project: string, head: string): Promise<void> {
    const { gate } = this.deps;
    const since = this.idle.get(head);
    const native = gate.newestOf(head);
    // Never two rolls without a real turn between them.
    if (this.rested.get(head) === "moved") return;
    const { ready } = this.limits;
    const conductor = await this.within(
      null,
      ready,
      this.deps.conductorOf(project, native),
    );
    if (!conductor) {
      this.idle.delete(head);
      return;
    }
    const fill = await this.fill(project, native, conductor);
    if (!fill) return;
    // Not known when it moved: what it holds after its first real turn is
    // what it started with.
    if (this.rested.delete(head) && !this.floors.has(head))
      this.floors.set(head, nextFloor(fill));
    if (
      fill.used < fill.compactAt * ROLL_AT ||
      fill.used < (this.floors.get(head) ?? 0)
    )
      return;
    const busy = rollBusy(
      await this.within(
        null,
        ready,
        this.deps.look(project, native, conductor),
      ),
    );
    if (busy) return;
    // NOTE: Nothing awaited from here until the gate is closed (in `roll`):
    // a message sent since the look is seen here, a later one waits there.
    if (
      this.idle.get(head) !== since ||
      gate.newestOf(head) !== native ||
      gate.busy(head) ||
      this.deps.working(project, native)
    )
      return;
    await this.roll(project, head, native, conductor, fill);
  }

  private async roll(
    project: string,
    head: string,
    native: string,
    conductor: string,
    fill: RollFill,
  ): Promise<void> {
    const { deps } = this;
    const open = deps.gate.close(head);
    let callOff = (): void => undefined;
    const off = new Promise<never>((_, reject) => {
      callOff = () => reject(new CalledOff("Called off."));
    });
    off.catch(() => undefined);
    let finish = (): void => undefined;
    const roll: Roll = {
      project,
      head,
      native,
      fresh: null,
      phase: "asking",
      calledOff: false,
      taken: false,
      off,
      callOff: () => {
        roll.calledOff = true;
        callOff();
      },
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    this.rolls.set(head, roll);
    this.quiet.add(native);
    this.failures.delete(native);
    const live = () => !roll.calledOff;
    /** The two sends, each waited on before its turn is stopped. */
    let asking: Promise<void> | null = null;
    let starting: Promise<void> | null = null;
    let moved: string | null = null;
    const { ask: ASK, ready: READY, stop: STOP, move: MOVE } = this.limits;
    try {
      asking = deps.ask(project, native, live);
      await this.within(roll, ASK, asking);
      const reply = await this.within(roll, ASK, deps.answer(project, native));
      this.assertWent(native);
      const handoff = reply ? parseHandoff(reply, ROLL_HANDOFF_MAX) : null;
      if (!handoff) throw new Error("No handoff was written.");
      roll.phase = "starting";
      const fresh = deps.freshId();
      roll.fresh = fresh;
      this.quiet.add(fresh);
      starting = deps.start(
        { project, native, fresh, conductor, handoff },
        live,
      );
      await this.within(roll, READY, starting);
      const answered = await this.within(
        roll,
        READY,
        deps.answer(project, fresh),
      );
      this.assertWent(fresh);
      if (!answered) throw new Error("The new session did not answer.");
      // Again, right before the swap: a session, a run or a draft may have
      // come since. The gate was closed, so no message did.
      const busy = rollBusy(
        await this.within(roll, READY, deps.look(project, native, conductor)),
      );
      if (busy) throw new CalledOff(`Busy again: ${busy}.`);
      if (
        (await this.within(roll, READY, deps.conductorOf(project, native))) !==
        conductor
      )
        throw new CalledOff("The chat is no longer this conductor's.");
      // NOTE: Nothing awaited between this check and the mark: called off
      // before it, the thread never moves; after it, the caller waits.
      if (roll.calledOff) throw new CalledOff("Called off.");
      roll.phase = "moving";
      const tooLong = new AbortController();
      try {
        await this.within(
          null,
          MOVE,
          deps.move({ project, head, native, fresh, handoff }, tooLong.signal),
        );
      } catch (error) {
        tooLong.abort();
        // NOTE: The links alone say which session is the newest, now and for
        // every send: past them only the tidying up failed.
        if (deps.gate.newestOf(head) !== fresh) throw error;
        deps.log?.(`A conductor's chat moved, with an error: ${error}`);
      }
      moved = fresh;
    } catch (error) {
      // A turn that is not sent yet never is, however the roll ended.
      roll.calledOff = true;
      if (!(error instanceof CalledOff)) {
        // D8: the CLI compacts as before; not tried again at every look. The
        // ask itself filled the context a little too.
        const now = await this.fill(project, native, conductor);
        this.floors.set(
          head,
          Math.max(fill.used, now?.used ?? 0) + fill.compactAt * RETRY_GROWTH,
        );
        deps.log?.(`A conductor's chat was not moved: ${error}`);
      }
    }
    // The old session is idle before anything reaches it again.
    // NOTE: Only the ask's own turn is stopped: one that runs there later is
    // another Claude session's message, answered as any other.
    if (!moved && roll.phase === "asking" && !roll.taken) {
      if (asking)
        await this.atMost(Math.min(STOP, SENT_MS), "send the ask", asking);
      if (!roll.taken)
        await this.atMost(
          STOP,
          "stop a hidden turn",
          deps.halt(project, native),
        );
    }
    const until = this.now() + HUSH_MS;
    if (!roll.taken) this.hushed.set(native, until);
    this.quiet.delete(native);
    this.failures.delete(native);
    if (moved) {
      this.hushed.set(moved, until);
      this.quiet.delete(moved);
      this.failures.delete(moved);
      this.rested.set(head, "moved");
      this.floors.delete(head);
      const now = await this.fill(project, moved, conductor);
      if (now) this.floors.set(head, nextFloor(now));
      this.idle.delete(head);
    } else if (deps.working(project, native)) this.idle.delete(head);
    // Three quiet minutes again before the next try.
    else this.idle.set(head, { project, at: this.now() });
    this.rolls.delete(head);
    open();
    finish();
    deps.settled(project, moved ?? native);
    if (!moved && roll.fresh) {
      const fresh = roll.fresh;
      // NOTE: After the gate opened: a start still under way must not hold
      // the user's message. It stays hidden until it is gone.
      if (starting) await this.atMost(STOP, "start a new session", starting);
      await this.atMost(STOP, "drop a new session", deps.drop(project, fresh));
      this.quiet.delete(fresh);
      this.failures.delete(fresh);
    }
  }

  /** @throws When the last hidden turn of `native` failed. */
  private assertWent(native: string): void {
    const failure = this.failures.get(native);
    if (failure) throw new Error(failure);
  }

  /** A session's fill now; null when it is not known, or not in time. */
  private fill(
    project: string,
    native: string,
    conductor: string,
  ): Promise<RollFill | null> {
    return this.within(
      null,
      this.limits.stop,
      this.deps.fillOf(project, native, conductor),
    ).catch(() => null);
  }

  /**
   * Wait for `step` to be over, however it ends, but no longer than `ms`:
   * past that the roll goes on without it, so neither the user's message nor
   * the next look ever waits on a step that hangs.
   */
  private async atMost(
    ms: number,
    what: string,
    step: Promise<unknown>,
  ): Promise<void> {
    await this.within(null, ms, step).catch((error: unknown) =>
      this.deps.log?.(`Unable to ${what}: ${error}`),
    );
  }

  /** `step`'s answer, unless the roll is called off or `ms` pass first. */
  private async within<T>(
    roll: Roll | null,
    ms: number,
    step: Promise<T>,
  ): Promise<T> {
    step.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        step,
        ...(roll ? [roll.off] : []),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("It took too long.")), ms);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
