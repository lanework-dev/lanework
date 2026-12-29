# Floating surfaces: one look, from one file

**Rule:** everything that opens over the app takes its rim, shadow, ground and
backdrop from
[`components/ui/menu-surface.ts`](../../apps/desktop/src/components/ui/menu-surface.ts).
A surface never writes those itself, at a call site or drawn by hand.

Two popovers side by side with two different shadows read as two apps. One file
also means one place to change the look.

## What to use

| Opening | Use | Look |
| --- | --- | --- |
| A menu, submenu, popover, picker, hover card | the component in `components/ui/`; it is right by default | Glass |
| A picker (a search over a list) in a popover | `<PopoverContent layout="list">` | Glass; `layout` is spacing only |
| A form, a question, a long text | `Dialog`, `AlertDialog`, `CommandDialog` | Solid, over the one backdrop |
| A sheet against an edge | `DialogContent`, or `SOLID_SURFACE`, with `rounded-none` | Solid |
| Something drawn by hand over a chat or a list | `cn(GLASS_SURFACE, "absolute …")` | Glass |
| The same, but it stays open beside one's work | `cn(SOLID_SURFACE, "absolute …")` | Solid |
| A small round button or pill over a list | `CHIP_SURFACE` with `rounded-full` | Solid, a smaller shadow |

A surface keeps its own size, padding, text size, place and corners.

## Glass needs a clear way to the page

- **Never fade glass in, or put it in something that fades.** Below full
  opacity, or under a `filter` or a `mask`, the blur has nothing to blur and
  the text behind shows sharp. `MENU_MOTION` moves and scales, and that is all.
- **Over a web page the glass is nearly solid.** A page can be white in the
  dark theme or black in the light one. `BrowserPages` marks the root while the
  Browser tab shows one, and the `over-page` variant (`app.css`) does the rest:
  a call site has nothing to do.

## Not covered by this rule

The dynamic island, toasts, the black tooltip, the agent's cursor over a page,
and cards that lie in the page (a permission, a proposal, a run).

## The gate

`node scripts/audit-surfaces.mjs` runs as part of `bun run lint` and so of
`bun run gate`. It fails on a `shadow-*`, `ring-*`, `border-*`, `bg-*` or
`backdrop-*` class on a floating component, on an element that takes a shared
surface, and on an `absolute` or `fixed` element drawn on `bg-popover` or with a
large shadow. It reads `components/ui/` too, so re-adding a component with the
shadcn CLI, which brings the registry's look back, fails as well.

An element that has to differ says why, in a comment in its class list or on
the line above: `surface-ok: <reason>`. Every run prints these; keep them few.

It reads class lists, not the screen: a surface built from other grounds
(`bg-card` with a small shadow) or styled through a prop still needs a review.
