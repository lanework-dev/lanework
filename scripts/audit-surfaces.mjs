#!/usr/bin/env node
/**
 * The floating-surface gate (docs/standards/floating-surfaces.md): what opens
 * over the app takes its rim, shadow, ground and backdrop from
 * `components/ui/menu-surface.ts`, never from classes of its own.
 *
 * A class list may set none of those when it is on:
 *
 * - a popover, menu, select, preview card, dialog or palette, at a call site or
 *   in `components/ui/` (so a `shadcn add --overwrite` that brings the
 *   registry's own look back fails here);
 * - an element that takes one of the shared surfaces, or
 * - an `absolute` or `fixed` element drawn by hand on `bg-popover`, or with a
 *   shadow of `lg` or more.
 *
 * Size, spacing, place and corners stay free, and so do focus rings and
 * classes for what is inside it (`*:`, `[&_svg]:`).
 *
 * To let one through, say why in a comment in its class list, its tag or the
 * line above: `surface-ok: <reason>`. Every run prints them.
 */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = "apps/desktop/src";
const SHARED = "components/ui/menu-surface.ts";

/**
 * The components that open over the app, and Base UI's own parts. Not the
 * tooltip: it is black in both themes, on purpose.
 */
const FLOATING =
  /<(?:PopoverContent|PreviewCardContent|SelectContent|DialogContent|AlertDialogContent|CommandDialog|DialogOverlay|AlertDialogOverlay|\w*Menu(?:Sub)?Content|(?!Tooltip)\w+Primitive\.(?:Popup|Backdrop))\b/g;
const TAKES_SHARED = /\b(?:MENU|GLASS|SOLID|CHIP)_SURFACE\b|\bBACKDROP\b/;
const OWN_LOOK =
  /^(?:shadow|drop-shadow|inset-shadow|ring|inset-ring|border|bg|backdrop)(?:-|$)/;
const EXEMPT = /surface-ok:\s*([^\n*]+)/;

/** Where the string that starts at `at` ends, `${}` and all. */
function endOfString(text, at) {
  const quote = text[at];
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (quote === "`" && text.startsWith("${", i))
      i = endOfGroup(text, i + 1).end;
    else if (text[i] === quote) return i;
  }
  return text.length;
}

/**
 * Read code from the bracket at `at` to the one that closes it (or, with
 * `tag`, from a JSX tag's `<` to its `>`).
 *
 * @returns Where it ends, and the strings in it.
 */
function endOfGroup(text, at, tag = false) {
  const strings = [];
  let depth = tag ? 0 : 1;
  for (let i = at + 1; i < text.length; i++) {
    const char = text[i];
    if (text.startsWith("//", i)) i = text.indexOf("\n", i);
    else if (text.startsWith("/*", i)) i = text.indexOf("*/", i) + 1;
    else if (char === '"' || char === "'" || char === "`") {
      const end = endOfString(text, i);
      strings.push(text.slice(i + 1, end));
      i = end;
    } else if ("{([".includes(char)) depth++;
    else if ("})]".includes(char)) {
      if (--depth === 0 && !tag) return { end: i, strings };
    } else if (tag && depth === 0 && char === ">") return { end: i, strings };
  }
  return { end: text.length, strings };
}

/** The class list at `at`, the first character after `className=`. */
function classList(text, at) {
  if (text[at] === "{" || text[at] === "(") return endOfGroup(text, at);
  const end = endOfString(text, at);
  return { end, strings: [text.slice(at + 1, end)] };
}

/** `sm:hover:bg-card!` as its variants and what it sets. */
function parse(token) {
  const parts = token.split(/:(?![^[(]*[\])])/);
  return { variants: parts, base: parts.pop().replace(/^!|!$/g, "") };
}

/** The classes that draw a look of the element itself. */
function ownLook(classes) {
  return classes.filter((token) => {
    const { variants, base } = parse(token);
    return (
      OWN_LOOK.test(base) &&
      !variants.some((v) => /^\*|^\[&[^\]]*[\s_>+~]|focus/.test(v))
    );
  });
}

function drawnByHand(classes) {
  const bases = classes.map((token) => parse(token).base);
  return (
    bases.some((base) => base === "absolute" || base === "fixed") &&
    bases.some((base) => /^bg-popover(\/|$)|^shadow-(lg|xl|2xl)$/.test(base))
  );
}

const problems = [];
const exempt = [];

for (const file of globSync("**/*.{ts,tsx}", { cwd: ROOT }).sort()) {
  if (file === SHARED || /\.test\.tsx?$/.test(file)) continue;
  const text = readFileSync(join(ROOT, file), "utf8");
  if (!/class|bg-popover|_SURFACE|BACKDROP/.test(text)) continue;

  const tags = [...text.matchAll(FLOATING)].map(({ index }) => ({
    start: index,
    end: endOfGroup(text, index, true).end,
  }));
  /** @type {{start: number, end: number, strings: string[]}[]} */
  const lists = [];
  const inOne = (at) => lists.some(({ start, end }) => at > start && at < end);
  for (const match of text.matchAll(/\bclassName=(?=["{])|\bcn(?=\()/g)) {
    if (inOne(match.index)) continue;
    const read = classList(text, match.index + match[0].length);
    lists.push({ start: match.index, ...read });
  }
  // Class strings on their own: a constant, or an argument that is not `cn`'s.
  for (const match of text.matchAll(/"[^"\n]*"|`[^`\n]*`/g))
    if (!inOne(match.index))
      lists.push({
        start: match.index,
        end: match.index + match[0].length,
        strings: [match[0].slice(1, -1)],
      });

  for (const { start, end, strings } of lists) {
    const code = text.slice(start, end);
    const tag = tags.find((each) => start > each.start && start < each.end);
    // A constant of this file, used as a floating component's class list.
    const named = tag
      ? [...code.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)].flatMap(([name]) => {
          const at = text.search(new RegExp(`\\bconst ${name}\\s*=\\s*["\`]`));
          if (at < 0) return [];
          const quote = at + text.slice(at).search(/["`]/);
          return [text.slice(quote + 1, endOfString(text, quote))];
        })
      : [];
    const classes = [...strings, ...named].join(" ").split(/\s+/);
    if (!tag && !TAKES_SHARED.test(code) && !drawnByHand(classes)) continue;
    const found = ownLook(classes);
    if (!found.length) continue;

    const line = text.slice(0, start).split("\n").length;
    const above = text.split("\n").slice(Math.max(0, line - 2), line);
    const reason = EXEMPT.exec(
      `${above.join("\n")}\n${tag ? text.slice(tag.start, tag.end) : ""}\n${code}`,
    );
    const where = `${ROOT}/${file}:${line}`;
    if (reason) exempt.push(`${where}  ${reason[1].trim()}`);
    else problems.push(`${where}  ${found.join(" ")}`);
  }
}

if (exempt.length) {
  console.log(`surfaces: ${exempt.length} with a look of their own`);
  for (const each of exempt) console.log(`  ${each}`);
}
if (problems.length) {
  console.error(
    `${problems.length} floating surface(s) with a rim, shadow, ground or backdrop of their own — take it from components/ui/menu-surface.ts (docs/standards/floating-surfaces.md):\n`,
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log("surfaces OK — every floating surface takes the shared look");
