// Where a turn sent to a conversation goes (BE-80). A thread is a chain of
// native sessions; only its newest one is ever sent to. A sender may hold an
// older id (a child session's report, a run's lead, a message resolved a
// moment before a swap), and a swap may be under way as it sends. Every send
// passes here, so each message reaches the newest session, exactly once.
// Nothing here imports Electron.

export interface ThreadIds {
  /** The thread's first session: `id` itself when it is in none. */
  headOf: (id: string) => string;
  /** The thread's newest session: `id` itself when it is in none. */
  newestOf: (id: string) => string;
}

export class ThreadGate {
  /** Threads being swapped, by head: settled once the swap is over. */
  private closed = new Map<string, Promise<void>>();
  /** Sends on their way to an engine, by head. */
  private sending = new Map<string, number>();
  private listeners = new Set<(head: string) => void>();

  constructor(private readonly ids: ThreadIds) {}

  headOf(id: string): string {
    return this.ids.headOf(id);
  }

  newestOf(id: string): string {
    return this.ids.newestOf(id);
  }

  /** Hear each send as it arrives, before it waits on anything. */
  onSend(listener: (head: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A send to `id`'s thread has not reached its engine yet. */
  busy(id: string): boolean {
    return (this.sending.get(this.ids.headOf(id)) ?? 0) > 0;
  }

  /**
   * Run `deliver` on the newest session of `id`'s thread, once no swap of it
   * is under way.
   */
  async send<T>(
    id: string,
    deliver: (newest: string) => Promise<T>,
  ): Promise<T> {
    const head = this.ids.headOf(id);
    for (const listener of this.listeners) listener(head);
    for (;;) {
      const swap = this.closed.get(head);
      if (!swap) break;
      await swap;
    }
    // NOTE: Nothing awaited between the check above and the count below, so
    // a swap that asks `busy` and closes the gate never misses this send.
    this.sending.set(head, (this.sending.get(head) ?? 0) + 1);
    try {
      return await deliver(this.ids.newestOf(id));
    } finally {
      const left = (this.sending.get(head) ?? 1) - 1;
      if (left > 0) this.sending.set(head, left);
      else this.sending.delete(head);
    }
  }

  /**
   * {@link close}, for something done to the files of `id`'s whole chat:
   * once none of its `sessions` runs a process that would write them again.
   *
   * @param rest End a session's idle process; false when it is not idle.
   * @throws When one is not, a send is on its way, or the thread is being
   *   swapped. Sends pass again then.
   */
  async hold(
    id: string,
    sessions: readonly string[],
    rest: (session: string) => Promise<boolean>,
  ): Promise<() => void> {
    const working = () =>
      new Error("This conversation is still working. Stop it first.");
    if (this.busy(id)) throw working();
    const open = this.close(id);
    try {
      for (const session of sessions)
        if (!(await rest(session))) throw working();
      return open;
    } catch (error) {
      open();
      throw error;
    }
  }

  /**
   * Hold every send to `id`'s thread until the answer is called. One swap at
   * a time per thread.
   *
   * @throws When the thread is being swapped already.
   */
  close(id: string): () => void {
    const head = this.ids.headOf(id);
    if (this.closed.has(head))
      throw new Error("This conversation is already being moved.");
    let open = (): void => undefined;
    this.closed.set(
      head,
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    return () => {
      this.closed.delete(head);
      open();
    };
  }
}
