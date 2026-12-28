// Whether a conversation works now, for every list that says so (BE-78):
// one Lanework runs itself is as its chat engine says, any other as its
// transcript does.
//
// Kept in memory and never written to the session store, so a row cannot
// stay working because the app quit in the middle of a turn.
//
// Nothing here imports Electron or the conversation feature: the engines
// come in through `EngineTurnsDeps`.

/**
 * What the engines of one conversation do.
 *
 * - `turn`: one runs a turn, or is starting one.
 * - `idle`: its process is alive and runs none.
 * - `asleep`: it has no process now (between two of them, or it died).
 */
export type EngineDoing = "turn" | "idle" | "asleep";

export interface EngineTurnsDeps {
  /** What runs conversation `id` now; null when no engine has it. */
  doing(id: string): EngineDoing | null;
  /** Read what its transcript has since the last read into the store. */
  read(id: string): Promise<void>;
  /** Tell every window; false when the store has no row of it to tell of. */
  tell(id: string, working: boolean): boolean;
  /** Have the rail list its project again. */
  relist(id: string): void;
  now?: () => number;
}

/** A turn heard to start, until its end was told. */
interface HeardTurn {
  /** The windows know it works. */
  told: boolean;
  /** It ended, and its transcript is being read. */
  ending: boolean;
}

export type EngineTurns = ReturnType<typeof createEngineTurns>;

export function createEngineTurns(deps: EngineTurnsDeps) {
  const turns = new Map<string, HeardTurn>();
  /** When each conversation's last turn here was told as ended, epoch ms. */
  const ended = new Map<string, number>();

  async function end(id: string, turn: HeardTurn): Promise<void> {
    // NOTE: Read BEFORE it is told: a list drops a finished session last
    // written before the newest prompt, so its row must have its date by
    // then. Until it is told, the turn still counts as running.
    await deps.read(id).catch(() => undefined);
    // Told by the read of an earlier end meanwhile: this one read more.
    if (turns.get(id) !== turn) return deps.relist(id);
    // A queued message started the next turn, or a second engine still runs
    // one: nothing ended for the lists, and no one is told it did.
    if (!turn.ending || deps.doing(id) === "turn") {
      turn.ending = false;
      return;
    }
    turns.delete(id);
    ended.set(id, (deps.now ?? Date.now)());
    deps.tell(id, false);
    deps.relist(id);
  }

  return {
    /**
     * An engine of `id` said its state.
     *
     * Said many times in one turn (its queue moved, it compacts): only a
     * start and an end are news.
     */
    heard(id: string, running: boolean): void {
      const known = turns.get(id);
      if (!running) {
        if (!known || known.ending) return;
        known.ending = true;
        void end(id, known).catch(() => undefined);
        return;
      }
      const turn = known ?? { told: false, ending: false };
      turns.set(id, turn);
      turn.ending = false;
      // Not told while the store has no row of it: said again once it has.
      if (!turn.told) turn.told = deps.tell(id, true);
    },

    /**
     * Whether `id` works now.
     *
     * NOTE: With no engine left, a transcript that says it works is believed
     * only when it was written after the last turn here ended: a turn the
     * engine ended may stay open in its file, and a read of it may come late.
     *
     * @param said What its transcript says.
     * @param updatedAt When its transcript was last written to, ISO.
     */
    working(id: string, said: boolean, updatedAt: string): boolean {
      const turn = turns.get(id);
      if (turn?.ending) return true;
      const doing = deps.doing(id);
      // A process restarted for a turn is not busy for a moment: the turn
      // heard is what counts then.
      if (doing === "turn" || (turn && doing)) return true;
      if (doing === "idle") return false;
      if (!said) return false;
      const at = ended.get(id);
      return at === undefined || Date.parse(updatedAt) > at;
    },
  };
}
