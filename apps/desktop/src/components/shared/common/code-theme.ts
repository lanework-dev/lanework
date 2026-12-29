// Code's colours everywhere in the app: `@pierre/diffs`' own two themes, each
// colour moved in lightness until it reads (FE-312). As shipped, 11 of the
// light theme's 17 colours are under 4.5:1 on white, operators at 1.8:1.
import {
  type DiffsThemeNames,
  registerCustomTheme,
  resolveTheme,
} from "@pierre/diffs";
import { legibleOn } from "#/lib/accent";

/**
 * The ground each theme is hardest to read on, a hair past it for rounding: an
 * emphasised word in a removed line (light, #f9ccca) and in an added one
 * (dark, #144b35). What passes there passes on every other line.
 */
const HARDEST_GROUND = { light: "#f9cac8", dark: "#154c36" } as const;

export const CODE_THEME = {
  light: "lanework-light",
  dark: "lanework-dark",
} satisfies Record<"light" | "dark", DiffsThemeNames>;

const HEX = /^#[0-9a-f]{6}$/i;

// NOTE: Registered on this page only. The app gives the viewer no worker pool;
// with one, the library resolves the themes here and sends them along.
for (const mode of ["light", "dark"] as const) {
  registerCustomTheme(CODE_THEME[mode], async () => {
    const { textmate } = await resolveTheme(`pierre-${mode}`, "shiki-js");
    if (!textmate) throw new Error(`pierre-${mode} has no TextMate theme`);
    // Some 250 rules share 17 colours: each is worked out once, as the first
    // diff waits for this.
    const moved = new Map<string, string>();
    const readable = (color: string) => {
      const known = moved.get(color);
      if (known) return known;
      const next = legibleOn(color, HARDEST_GROUND[mode]);
      moved.set(color, next);
      return next;
    };
    return {
      ...textmate,
      name: CODE_THEME[mode],
      settings: textmate.settings.map((rule) => {
        const color = rule.settings.foreground;
        if (!color || !HEX.test(color)) return rule;
        return {
          ...rule,
          settings: { ...rule.settings, foreground: readable(color) },
        };
      }),
    };
  });
}
