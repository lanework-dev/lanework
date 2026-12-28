// One page under an agent's hand (BE-77), through Electron's `debugger` on
// that page alone: no debugging port, and nothing an agent sends is code. It
// runs `agent-script.ts` in a world of its own in the page's top document, and
// takes the page's picture.
//
// NOTE: Every request goes to one DOCUMENT, not to the tab: its world ends
// with it, so what was asked of a page can never be answered by the next one.
import { type NativeImage, nativeImage, type WebContents } from "electron";
import type { BrowserToolResult } from "../../../shared/browser-agent";
import {
  consoleError,
  type PageError,
  type RemoteValue,
  sizeOf,
  uncaughtError,
} from "./agent-errors";
import { drawCanvas, drawRefs } from "./agent-marks";
import {
  agentPage,
  type PageAnswer,
  type PageBox,
  type PageRequest,
} from "./agent-script";

const WORLD = "lanework-agent";
/** How long a page has to answer: one stuck in a loop never does. */
const ANSWER_MS = 8_000;
/**
 * What a page may log in a second before it is not heard any more: each entry
 * costs 1, and 1 more per this many characters. Above the 1,000 entries the
 * debugger says again when the page is held again.
 */
const COST_MAX = 1_500;
const COST_CHARS = 4_000;
/** A picture's longest side, as lanework-kit's `read_image` has it. */
const EDGE_MAX = 1024;

/** Every frame, whatever its origin, out of the picture and of its layout's way. */
const NO_FRAMES =
  "iframe,frame,fencedframe,portal,object,embed{visibility:hidden!important}";

/** The document went away, or the page does not answer. */
export class PageGone extends Error {
  override name = "PageGone";
}

type Asked<T = PageRequest> = T extends PageRequest
  ? Omit<T, "origin" | "first">
  : never;

export class AgentPage {
  private context: { id: number; frame: string; loader: string } | null = null;
  private attached = false;
  /** The number the next ref takes, over every document of this tab. */
  private next = 1;
  /** What the page asked in dialogs since they were last told. */
  private asked: Promise<string>[] = [];
  /** The page's top frame, and the document in it as far as is known. */
  private top: { frame: string; loader: string } | null = null;
  /** The worlds of the top document that are the page's own. */
  private own = new Set<number>();
  /** When the last error of its console was, and from when they count. */
  private heard = { last: 0, from: Date.now(), again: false };
  /** What the console has cost since `at`, and whether that was too much. */
  private load = { at: 0, cost: 0, muted: false };
  /** The user had the page since our world was last seen in it. */
  private wasUsers = false;
  /** The document our script last ran in, and listens in since. */
  private listenedIn: string | null = null;
  /** A document the user had while no world of ours was in it to listen. */
  private unwatched: string | null = null;

  /**
   * @param said Hears each error of the top document's own scripts (BE-81),
   *   and whether that document is still the tab's.
   *
   * NOTE: Through the debugger, not Electron's `console-message`: that one
   * says the top frame of what a frame of the same site logs.
   */
  constructor(
    private readonly contents: WebContents,
    private readonly said: (error: PageError, there: () => boolean) => void,
  ) {
    contents.debugger.on("detach", () => this.dropped());
    contents.debugger.on("message", (_event, method, params) =>
      this.told(method, params as Record<string, unknown>),
    );
    contents.on("did-navigate", () => {
      // Which document came is not known until the page is held again.
      if (!this.attached) this.top = null;
    });
  }

  private dropped(): void {
    this.attached = false;
    this.context = null;
    this.own.clear();
    this.load.muted = false;
  }

  /** Hear the page's console and errors, all it said before included. */
  private listen(): void {
    this.load = { at: 0, cost: 0, muted: false };
    this.heard.again = true;
    // Not waited for: what it says comes before the answer to any question.
    void this.send("Runtime.enable")
      .catch(() => {})
      .then(() => {
        this.heard.again = false;
      });
  }

