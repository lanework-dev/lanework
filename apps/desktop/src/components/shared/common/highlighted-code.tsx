import {
  type DiffsThemeNames,
  getHighlighterIfLoaded,
  getSharedHighlighter,
  type SupportedLanguages,
  type ThemedToken,
} from "@pierre/diffs";
import { Fragment, useEffect, useState } from "react";
import { useDark } from "#/hooks/use-dark";
import { CODE_THEME } from "./code-theme";

const THEMES: DiffsThemeNames[] = [CODE_THEME.dark, CODE_THEME.light];

function highlightSync(
  text: string,
  lang: string | null,
  theme: DiffsThemeNames,
): ThemedToken[][] | null {
  if (!lang) return null;
  const loaded = getHighlighterIfLoaded({
    theme,
    lang: lang as SupportedLanguages,
  });
  if (!loaded) return null;
  try {
    return loaded.codeToTokens(text, {
      lang,
      theme,
      tokenizeMaxLineLength: 2_000,
    }).tokens;
  } catch {
    return null;
  }
}

/** Code in its language's colours, for inside a `<code>`; plain until read. */
export function HighlightedCode({
  text,
  lang,
}: {
  text: string;
  /** A Shiki language, or null for plain text. */
  lang: string | null;
}) {
  const theme: DiffsThemeNames = useDark() ? CODE_THEME.dark : CODE_THEME.light;
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(() =>
    highlightSync(text, lang, theme),
  );

  useEffect(() => {
    const sync = highlightSync(text, lang, theme);
    if (sync) {
      setTokens(sync);
      return;
    }
    if (!lang) {
      setTokens(null);
      return;
    }
    let live = true;
    void getSharedHighlighter({
      themes: THEMES,
      langs: [lang as SupportedLanguages],
      // NOTE: The JS highlighter, not wasm — the window's CSP blocks wasm.
      preferredHighlighter: "shiki-js",
    })
      .then((highlighter) => {
        if (!live) return;
        const result = highlighter.codeToTokens(text, {
          lang,
          theme,
          tokenizeMaxLineLength: 2_000,
        });
        setTokens(result.tokens);
      })
      .catch(() => {
        if (live) setTokens(null);
      });
    return () => {
      live = false;
    };
  }, [text, lang, theme]);

  if (!tokens) return text;
  return tokens.map((line, lineIndex) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: tokenized lines are positional.
    <Fragment key={lineIndex}>
      {lineIndex > 0 && "\n"}
      {line.map((token, tokenIndex) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens within a line are positional.
          key={tokenIndex}
          style={{
            color: token.color,
            fontStyle:
              token.fontStyle && token.fontStyle & 1 ? "italic" : undefined,
            fontWeight:
              token.fontStyle && token.fontStyle & 2 ? 600 : undefined,
          }}
        >
          {token.content}
        </span>
      ))}
    </Fragment>
  ));
}
