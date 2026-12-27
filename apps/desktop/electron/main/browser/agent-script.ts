// What an agent's tools run in a page (BE-77). `agent-page.ts` sends this
// function's own text to an isolated world of the page, with one request, so
// it may use nothing from outside itself. An agent never sends code.
//
// NOTE: Each request is one task of the page: what it checks (the address, the
// element, what covers it, whether it holds a password) still holds when it
// reads or acts. A frame is never entered, whatever its origin.

/** A request, with the origin main checked before it sent it. */
export type PageRequest = {
  origin: string;
  /** The number the next ref takes in a document that has none yet. */
  first: number;
} & (
  | { op: "look" }
  | { op: "has"; text: string }
  | { op: "clean"; text: string }
  | { op: "hidden-frames" }
  | { op: "quiet"; ms: number; max: number }
  | { op: "press" | "scroll-to"; ref: string }
  // Where `act` would land, brought on screen as the act itself does.
  | { op: "point"; ref: string; act: "press" | "scroll-to" | "other" }
  | { op: "type" | "choose"; ref: string; text: string }
  | { op: "key"; ref?: string; text: string }
  | { op: "scroll"; text: string }
);

/** A point of the page as it is seen, and the page's size, in CSS pixels. */
export interface PagePoint {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a look answers. Every text is cleaned and capped. */
export interface PageLook {
  title: string;
  /** The path, without a query's values. */
  path: string;
  lines: string[];
  /** Lines left out: only what is on screen is listed then. */
  more: number;
  /** The first number no ref has taken. */
  next: number;
  /** Filled password fields, and one more when the page repeats a password. */
  secrets: number;
  /** How far the page is scrolled, in %; null when all of it shows. */
  scrolled: number | null;
}

export type PageAnswer =
  | {
      ok: true;
      look?: PageLook;
      has?: boolean;
      /** The frames of the document that are not drawn. */
      frames?: number;
      /** Where a `point` is, or where an act landed (FE-287). */
      at?: PagePoint;
      note?: string;
      /** The page's own words that go with `note` or `error`. */
      said?: string;
    }
  | { ok: false; error: string; said?: string };

export function agentPage(
  request: PageRequest,
): PageAnswer | Promise<PageAnswer> {
  interface State {
    refs: Map<string, WeakRef<Element>>;
    ids: WeakMap<Element, string>;
    next: number;
    /** Fields that were a password's once, whatever they are now. */
    secret: WeakSet<Element>;
    /** What such fields held: a page can still repeat it once they are empty. */
    held: Set<string>;
  }
  type Field = HTMLInputElement | HTMLTextAreaElement;

  const LINES_MAX = 150;
  const CHARS_MAX = 7_000;
  const NAME_MAX = 100;
  const TEXT_MAX = 240;
  const VISITS_MAX = 20_000;

  if (location.origin !== request.origin)
    return { ok: false, error: "elsewhere" };

  const isField = (el: Element | null): el is Field =>
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const attr = (el: Element, name: string) => el.getAttribute(name) ?? "";

  const world = globalThis as typeof globalThis & { __agent?: State };
  const fresh = !world.__agent;
  if (!world.__agent) {
    const made: State = {
      refs: new Map(),
      ids: new WeakMap(),
      next: request.first,
      secret: new WeakSet(),
      held: new Set(),
    };
    world.__agent = made;
    // "Show password" turns the field into a plain one.
    new MutationObserver((changes) => {
      for (const { target, oldValue } of changes)
        if (oldValue?.toLowerCase() === "password")
          made.secret.add(target as Element);
    }).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ["type"],
      attributeOldValue: true,
    });
  }
  const state = world.__agent;

  // ── Secrets ──

  /** A label's own words, without those of a control inside it. */
  const wordsOf = (label: Node): string =>
    [...label.childNodes]
      .map((node) =>
        node.nodeType === Node.TEXT_NODE
          ? (node as Text).data
          : /^(?:SELECT|TEXTAREA|SCRIPT|STYLE)$/i.test(node.nodeName)
            ? ""
            : wordsOf(node),
      )
      .join("");
  const labelOf = (el: Element) =>
    isField(el) || el instanceof HTMLSelectElement
      ? [...(el.labels ?? [])].map(wordsOf).join(" ")
      : "";
  const SECRET =
    /passw|passcode|pass.?phrase|(?:^|[^a-z])pass(?:$|[^a-z])|pwd|m[ậạâa]t\s*kh[ẩâa]u|(?:^|[^a-z])(?:otp|pin|cvv|cvc|csc)(?:$|[^a-z])|one.?time.?(?:code|pass)|(?:security|verification|2fa|mfa).?code/i;
  const isSecret = (el: Element): boolean => {
    if (!isField(el)) return false;
    if (state.secret.has(el)) return true;
    if (el.type === "password") {
      state.secret.add(el);
      return true;
    }
    if (
      el instanceof HTMLInputElement &&
      /^(?:button|submit|reset|image|checkbox|radio|file|range|color)$/.test(
        el.type,
      )
    )
      return false;
    if (
      /current-password|new-password|one-time-code|cc-csc/.test(el.autocomplete)
    )
      return true;
    const security = getComputedStyle(el).getPropertyValue(
      "-webkit-text-security",
    );
    if (security && security !== "none") return true;
    if (el.type === "email" || /^(?:username|email)$/.test(el.autocomplete))
      return false;
    return [
      el.name,
      el.id,
      el.placeholder,
      attr(el, "aria-label"),
      labelOf(el),
    ].some((text) => SECRET.test(text));
  };

  if (fresh) {
    // Typed, sent and emptied between two calls: heard as the user is done.
    const keep = (event: Event) => {
      const el = event.composedPath()[0];
      const fields =
        el instanceof HTMLFormElement ? [...el.elements] : [el as Element];
      for (const field of fields)
        if (isSecret(field) && (field as Field).value)
          state.held.add((field as Field).value);
    };
    for (const name of ["change", "focusout", "submit", "keydown", "click"])
      addEventListener(name, keep, { capture: true, passive: true });
  }

  /** Every element, in open shadow roots too. */
  const everywhere = function* (
    root: Document | ShadowRoot,
    selector: string,
  ): Generator<Element> {
    for (const el of root.querySelectorAll(selector)) yield el;
    for (const el of root.querySelectorAll("*"))
      if (el.shadowRoot) yield* everywhere(el.shadowRoot, selector);
  };
  const filled = [...everywhere(document, "input,textarea")].filter(
    (el): el is Field => isSecret(el) && (el as Field).value !== "",
  );
  for (const { value } of filled) state.held.add(value);
  // A page can repeat what was typed: gone wherever it stands.
  const hidden = [
    ...new Set(
      [...state.held].flatMap((value) => [
        value,
        value.trim(),
        encodeURIComponent(value),
      ]),
    ),
  ]
    .filter((value) => value.length >= 3)
    .sort((a, b) => b.length - a.length);
  const redact = (text: string) => {
    let out = text;
    for (const value of hidden) out = out.split(value).join("[hidden]");
    return out;
  };
  const clean = (text: string | null | undefined, max: number) => {
    const line = redact(
      redact(text ?? "")
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
        .trim(),
    );
    return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
  };

  // ── What an element is ──

  const ROLES = new Set(
    "button link checkbox radio switch tab menuitem menuitemcheckbox menuitemradio option combobox textbox searchbox slider spinbutton treeitem".split(
      " ",
    ),
  );
  const CONTROLS =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab]";
  const roleOf = (el: Element): string | null => {
    const given = attr(el, "role").trim().split(/\s+/)[0] ?? "";
    if (ROLES.has(given)) return given;
    if (el instanceof HTMLInputElement) {
      if (el.type === "hidden") return null;
      if (/^(?:button|submit|reset|image)$/.test(el.type)) return "button";
      if (/^(?:checkbox|radio|file)$/.test(el.type)) return el.type;
      if (el.type === "range") return "slider";
      return el.type === "text" || el.type === "password"
        ? "textbox"
        : `${el.type} field`;
    }
    if (el instanceof HTMLTextAreaElement) return "textbox";
    if (el instanceof HTMLSelectElement) return "select";
    if (el.tagName === "BUTTON" || el.tagName === "SUMMARY") return "button";
    if (el.tagName === "A" && el.hasAttribute("href")) return "link";
    if (
      el instanceof HTMLElement &&
      el.isContentEditable &&
      !el.parentElement?.isContentEditable
    )
      return "textbox";
    if (el.tagName === "LABEL" || el === document.body) return null;
    if (el.hasAttribute("onclick") || attr(el, "tabindex") === "0")
      return "clickable";
    // A handler set by script shows only in the pointer.
    const parent = el.parentElement;
    return getComputedStyle(el).cursor === "pointer" &&
      parent &&
      getComputedStyle(parent).cursor !== "pointer" &&
      !parent.closest("a,button,label")
      ? "clickable"
      : null;
  };
  const byIds = (el: Element, name: string) =>
    attr(el, name)
      .split(/\s+/)
      .map((id) =>
        id
          ? (el.getRootNode() as Document | ShadowRoot).getElementById?.(id)
              ?.textContent
          : "",
      )
      .join(" ")
      .trim();
  const nameOf = (el: Element, max = NAME_MAX): string => {
    const input = el instanceof HTMLInputElement ? el : null;
    const said =
      byIds(el, "aria-labelledby") ||
      attr(el, "aria-label").trim() ||
      labelOf(el).trim() ||
      (input && /^(?:button|submit|reset)$/.test(input.type)
        ? input.value || input.type
        : "") ||
      attr(el, "alt") ||
      (isField(el) || el instanceof HTMLSelectElement
        ? attr(el, "placeholder") || attr(el, "title") || attr(el, "name")
        : (el instanceof HTMLElement && !el.isContentEditable
            ? el.innerText
            : "") ||
          attr(el, "title") ||
          el.querySelector("[alt]")?.getAttribute("alt") ||
          el.querySelector("[aria-label]")?.getAttribute("aria-label") ||
          el.querySelector("svg title")?.textContent);
    return clean(said, max);
  };
  const refOf = (el: Element) => {
    let id = state.ids.get(el);
    if (!id) {
      id = `e${state.next++}`;
      state.ids.set(el, id);
      state.refs.set(id, new WeakRef(el));
    }
    return id;
  };
  const isOff = (el: Element) =>
    (el as HTMLButtonElement).disabled === true ||
    attr(el, "aria-disabled") === "true" ||
    el.closest("fieldset:disabled") !== null;
  const describe = (el: Element, role: string): string => {
    const parts = [role];
    const name = nameOf(el);
    if (name) parts.push(`"${name}"`);
    parts.push(`[${refOf(el)}]`);
    if (isOff(el)) parts.push("disabled");
    if (
      (el as HTMLInputElement).checked === true ||
      attr(el, "aria-checked") === "true"
    )
      parts.push("checked");
    if (attr(el, "aria-selected") === "true") parts.push("selected");
    if (attr(el, "aria-pressed") === "true") parts.push("pressed");
    if (!/^(?:|false)$/.test(attr(el, "aria-current"))) parts.push("current");
    if (attr(el, "aria-expanded")) {
      const open = attr(el, "aria-expanded") === "true";
      parts.push(open ? "open" : "closed");
    }
    if (attr(el, "aria-invalid") === "true") parts.push("invalid");
    if (el instanceof HTMLAnchorElement) {
      if (/^https?:$/.test(el.protocol) && el.origin !== location.origin)
        parts.push("(other site)");
    } else if (el instanceof HTMLSelectElement) {
      const labels = [...el.options].map((option) => clean(option.label, 40));
      parts.push(
        `= "${clean(el.selectedOptions[0]?.label, 40)}" of ${labels
          .slice(0, 12)
          .map((label) => `"${label}"`)
          .join(", ")}${labels.length > 12 ? ` +${labels.length - 12}` : ""}`,
      );
    } else if (isField(el) && !/^(?:button|checkbox|radio|file)$/.test(role)) {
      if (isSecret(el)) parts.push(el.value ? "= hidden" : "(password)");
      else if (el.value) parts.push(`= "${clean(el.value, NAME_MAX)}"`);
    } else if (el instanceof HTMLElement && el.isContentEditable) {
      const text = clean(el.innerText, NAME_MAX);
      if (text) parts.push(`= "${text}"`);
    } else if (role === "slider" || role === "spinbutton") {
      const now = clean(
        attr(el, "aria-valuetext") || attr(el, "aria-valuenow"),
        40,
      );
      if (now) parts.push(`= ${now}`);
    }
    return parts.join(" ");
  };

  // ── Look ──

  const isShown = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true }) ||
    getComputedStyle(el).display === "contents";
  const onScreen = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.left < innerWidth
    );
  };
  const SKIP = new Set(
    "SCRIPT STYLE NOSCRIPT TEMPLATE HEAD LINK META OBJECT EMBED".split(" "),
  );
  const FRAMES = new Set(["IFRAME", "FRAME", "FENCEDFRAME", "PORTAL"]);

  const look = (): PageLook => {
    const found: { line: string; el: Element }[] = [];
    let text = "";
    let mark = "";
    let visits = 0;
    const add = (line: string, el: Element) => {
      if (found.at(-1)?.line !== line) found.push({ line, el });
    };
    const flush = (el: Element) => {
      const line = clean(text.replace(/^[\s|]+|[\s|]+$/g, ""), TEXT_MAX);
      text = "";
      if (line) add(mark + line, el);
    };
    const walk = (node: Node, block: Element): void => {
      if (++visits > VISITS_MAX) return;
      if (node.nodeType === Node.TEXT_NODE) {
        // A label's words are its control's name already.
        const control = node.parentElement?.closest("label")?.control;
        if (!control || !isShown(control)) text += (node as Text).data;
        return;
      }
      if (!(node instanceof Element) || SKIP.has(node.tagName)) return;
      if (
        attr(node, "aria-hidden") === "true" ||
        node.hasAttribute("inert") ||
        !isShown(node)
      )
        return;
      const cell = node.tagName === "TD" || node.tagName === "TH";
      if (cell) text += " | ";
      if (FRAMES.has(node.tagName)) {
        flush(block);
        add("frame, not readable", node);
        return;
      }
      const role = roleOf(node);
      if (role) {
        flush(block);
        const group =
          node.querySelector(CONTROLS) !== null &&
          !/^(?:select|link|button)$/.test(role);
        add(describe(node, role), node);
        if (!group) return;
      } else if (node.tagName === "IMG" || attr(node, "role") === "img") {
        const name = nameOf(node);
        if (name) add(`image "${name}"`, node);
        return;
      } else if (node.tagName === "CANVAS") {
        add("canvas", node);
        return;
      } else if (node.tagName === "svg") return;
      else if (/^(?:alert)?dialog$/.test(attr(node, "role"))) {
        flush(block);
        const name = clean(
          byIds(node, "aria-labelledby") || attr(node, "aria-label"),
          NAME_MAX,
        );
        add(name ? `dialog "${name}"` : "dialog", node);
      }
      const inline =
        cell ||
        /^(?:inline|contents|ruby)/.test(getComputedStyle(node).display);
      const heading =
        /^H[1-6]$/.test(node.tagName) || attr(node, "role") === "heading";
      if (!inline) flush(block);
      const before = mark;
      if (heading) mark = "# ";
      const within = inline ? block : node;
      const children = node.shadowRoot
        ? node.shadowRoot.childNodes
        : node instanceof HTMLSlotElement && node.assignedNodes().length
          ? node.assignedNodes({ flatten: true })
          : node.childNodes;
      for (const child of children) walk(child, within);
      if (!inline) flush(within);
      mark = before;
    };
    // An open modal is all a person could use.
    const modals = [
      ...document.querySelectorAll("dialog:modal,[aria-modal=true]"),
    ].filter(isShown);
    const root = modals.at(-1) ?? document.body ?? document.documentElement;
    if (root) {
      walk(root, root);
      flush(root);
    }
    let lines = found.map(({ line }) => line);
    const size = (all: string[]) =>
      all.reduce((sum, line) => sum + line.length + 1, 0);
    const total = lines.length;
    if (lines.length > LINES_MAX || size(lines) > CHARS_MAX) {
      lines = found
        .filter(({ el }) => onScreen(el))
        .map(({ line }) => line)
        .slice(0, LINES_MAX);
      while (size(lines) > CHARS_MAX) lines.pop();
    }
    const doc = document.scrollingElement ?? document.documentElement;
    const rest = doc.scrollHeight - doc.clientHeight;
    const shownText = `${document.title} ${document.body?.innerText ?? ""}`;
    const query = [...new Set(new URLSearchParams(location.search).keys())];
    return {
      title: clean(document.title, NAME_MAX),
      // A query's values can be a key or a sign-in's: only its names.
      path: clean(
        location.pathname +
          (query.length ? `?${query.map((key) => `${key}=…`).join("&")}` : "") +
          (/^#!?\//.test(location.hash) ? location.hash : ""),
        200,
      ),
      lines,
      more: total - lines.length,
      next: state.next,
      secrets: filled.length + (redact(shownText) === shownText ? 0 : 1),
      scrolled: rest > 4 ? Math.round((doc.scrollTop / rest) * 100) : null,
    };
  };

  // ── Acts ──

  const no = (error: string, said?: string): PageAnswer => ({
    ok: false,
    error,
    ...(said ? { said } : {}),
  });
  const deepActive = (): Element | null => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return at;
  };
  const holds = (outer: Element, inner: Element | null): boolean => {
    for (let at: Node | null = inner; at; ) {
      if (at === outer) return true;
      at = at.parentNode ?? (at as ShadowRoot).host ?? null;
    }
    return false;
  };
  const at = (x: number, y: number): Element | null => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const show = (el: Element) => {
    const box = el.getBoundingClientRect();
    if (
      box.top < 0 ||
      box.left < 0 ||
      box.bottom > innerHeight ||
      box.right > innerWidth
    )
      el.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
  };
  /** `x`, `y` as they are seen: a pinched page shows a part of itself. */
  const seenAt = (x: number, y: number): PagePoint => {
    const { offsetLeft = 0, offsetTop = 0, scale = 1 } = visualViewport ?? {};
    return {
      x: (x - offsetLeft) * scale,
      y: (y - offsetTop) * scale,
      width: innerWidth,
      height: innerHeight,
    };
  };
  /** The middle of what shows of `el`, if any does. */
  const middle = (el: Element): PagePoint | undefined => {
    for (const box of el.getClientRects()) {
      const left = Math.max(0, box.left);
      const top = Math.max(0, box.top);
      const right = Math.min(innerWidth, box.right);
      const bottom = Math.min(innerHeight, box.bottom);
      if (right > left && bottom > top)
        return seenAt((left + right) / 2, (top + bottom) / 2);
    }
    return undefined;
  };
  /** Focus `el`; false when something took the focus elsewhere. */
  const focus = (el: Element) => {
    (el as HTMLElement).focus({ preventScroll: true });
    return deepActive() === el;
  };

  /** Where a press on `el` lands: a point of it that nothing covers. */
  const pressPoint = (el: Element) => {
    show(el);
    const boxes = [...el.getClientRects()].filter(
      (box) => box.width > 0 && box.height > 0,
    );
    let point: { x: number; y: number; hit: Element } | null = null;
    let cover: Element | null = null;
    for (const box of boxes.slice(0, 3))
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.2, 0.5],
        [0.8, 0.5],
        [0.5, 0.2],
        [0.5, 0.8],
      ] as const) {
        const x = box.left + box.width * fx;
        const y = box.top + box.height * fy;
        const hit = at(x, y);
        if (point || !hit) continue;
        if (holds(el, hit) || hit.closest("label")?.control === el)
          point = { x, y, hit };
        else cover ??= hit;
      }
    return { point, cover };
  };

  const press = (el: Element): PageAnswer => {
    if (el instanceof HTMLInputElement && el.type === "file")
      return no("A file is the user's to choose: ask them.");
    if (el instanceof HTMLSelectElement)
      return no("Use do: choose with the option's name.");
    const link = el.closest("a");
    if (link?.target && !/^_(?:self|top|parent)$/i.test(link.target))
      return no(
        link.origin === location.origin
          ? "It opens a new window. Use browser_open for its address instead:"
          : "It opens another site in a new window: that is the user's to do.",
        link.origin === location.origin
          ? clean(link.host + link.pathname, 200)
          : undefined,
      );
    const { point, cover } = pressPoint(el);
    if (!point)
      return no(
        !cover
          ? "It is not on screen."
          : FRAMES.has(cover.tagName)
            ? "A frame covers it."
            : "Something covers it:",
        cover && !FRAMES.has(cover.tagName)
          ? clean(
              cover.closest("[aria-label]")?.getAttribute("aria-label") ||
                (cover as HTMLElement).innerText,
              60,
            ) || cover.tagName.toLowerCase()
          : undefined,
      );
    const { x, y, hit } = point;
    const landed = seenAt(x, y);
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      detail: 1,
    };
    const pointer = (type: string, buttons = 0) =>
      hit.dispatchEvent(
        new PointerEvent(type, {
          ...init,
          detail: 0,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          buttons,
          button: /down|up/.test(type) ? 0 : -1,
          bubbles: !/enter/.test(type),
        }),
      );
    const mouse = (type: string, buttons = 0) =>
      hit.dispatchEvent(
        new MouseEvent(type, {
          ...init,
          buttons,
          bubbles: !/enter/.test(type),
        }),
      );
    pointer("pointerover");
    pointer("pointerenter");
    mouse("mouseover");
    mouse("mouseenter");
    pointer("pointermove");
    mouse("mousemove");
    const down = pointer("pointerdown", 1);
    if (down && mouse("mousedown", 1)) {
      let target: Element | null = hit;
      while (
        target &&
        !(target as HTMLElement).matches?.(
          "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]",
        )
      )
        target = target.parentElement;
      if (target) focus(target);
      else (deepActive() as HTMLElement | null)?.blur?.();
    }
    pointer("pointerup");
    if (down) mouse("mouseup");
    // The page may have drawn itself anew under the press.
    mouse("click");
    return { ok: true, at: landed };
  };

  const type = (el: Element, value: string): PageAnswer => {
    const PASSWORD =
      "That is a password field: only the user types there. Ask them to, and wait.";
    if (isSecret(el)) return no(PASSWORD);
    const editable = el instanceof HTMLElement && el.isContentEditable;
    if (!isField(el) && !editable) return no("It is not a text field.");
    if (isField(el)) {
      if (/^(?:button|submit|reset|image|checkbox|radio|file)$/.test(el.type))
        return no("It is not a text field.");
      if (el.readOnly) return no("The field is read only.");
    }
    show(el);
    if (!focus(el)) return no("The page moved the focus away from that field.");
    // The page's own focus handler ran: asked again.
    if (isSecret(el)) return no(PASSWORD);
    if (
      el instanceof HTMLInputElement &&
      /^(?:date|time|datetime-local|month|week|color|range)$/.test(el.type)
    ) {
      el.value = value;
      if (el.value !== value)
        return no(
          "Its format is another. It took:",
          clean(el.value, 40) || "nothing",
        );
      el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true };
    }
    if (isField(el)) el.select();
    else getSelection()?.selectAllChildren(el);
    document.execCommand(value ? "insertText" : "delete", false, value);
    if (isField(el) && el.value !== value && !isSecret(el))
      return {
        ok: true,
        note: "Done, but the field now reads:",
        said: clean(el.value, NAME_MAX) || "nothing",
      };
    return { ok: true };
  };

  const choose = (el: Element, wanted: string): PageAnswer => {
    if (!(el instanceof HTMLSelectElement))
      return no("It is not a select: press it, then press the option.");
    const same = (a: string) =>
      a.trim().toLowerCase() === wanted.trim().toLowerCase();
    const option =
      [...el.options].find(({ label }) => same(label)) ??
      [...el.options].find(({ value }) => same(value));
    if (!option) return no("It has no such option.");
    if (option.disabled) return no("That option is disabled.");
    show(el);
    focus(el);
    option.selected = true;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  };

  const key = (on: Element | null, combo: string): PageAnswer => {
    const parts = combo === "+" ? ["+"] : combo.split("+");
    const last = parts.pop() || "+";
    const name = last === "Space" ? " " : last;
    const target = on ?? deepActive() ?? document.body;
    if (FRAMES.has(target.tagName)) return no("The focus is in a frame.");
    const CODES: Record<string, number> = {
      Enter: 13,
      Escape: 27,
      " ": 32,
      Backspace: 8,
      Delete: 46,
      Home: 36,
      End: 35,
      PageUp: 33,
      PageDown: 34,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
    };
    const keyCode = CODES[name] ?? name.toUpperCase().charCodeAt(0);
    const init = {
      key: name,
      code: /^[a-z]$/i.test(name)
        ? `Key${name.toUpperCase()}`
        : /^\d$/.test(name)
          ? `Digit${name}`
          : last,
      keyCode,
      which: keyCode,
      shiftKey: parts.includes("Shift"),
      ctrlKey: parts.includes("Control"),
      altKey: parts.includes("Alt"),
      metaKey: parts.includes("Meta"),
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
    };
    const went = target.dispatchEvent(new KeyboardEvent("keydown", init));
    // What the browser itself would do, where a key made here does nothing.
    if (went && !parts.length && target.isConnected) {
      const button = target.closest("button,summary,a[href]");
      if (name === "Enter" && target instanceof HTMLInputElement) {
        const { form } = target;
        const submit = form
          ? [...form.elements].find(
              (el) =>
                (el instanceof HTMLButtonElement ||
                  el instanceof HTMLInputElement) &&
                /^(?:submit|image)$/.test(el.type),
            )
          : null;
        if (submit) (submit as HTMLElement).click();
        else form?.requestSubmit();
      } else if (
        button &&
        (name === "Enter" || (name === " " && button.tagName !== "A"))
      )
        (button as HTMLElement).click();
      else if (
        name === " " &&
        target instanceof HTMLInputElement &&
        /^(?:checkbox|radio)$/.test(target.type)
      )
        target.click();
      else if (name === "Enter" && target instanceof HTMLTextAreaElement)
        document.execCommand("insertLineBreak");
      else if (name === "Escape") {
        const open = [
          ...document.querySelectorAll<HTMLElement>(
            "dialog:modal,[popover]:popover-open",
          ),
        ].at(-1);
        if (open instanceof HTMLDialogElement) open.requestClose();
        else open?.hidePopover();
      }
    }
    if (target.isConnected)
      target.dispatchEvent(new KeyboardEvent("keyup", init));
    return { ok: true };
  };

  const scroll = (to: string): PageAnswer => {
    const doc = document.scrollingElement ?? document.documentElement;
    let box: Element = doc;
    if (doc.scrollHeight - doc.clientHeight < 4)
      for (
        let up = at(innerWidth / 2, innerHeight / 2);
        up;
        up = up.parentElement
      )
        if (
          up.scrollHeight - up.clientHeight > 4 &&
          /auto|scroll/.test(getComputedStyle(up).overflowY)
        ) {
          box = up;
          break;
        }
    const page = box.clientHeight * 0.85;
    const top =
      to === "top"
        ? 0
        : to === "bottom"
          ? box.scrollHeight
          : box.scrollTop + (to === "up" ? -page : page);
    const before = box.scrollTop;
    box.scrollTo({ top, behavior: "instant" });
    return box.scrollTop === before
      ? { ok: true, note: "It does not scroll further that way." }
      : { ok: true };
  };

  if (request.op === "look") return { ok: true, look: look() };
  if (request.op === "hidden-frames")
    return {
      ok: true,
      frames: [
        ...document.querySelectorAll<HTMLIFrameElement>("iframe,frame,object"),
      ].filter(
        (el) =>
          el.contentWindow && getComputedStyle(el).visibility === "hidden",
      ).length,
    };
  if (request.op === "clean")
    return { ok: true, said: clean(request.text, 200) };
  if (request.op === "has")
    return {
      ok: true,
      has: redact(document.body?.innerText ?? "")
        .replace(/\s+/g, " ")
        .toLowerCase()
        .includes(request.text.replace(/\s+/g, " ").toLowerCase()),
    };
  if (request.op === "quiet") {
    const { ms, max } = request;
    return new Promise((resolve) => {
      const done = () => {
        observer.disconnect();
        clearTimeout(still);
        clearTimeout(end);
        resolve({ ok: true });
      };
      let still = setTimeout(done, ms);
      const end = setTimeout(done, max);
      const observer = new MutationObserver(() => {
        clearTimeout(still);
        still = setTimeout(done, ms);
      });
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });
  }
  if (request.op === "scroll") return scroll(request.text);
  const el = request.ref ? state.refs.get(request.ref)?.deref() : null;
  if (request.ref) {
    if (!el?.isConnected)
      return no("That ref is no longer on the page. Call browser_look again.");
    if (!isShown(el)) return no("It is not shown now.");
    if (
      isOff(el) &&
      request.op !== "scroll-to" &&
      !(request.op === "point" && request.act === "scroll-to")
    )
      return no("It is disabled.");
  }
  // What an act answers, with where it was: measured before the page hears
  // of the act and may draw itself anew.
  const placed = (el: Element, act: () => PageAnswer): PageAnswer => {
    show(el);
    const spot = middle(el);
    const answer = act();
    return answer.ok && spot ? { ...answer, at: spot } : answer;
  };
  if (request.op === "key") {
    if (!el) return key(null, request.text);
    return placed(el, () =>
      focus(el) ? key(el, request.text) : no("It does not take keys."),
    );
  }
  if (!el) return no("A ref is needed.");
  if (request.op === "point" && request.act === "press") {
    const { point } = pressPoint(el);
    return { ok: true, ...(point ? { at: seenAt(point.x, point.y) } : {}) };
  }
  if (request.op === "press") return press(el);
  if (request.op === "type") return placed(el, () => type(el, request.text));
  if (request.op === "choose")
    return placed(el, () => choose(el, request.text));
  if (request.op === "point" && request.act === "other") show(el);
  else el.scrollIntoView({ block: "center", behavior: "instant" });
  const spot = middle(el);
  return { ok: true, ...(spot ? { at: spot } : {}) };
}
