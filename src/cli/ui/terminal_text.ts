import { stripVTControlCharacters } from "node:util";

// Copied from thesis-cli/src/cli/ui/chat_text.ts.
export function terminalText(value: string): string {
  return stripVTControlCharacters(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}
/** Safe text on one line, for anything an agent wrote that belongs in a list or heading. */
export const oneLine = (value: string) => terminalText(value).replace(/\s+/g, " ").trim();