  /**
   * Whether the page's console is still heard: a page that floods it would
   * hold up main, so it is let go until the page's next document.
   */
  private bears(values: RemoteValue[]): boolean {
    if (this.load.muted) return false;
    const now = Date.now();
    if (now - this.load.at > 1_000) {
      this.load.at = now;
      this.load.cost = 0;
    }
    this.load.cost += 1 + sizeOf(values) / COST_CHARS;
    if (this.load.cost <= COST_MAX) return true;
    this.load.muted = true;
    this.own.clear();
    void this.send("Runtime.disable").catch(() => {});
    return false;
  }

  /** Whether the page logged so much that its console is not heard now. */
  get muted(): boolean {
    return this.load.muted;
  }

  private told(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "Page.javascriptDialogOpening": {
        // Electron has answered it "no" already (`disableDialogs`).
        const { type, message } = params as { type?: string; message?: string };
        if (type !== "beforeunload" && this.asked.length < 5)
          this.asked.push(this.cleaned(String(message ?? "")));
        return;
      }
      case "Page.frameNavigated": {
        const { frame } = params as {
          frame: { id: string; loaderId: string; parentId?: string };
        };
        if (frame.parentId) return;
        this.top = { frame: frame.id, loader: frame.loaderId };
        if (this.load.muted) this.listen();
        return;
      }
      case "Runtime.executionContextCreated": {
        const { id, name, auxData } = params.context as {
          id: number;
          name?: string;
          auxData?: { frameId?: string; isDefault?: boolean };
        };
        if (!this.top || auxData?.frameId !== this.top.frame) return;
        if (auxData.isDefault) this.own.add(id);
        // Ours, still there after the page was let go: it knows the passwords
        // it saw, those the user typed meanwhile too. No page can make one.
        else if (name === WORLD && this.heard.again)
          this.context = { id, ...this.top };
        return;
      }
      case "Runtime.executionContextDestroyed":
        this.own.delete(params.executionContextId as number);
        return;
      case "Runtime.executionContextsCleared":
        this.own.clear();
        return;
      case "Runtime.consoleAPICalled":
        if (this.isNew(params, params, (params.args ?? []) as RemoteValue[])) {
          const error = consoleError(params);
          if (error) this.said(error, this.sameDocument());
        }
        return;
      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails as {
          executionContextId?: number;
          exception?: RemoteValue;
        };
        const { exception } = details;
        if (this.isNew(details, params, exception ? [exception] : []))
          this.said(uncaughtError(details), this.sameDocument());
        return;
      }
    }
  }

  /**
   * Whether what the page logged is its own, new, and the agent's to hear.
   * Asked before any of it is read.
   */
  private isNew(
    { executionContextId }: { executionContextId?: unknown },
    { timestamp }: { timestamp?: unknown },
    values: RemoteValue[],
  ): boolean {
    const at = Number(timestamp);
    const { last, from, again } = this.heard;
    // Held again, the page says all it said before once more.
    if (again && (at < from || at <= last)) return false;
    if (!this.bears(values)) return false;
    if (at < from) return false;
    this.heard.last = Math.max(last, at);
    return this.own.has(executionContextId as number);
  }

  /** Leave out what the page said until now: it was not the agent's. */
  hearFromNow(): void {
    this.heard.from = Date.now();
  }

  /** The user hands the page back: what it said meanwhile was theirs. */
  handedBack(): void {
    this.wasUsers = true;
    this.hearFromNow();
  }

  /**
   * Whether the document in the tab now is still there, whenever asked, and
   * one whose words can be checked.
   */
  sameDocument(): () => boolean {
    const loader = this.top?.loader;
    return () =>
      loader !== undefined &&
      this.top?.loader === loader &&
      this.unwatched !== loader;
  }

  private send<T>(method: string, params?: object): Promise<T> {
    return this.contents.debugger.sendCommand(method, params) as Promise<T>;
  }

  /**
   * Take hold of the page.
   *
   * @throws When something else debugs it.
   */
  async attach(): Promise<void> {
    if (this.attached) return;
    try {
      this.contents.debugger.attach("1.3");
    } catch {
      throw new Error(
        "Another debugger holds this page, so Lanework cannot use it now.",
      );
    }
    this.attached = true;
    // Its dialogs are only told of here.
    await this.send("Page.enable");
    // A page that does not have the focus says nothing of its own focus, and
    // menus and fields wait for that. The window's focus does not move.
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await this.document();
    this.listen();
  }

  /** Let the page go. What it was asked is answered with an error. */
  detach(): void {
    if (!this.attached) return;
    this.dropped();
    try {
      this.contents.debugger.detach();
    } catch {
      // The page is gone, and its debugger with it.
    }
  }

  /**
   * The page's own words, through the page: only it knows the passwords to
   * leave out.
   *
   * @returns undefined when it cannot be asked: nothing holds it now, or it is
   *   gone.
   */
  async clean(texts: string[], max: number): Promise<string[] | undefined> {
    if (!this.attached) return undefined;
    try {
      const { origin } = new URL(this.contents.getURL());
      const answer = await this.ask(origin, { op: "clean", texts, max });
      return answer.ok ? answer.texts : undefined;
    } catch {
      return undefined;
    }
  }

  private async cleaned(message: string): Promise<string> {
    const texts = await this.clean([message.slice(0, 1_000)], 200);
    // Gone since: what it said cannot be checked any more.
    return texts ? texts[0] || "(empty)" : "(not shown: the page is gone)";
  }

  /** The dialogs the page opened since the last call. */
  takeDialogs(): Promise<string[]> {
    return Promise.all(this.asked.splice(0));
  }

  private async document(): Promise<{ frame: string; loader: string }> {
    const { frameTree } = await this.send<{
      frameTree: { frame: { id: string; loaderId: string } };
    }>("Page.getFrameTree");
    const { id: frame, loaderId: loader } = frameTree.frame;
    this.top = { frame, loader };
    return this.top;
  }

  /** Our world in the page's document now. */
  private async world(): Promise<{ id: number; loader: string }> {
    const { frame, loader } = await this.document();
    // NOTE: A world in it is no proof that ours listened: Chromium makes a
    // named one again in the frame's next document, empty.
    let listened = this.listenedIn === loader;
    if (this.context?.frame !== frame || this.context.loader !== loader) {
      const { executionContextId: id } = await this.send<{
        executionContextId: number;
      }>("Page.createIsolatedWorld", { frameId: frame, worldName: WORLD });
      this.context = { id, frame, loader };
      listened = false;
    }
    // Nothing of ours saw what the user typed in it.
    if (this.wasUsers && !listened) this.unwatched = loader;
    this.wasUsers = false;
    return this.context;
  }

  /**
   * Ask the document at `origin`; one elsewhere answers nothing.
   *
   * @param on Only this document (`PageLook.document`): another one is not
   *   asked, and answers "moved".
   * @throws {PageGone} When the document went away or does not answer.
   */
  async ask(origin: string, request: Asked, on?: string): Promise<PageAnswer> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const { id: world, loader } = await this.world();
      if (on !== undefined && on !== loader)
        return { ok: false, error: "moved" };
      const reply = await Promise.race([
        this.send<{
          result: { value?: PageAnswer };
          exceptionDetails?: unknown;
        }>("Runtime.callFunctionOn", {
          functionDeclaration: agentPage.toString(),
          executionContextId: world,
          arguments: [{ value: { ...request, origin, first: this.next } }],
          returnByValue: true,
          awaitPromise: true,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("The page does not answer.")),
            ANSWER_MS,
          );
        }),
      ]);
      const answer = reply.result.value;
      if (reply.exceptionDetails || !answer)
        throw new Error("The page could not be read.");
      if (answer.ok) this.listenedIn = loader;
      if (answer.ok && answer.look) {
        this.next = answer.look.next;
        answer.look.document = loader;
      }
      return answer;
    } catch (error) {
      // NOTE: Not the world: asked for one of its name in the same document,
      // Chromium answers it again, with the passwords it heard.
      this.context = null;
      throw new PageGone(error instanceof Error ? error.message : "gone");
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The page as it is on screen, made small; or why there is none.
   *
   * Frames are hidden while it is taken, and a page with a filled password
   * field, or that repeats one, has no picture at all: what shows a password in clear cannot all be
   * found and covered. Both are asked again, of the same document, once the
   * picture is taken: one of another document, or filled meanwhile, is dropped.
   *
   * With `refs`, each of those controls has its ref on it, unless it moved
   * while the picture was taken: a ref never stands on something else.
   */
  async picture(
    origin: string,
    refs: string[] = [],
  ): Promise<NonNullable<BrowserToolResult["picture"]> | string> {
    let dark = false;
    const refused = async () => {
      const answer = await this.ask(origin, { op: "look" });
      if (answer.ok) dark = answer.look?.dark ?? false;
      return !answer.ok || (answer.look?.secrets ?? 1) > 0;
    };
    const HAS_PASSWORD = "No picture: the page has a password on it.";
    // NOTE: The style does not reach into a shadow root, and a frame's own can
    // win over it: such a frame stays drawn. Main knows of every frame, the
    // document counts the hidden. (Not `cssOrigin: "user"`, which wins always:
    // Electron does not take that away again, and the user's frames stay gone.)
    const drawsFrame = async () => {
      const answer = await this.ask(origin, { op: "hidden-frames" });
      const all = this.contents.mainFrame.frames.length;
      return !answer.ok || (answer.frames ?? 0) < all;
    };
    const HAS_FRAME =
      "No picture: a frame on this page could not be left out of it.";
    if (await refused()) return HAS_PASSWORD;
    const { id: world } = await this.world();
    const css = await this.contents.insertCSS(NO_FRAMES);
    let timer: NodeJS.Timeout | undefined;
    try {
      // Drawn once without them before it is taken.
      await this.ask(origin, { op: "quiet", ms: 80, max: 300 });
      if (await drawsFrame()) return HAS_FRAME;
      const boxes = async () => {
        if (!refs.length) return [];
        const answer = await this.ask(origin, { op: "boxes", refs });
        return answer.ok ? (answer.boxes ?? []) : [];
      };
      const before = await boxes();
      const taken = await Promise.race([
        this.send<{ data: string }>("Page.captureScreenshot", {
          format: "png",
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), ANSWER_MS);
        }),
      ]);
      if (!taken) return "No picture: the page is not being drawn now.";
      const still = unmoved(before, await boxes());
      if (await refused()) return HAS_PASSWORD;
      if (await drawsFrame()) return HAS_FRAME;
      if ((await this.world()).id !== world) throw new PageGone("gone");
      return small(
        nativeImage.createFromBuffer(Buffer.from(taken.data, "base64")),
        dark,
        still,
      );
    } finally {
      clearTimeout(timer);
      if (!this.contents.isDestroyed())
        void this.contents.removeInsertedCSS(css).catch(() => {});
    }
  }
}

