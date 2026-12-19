import {oneLine} from './terminal_text.js';

// Lines that scroll above the window stay in the terminal's history and can never be
// redrawn, so screens measure themselves and choose a layout that fits.

/** Rows a text takes when wrapped at word boundaries. */
export function textRows(value: string, width: number): number {
  const room = Math.max(1, width); let rows = 1; let used = 0;
  for (const word of oneLine(value).split(' ')) {
    if (used && used + 1 + word.length > room) {rows++; used = 0;}
    used += (used ? 1 : 0) + word.length;
    if (used > room) {rows += Math.ceil(used / room) - 1; used = used % room || room;}
  }
  return rows;
}
export const listRows = (items: string[], width: number) => items.reduce((total, item) => total + textRows(item, width), 0);
