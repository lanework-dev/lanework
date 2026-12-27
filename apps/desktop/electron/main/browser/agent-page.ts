// One page under an agent's hand (BE-77), through Electron's `debugger` on
// that page alone: no debugging port, and nothing an agent sends is code. It
// runs `agent-script.ts` in a world of its own in the page's top document, and
// takes the page's picture.
//
// NOTE: Every request goes to one DOCUMENT, not to the tab: its world ends
// with it, so what was asked of a page can never be answered by the next one.
import { type NativeImage, nativeImage, type WebContents } from "electron";
import type { BrowserToolResult } from "../../../shared/browser-agent";
import { agentPage, type PageAnswer, type PageRequest } from "./agent-script";

const WORLD = "lanework-agent";
/** How long a page has to answer: one stuck in a loop never does. */
const ANSWER_MS = 8_000;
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

  constructor(private readonly contents: WebContents) {
    contents.debugger.on("detach", () => {
      this.attached = false;
      this.context = null;
    });
    contents.debugger.on("message", (_event, method, params) => {
      // Electron has answered it "no" already (`disableDialogs`).
      if (method !== "Page.javascriptDialogOpening") return;
      const { type, message } = params as { type?: string; message?: string };
      if (type !== "beforeunload" && this.asked.length < 5)
        this.asked.push(this.cleaned(String(message ?? "")));
    });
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
  }

  /** Let the page go. What it was asked is answered with an error. */
  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.context = null;
    try {
      this.contents.debugger.detach();
    } catch {
      // The page is gone, and its debugger with it.
    }
  }

  /**
   * A dialog's words, through the page that said them: only it knows the
   * passwords to leave out.
   */
  private async cleaned(message: string): Promise<string> {
    try {
      const { origin } = new URL(this.contents.getURL());
      const answer = await this.ask(origin, {
        op: "clean",
        text: message.slice(0, 1_000),
      });
      if (answer.ok) return answer.said || "(empty)";
    } catch {
      // Gone since: what it said cannot be checked any more.
    }
    return "(not shown: the page is gone)";
  }

  /** The dialogs the page opened since the last call. */
  takeDialogs(): Promise<string[]> {
    return Promise.all(this.asked.splice(0));
  }

  /** Our world in the page's document now. */
  private async world(): Promise<number> {
    const { frameTree } = await this.send<{
      frameTree: { frame: { id: string; loaderId: string } };
    }>("Page.getFrameTree");
    const { id: frame, loaderId: loader } = frameTree.frame;
    if (this.context?.frame === frame && this.context.loader === loader)
      return this.context.id;
    const { executionContextId: id } = await this.send<{
      executionContextId: number;
    }>("Page.createIsolatedWorld", { frameId: frame, worldName: WORLD });
    this.context = { id, frame, loader };
    return id;
  }

  /**
   * Ask the document at `origin`; one elsewhere answers nothing.
   *
   * @throws {PageGone} When the document went away or does not answer.
   */
  async ask(
    origin: string,
    request: Asked,
    wait = ANSWER_MS,
  ): Promise<PageAnswer> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const world = await this.world();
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
            wait,
          );
        }),
      ]);
      const answer = reply.result.value;
      if (reply.exceptionDetails || !answer)
        throw new Error("The page could not be read.");
      if (answer.ok && answer.look) this.next = answer.look.next;
      return answer;
    } catch (error) {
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
   */
  async picture(
    origin: string,
  ): Promise<NonNullable<BrowserToolResult["picture"]> | string> {
    const refused = async () => {
      const answer = await this.ask(origin, { op: "look" });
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
    const world = await this.world();
    const css = await this.contents.insertCSS(NO_FRAMES);
    let timer: NodeJS.Timeout | undefined;
    try {
      // Drawn once without them before it is taken.
      await this.ask(origin, { op: "quiet", ms: 80, max: 300 });
      if (await drawsFrame()) return HAS_FRAME;
      const taken = await Promise.race([
        this.send<{ data: string }>("Page.captureScreenshot", {
          format: "png",
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), ANSWER_MS);
        }),
      ]);
      if (!taken) return "No picture: the page is not being drawn now.";
      if (await refused()) return HAS_PASSWORD;
      if (await drawsFrame()) return HAS_FRAME;
      if ((await this.world()) !== world) throw new PageGone("gone");
      return small(
        nativeImage.createFromBuffer(Buffer.from(taken.data, "base64")),
      );
    } finally {
      clearTimeout(timer);
      if (!this.contents.isDestroyed())
        void this.contents.removeInsertedCSS(css).catch(() => {});
    }
  }
}

/** `image` at {@link EDGE_MAX}, in whichever of the two formats is smaller. */
function small(image: NativeImage): NonNullable<BrowserToolResult["picture"]> {
  const { width, height } = image.getSize();
  const scale = EDGE_MAX / Math.max(width, height);
  const cut =
    scale < 1
      ? image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          quality: "best",
        })
      : image;
  const png = cut.toPNG();
  const jpeg = cut.toJPEG(80);
  return png.length <= jpeg.length
    ? { data: png.toString("base64"), mimeType: "image/png" }
    : { data: jpeg.toString("base64"), mimeType: "image/jpeg" };
}
