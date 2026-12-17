import type { ComponentProps } from "react";
import type { Text } from "ink";

type TextStyle = Pick<ComponentProps<typeof Text>, "color" | "dimColor">;

/** Terminal presentation tokens (Ink uses ANSI styles, not browser CSS).
 * Colors accept Ink names, #rrggbb, or rgb(r, g, b); undefined inherits the
 * terminal foreground. dimColor is ANSI faint, not a CSS opacity percentage.
 */
export const theme: Record<
  "text" | "user" | "assistant" | "notice" | "error" | "warning" |
  "success" | "heading" | "input" | "citation" | "sourceHeading" |
  "sourceReference" | "sourceMetadata" | "sourceSnippet" | "muted",
  TextStyle
> = {
  text: {},
  user: { color: "cyan" },
  assistant: { color: "blue" },
  notice: { color: "gray" },
  error: { color: "red" },
  warning: { color: "yellow" },
  success: { color: "green" },
  heading: { color: "blue" },
  input: { color: "cyan" },
  citation: { color: "green" },
  sourceHeading: { color: "green" },
  sourceReference: { color: "green" },
  sourceMetadata: { color: undefined, dimColor: false },
  // Evidence is primary reading content: keep it at full terminal brightness.
  sourceSnippet: { color: undefined, dimColor: false },
  muted: { dimColor: true },
};

export type ThemeToken = keyof typeof theme;

/** Apply NO_COLOR consistently to every presentation token. */
export function textStyle(token: ThemeToken, noColor = false): TextStyle {
  return noColor ? { color: undefined, dimColor: false } : theme[token];
}
