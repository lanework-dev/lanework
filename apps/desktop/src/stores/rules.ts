import { useEffect } from "react";
import { create } from "zustand";
import { ipcMessage } from "#/lib/ipc-error";
import type { RuleList } from "../../shared/rules";

/**
 * The rules the open project's agents are given, and the suggested ones, as
 * main last listed them (PD-14).
 *
 * NOTE: One project at a time, by slug. A listing that lands after a switch
 * is dropped rather than shown on the project now open.
 */
interface RulesState {
  slug: string | null;
  list: RuleList | null;
  error: string | null;
  /**
   * The rules are what the Memory screen shows while no file is open.
   *
   * NOTE: Not the screen's own state: it mounts anew while a link leads out
   * of Settings, and one that forgot would redirect to the memory index and
   * take that navigation's place.
   */
  open: boolean;
  setOpen: (open: boolean) => void;
  load: (slug: string) => Promise<void>;
}

/** The request ticket: an older listing never lands after a newer one. */
let listing = 0;

export const useRules = create<RulesState>((set, get) => ({
  slug: null,
  list: null,
  error: null,
  open: false,
  setOpen: (open) => set({ open }),
  load: async (slug) => {
    const surface = window.desktop?.rules;
    if (!surface) return;
    if (get().slug !== slug) set({ slug, list: null, error: null });
    const mine = ++listing;
    try {
      const list = await surface.list(slug);
      if (mine === listing) set({ list, error: null });
    } catch (error) {
      if (mine === listing)
        set({ error: ipcMessage(error, "Could not read the rules.") });
    }
  },
}));

/** Keep `slug`'s rules listed while the caller is mounted. */
export function useRulesWatch(slug: string | undefined): void {
  const load = useRules((state) => state.load);
  useEffect(() => {
    if (!slug) return;
    void load(slug);
    return window.desktop?.rules.onChange(() => void load(slug));
  }, [load, slug]);
}
