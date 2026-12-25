// FE-280: the source stamp Pick reads, `data-lw-src="apps/desktop/src/…:42"`.
//
// NOTE: Dev and Preview renderers only. `vite.config.ts` adds this plugin for
// the dev server and for `scripts/build.mjs --pick`; a release build never
// loads it, and `scripts/electron-builder.mjs` refuses to package a release
// whose renderer carries the attribute.
import { relative, sep } from "node:path";
import { type Plugin, parseSync } from "vite";

export const SOURCE_ATTRIBUTE = "data-lw-src";

/** The registry components: each spreads its props onto its own element. */
const UI_IMPORT = "#/components/ui/";

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string";

/** Call `visit` on `node` and everything under it. */
function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) walk(item, visit);
    } else if (isNode(value)) walk(value, visit);
  }
}

/**
 * `code` with the stamp on each JSX element that reaches the DOM, or null when
 * there is none.
 *
 * - Stamped: a host element (`<div>`), a `motion.` one, and a `components/ui`
 *   one. Any other component may not forward an attribute it does not know
 *   (a `Fragment` or a context provider warns about it), and what it draws is
 *   stamped in its own file.
 * - NOTE: Written first, before the element's own attributes, so a later
 *   `{...props}` wins: a `Button` names where it is used, not `button.tsx`.
 * - Nothing adds a line, so the line numbers of every other tool still hold.
 */
export function stampJsx(code: string, file: string): string | null {
  const { program, errors } = parseSync(file, code, { lang: "tsx" });
  // Left to the compiler, which reports it better.
  if (errors.length) return null;
  const root = program as unknown as Node;
  const ui = new Set<string>();
  for (const statement of root.body as Node[]) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = (statement.source as { value?: unknown }).value;
    if (typeof from !== "string" || !from.startsWith(UI_IMPORT)) continue;
    for (const specifier of statement.specifiers as Node[])
      ui.add((specifier.local as { name: string }).name);
  }
  const at: number[] = [];
  walk(root, (node) => {
    if (node.type !== "JSXOpeningElement") return;
    const name = node.name as Node;
    const stamped =
      name.type === "JSXIdentifier"
        ? /^[a-z]/.test(name.name as string) || ui.has(name.name as string)
        : name.type === "JSXMemberExpression" &&
          (name.object as { name?: string }).name === "motion";
    if (stamped) at.push(((node.typeArguments as Node | null) ?? name).end);
  });
  if (!at.length) return null;
  at.sort((a, b) => a - b);
  let line = 1;
  let read = 0;
  let out = "";
  for (const end of at) {
    const chunk = code.slice(read, end);
    line += chunk.split("\n").length - 1;
    out += `${chunk} ${SOURCE_ATTRIBUTE}=${JSON.stringify(`${file}:${line}`)}`;
    read = end;
  }
  return out + code.slice(read);
}

/**
 * Stamp every `.tsx` under `src`, with paths relative to `repo`.
 *
 * @param repo The repository's root: the stamp never says where it is.
 * @param src The renderer's own sources; nothing else is stamped.
 */
export function jsxSource(repo: string, src: string): Plugin {
  return {
    name: "lanework:jsx-source",
    // Before React's transform and the router's code splitting, on the file
    // as it was written.
    enforce: "pre",
    transform(code, id) {
      const path = id.split("?")[0] ?? "";
      if (!path.endsWith(".tsx") || !path.startsWith(src + sep)) return null;
      // A route's split half, built from the half already stamped.
      if (code.includes(`${SOURCE_ATTRIBUTE}=`)) return null;
      const file = relative(repo, path).split(sep).join("/");
      const stamped = stampJsx(code, file);
      return stamped === null ? null : { code: stamped, map: null };
    },
  };
}
