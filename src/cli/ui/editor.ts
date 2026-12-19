import {terminalText} from './terminal_text.js';

const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
const letter = /[\p{L}\p{N}\p{M}_]/u;
const wide = /\p{Emoji_Presentation}|\ufe0f|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/u;
const cells = (text: string) => [...graphemes.segment(text)].reduce((sum, {segment}) => sum + (wide.test(segment) ? 2 : 1), 0);
/** What is typed or pasted stays on one line. */
const clean = (input: string) => terminalText(input.replace(/\r\n?|[\n\t]/g, ' '));
const UNDO_LIMIT = 100;

export type Row = {start: number; end: number};
/** The rows as drawn: broken after spaces, or inside a word that is too long. One cell is kept free for the cursor. */
export function layout(text: string, width: number): Row[] {
  const limit = Math.max(1, width - 1); const rows: Row[] = []; let start = 0; let used = 0; let space = -1;
  for (const {segment, index} of graphemes.segment(text)) {
    if (segment === '\n' || segment === '\r\n') {rows.push({start, end: index}); start = index + segment.length; used = 0; space = -1; continue;}
    const size = wide.test(segment) ? 2 : 1;
    if (used + size > limit && index > start) {
      const cut = space > start ? space : index; rows.push({start, end: cut}); start = cut; used = cells(text.slice(start, index)); space = -1;
    }
    used += size; if (segment === ' ') space = index + 1;
  }
  return [...rows, {start, end: text.length}];
}
export const rowAt = (rows: Row[], at: number) => rows.reduce((found, row, index) => row.start <= at ? index : found, 0);

/** The text of one field and the cursor in it. Deleting by word or line keeps the text, so that it can be put back. */
export class Editor {
  at: number;
  private before: {text: string; at: number}[] = []; private killed = ''; private last: 'type' | 'kill' | '' = '';
  constructor(public text = '') {this.at = text.length;}
  /** Replaces everything, as when a message is recalled. There is nothing to undo after it. */
  set(text: string) {this.text = text; this.at = text.length; this.before = []; this.last = '';}
  private change(text: string, at: number, kind: 'type' | 'kill' | '') {
    if (!(kind === 'type' && this.last === 'type')) this.before = [...this.before, {text: this.text, at: this.at}].slice(-UNDO_LIMIT); // one step per word
    this.text = text; this.at = at; this.last = kind;
  }
  private move(at: number) {this.at = at; this.last = '';}
  private previous() {let found = 0; for (const {index} of graphemes.segment(this.text)) {if (index >= this.at) break; found = index;} return found;}
  private next() {for (const {index} of graphemes.segment(this.text)) if (index > this.at) return index; return this.text.length;}
  private wordLeft() {let at = this.at; while (at && !letter.test(this.text[at - 1])) at--; while (at && letter.test(this.text[at - 1])) at--; return at;}
  private wordRight() {let at = this.at; const {length} = this.text; while (at < length && !letter.test(this.text[at])) at++; while (at < length && letter.test(this.text[at])) at++; return at;}
  private lineStart() {return this.text.lastIndexOf('\n', this.at - 1) + 1;}
  private lineEnd() {const end = this.text.indexOf('\n', this.at); return end < 0 ? this.text.length : end;}
  private cut(from: number, to: number, keep: boolean) {
    if (from === to) return; const gone = this.text.slice(from, to);
    if (keep) this.killed = this.last !== 'kill' ? gone : from < this.at ? gone + this.killed : this.killed + gone; // several in a row come back together
    this.change(this.text.slice(0, from) + this.text.slice(to), from, keep ? 'kill' : '');
  }
  insert(input: string) {
    const text = clean(input); if (!text) return;
    this.change(this.text.slice(0, this.at) + text + this.text.slice(this.at), this.at + text.length, [...graphemes.segment(text)].length === 1 ? 'type' : '');
    if (text.endsWith(' ')) this.last = '';
  }
  left() {this.move(this.previous());}
  right() {this.move(this.next());}
  leftWord() {this.move(this.wordLeft());}
  rightWord() {this.move(this.wordRight());}
  home() {this.move(this.lineStart());}
  end() {this.move(this.lineEnd());}
  deleteLeft() {this.cut(this.previous(), this.at, false);}
  deleteRight() {this.cut(this.at, this.next(), false);}
  deleteWordLeft() {this.cut(this.wordLeft(), this.at, true);}
  deleteWordRight() {this.cut(this.at, this.wordRight(), true);}
  deleteToStart() {this.cut(this.lineStart(), this.at, true);}
  deleteToEnd() {this.cut(this.at, this.lineEnd(), true);}
  restore() {if (this.killed) this.change(this.text.slice(0, this.at) + this.killed + this.text.slice(this.at), this.at + this.killed.length, '');}
  undo() {const state = this.before.pop(); if (state) {this.text = state.text; this.at = state.at; this.last = '';}}
  /** Moves one drawn row, or returns false at the first or last one. */
  vertical(direction: -1 | 1, width: number): boolean {
    const rows = layout(this.text, width); const from = rowAt(rows, this.at); const row = rows[from + direction]; if (!row) return false;
    const column = cells(this.text.slice(rows[from].start, this.at)); let at = row.start;
    for (const {segment, index} of graphemes.segment(this.text.slice(row.start, row.end))) {if (cells(this.text.slice(row.start, row.start + index + segment.length)) > column) break; at = row.start + index + segment.length;}
    // The end of a wrapped row is the start of the next one, so stay on the last character.
    if (at === row.end && from + direction < rows.length - 1 && rows[from + direction + 1].start === row.end && at > row.start) {this.at = at; at = this.previous();}
    this.move(at); return true;
  }
}

export type MessageKind = 'message' | 'path' | 'note';
/** What the operator sent in this session. It is only in memory, and each kind of field recalls its own. */
export class MessageHistory {
  private sent: {kind: MessageKind; text: string}[] = [];
  constructor(private limit = 50) {}
  add(kind: MessageKind, input: string) {
    const text = input.trim(); if (!text || this.of(kind)[0] === text) return;
    this.sent = [...this.sent, {kind, text}].slice(-this.limit);
  }
  /** Newest first. */
  of(kind: MessageKind): string[] {return this.sent.filter(item => item.kind === kind).map(item => item.text).reverse();}
}
/** One walk through the history. The draft, and any edit made on the way, is still there when coming back. */
export class Recall {
  private index = -1; private left = new Map<number, string>();
  reset() {this.index = -1; this.left.clear();}
  /** `older` goes back in time. Returns undefined when there is nothing further. */
  step(list: string[], current: string, older: boolean): string | undefined {
    const at = (index: number) => this.left.get(index) ?? list[index] ?? ''; let index = this.index;
    do index += older ? 1 : -1; while (index >= 0 && index < list.length && at(index) === current);
    if (index >= list.length || index < -1) return undefined;
    this.left.set(this.index, current); this.index = index; return at(index);
  }
}