/** Those of `before` that stand where they stood in `after`. */
function unmoved(before: PageBox[], after: PageBox[]): PageBox[] {
  const now = new Map(after.map((box) => [box.ref, box]));
  return before.filter((box) => {
    const other = now.get(box.ref);
    return (
      other &&
      (["x", "y", "width", "height"] as const).every(
        (side) => Math.abs(other[side] - box[side]) < 0.004,
      )
    );
  });
}

/**
 * `image` at {@link EDGE_MAX}, on the canvas a browser gives the page and with
 * the refs of `boxes` drawn on it, in whichever of the two formats is smaller.
 */
function small(
  image: NativeImage,
  dark: boolean,
  boxes: PageBox[],
): NonNullable<BrowserToolResult["picture"]> {
  const { width, height } = image.getSize();
  const scale = EDGE_MAX / Math.max(width, height);
  let cut =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          quality: "best",
        })
      : image;
  const size = cut.getSize();
  const data = cut.toBitmap();
  const clear = drawCanvas({ data, ...size }, dark);
  drawRefs({ data, ...size }, boxes);
  if (clear || boxes.length) cut = nativeImage.createFromBitmap(data, size);
  const png = cut.toPNG();
  const jpeg = cut.toJPEG(80);
  return png.length <= jpeg.length
    ? { data: png.toString("base64"), mimeType: "image/png" }
    : { data: jpeg.toString("base64"), mimeType: "image/jpeg" };
}
