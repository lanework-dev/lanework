// What the user was asked about an act (BE-81): the page and the controls as
// they were when its permission card came up. The act is for those, whatever
// another one waiting beside it, or a look, has changed meanwhile.
import {
  BROWSER_PARSERS,
  type BrowserToolInputs,
  browserTool,
} from "../../../shared/browser-agent";
import { GONE, type ToldControl } from "../../../shared/browser-control";
import type { PermissionRequest } from "../../../shared/conversation";
import type { Named } from "./agent-names";
import type { PageLook } from "./agent-script";

/** One page: a document, and the route a page's own script shows in it. */
export type Place = Pick<PageLook, "document" | "address">;

type Act = BrowserToolInputs["browser.act"];

/** What an act may touch, as it was when somebody last knew of it. */
export interface Known {
  /** The page; null when none was read yet. */
  at: Place | null;
  /** Its controls by their refs. */
  names: ReadonlyMap<string, Named>;
}

/** The control `ref` for the user; null when no page was read to say. */
export const toldOf = ({ at, names }: Known, ref: string): ToldControl | null =>
  names.get(ref) ?? (at ? { words: GONE, names: [] } : null);

interface Card extends Known {
  /** Its act, or null where the agent's card does not hold it. */
  act: string | null;
  allowed: boolean;
}

const refsOf = (act: Act) =>
  ("steps" in act ? act.steps : [act]).flatMap(({ ref }) => ref ?? []);

/** Whether `request` asks for an act: each CLI has its own words for it. */
function asksToAct({ tool, summary }: PermissionRequest): boolean {
  return (
    browserTool(tool) === "act" ||
    (tool.includes("lanework_control") &&
      `${tool} ${summary}`.includes("browser_act"))
  );
}

function actIn(input: string): Act | null {
  try {
    return BROWSER_PARSERS["browser.act"].parse(JSON.parse(input));
  } catch {
    return null;
  }
}

/** The cards of one chat's acts, from when they show until the act comes. */
export class ActCards {
  private readonly cards = new Map<string, Card>();

  /** `request` came up while the agent knew `now` of its page. */
  shown(request: PermissionRequest, { at, names }: Known): void {
    if (!asksToAct(request)) return;
    const act = actIn(request.input);
    const all = act
      ? refsOf(act).flatMap((ref): [string, Named][] => {
          const name = names.get(ref);
          return name ? [[ref, name]] : [];
        })
      : names;
    this.cards.set(request.id, {
      at,
      names: new Map(all),
      act: act && JSON.stringify(act),
      allowed: false,
    });
  }

  /** The card `id` is gone: its act comes only when it was allowed. */
  answered(id: string, allowed: boolean): void {
    const card = this.cards.get(id);
    if (!card) return;
    // An allowed one is told of twice: that it is, and that its card is gone.
    if (allowed) card.allowed = true;
    else if (!card.allowed) this.cards.delete(id);
  }

  /** What `act` was allowed for, once; null when no card asked for it. */
  take(act: Act): Known | null {
    const key = JSON.stringify(act);
    const allowed = [...this.cards].filter(([, card]) => card.allowed);
    const [id, card] =
      allowed.find(([, one]) => one.act === key) ??
      allowed.find(([, one]) => one.act === null) ??
      [];
    if (!id || !card) return null;
    this.cards.delete(id);
    return card;
  }

  /** What the card `id` is for, while it waits; null when there is none. */
  of(id: string): Known | null {
    return this.cards.get(id) ?? null;
  }

  /** The turn is over, and with it all it asked. */
  clear(): void {
    this.cards.clear();
  }
}
