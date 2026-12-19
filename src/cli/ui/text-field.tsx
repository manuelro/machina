import {useReducer, useRef, type RefObject} from 'react';
import {Box, Text, useInput} from 'ink';
import {Editor, layout, Recall, rowAt, type MessageHistory, type MessageKind} from './editor.js';
import {textStyle, type ThemeToken} from './theme.js';

/** For a screen that decides itself what the arrows do. Each returns false when the field had no use for the key. */
export type FieldArrows = {up(): boolean; down(): boolean};
type Props = {
  value: string; onChange: (value: string) => void; onSubmit: (value: string) => void; width: number; history: MessageHistory; kind: MessageKind;
  placeholder?: string; focus?: boolean; /** Shown and sent, but not edited. */ readOnly?: boolean; arrows?: RefObject<FieldArrows | null>; tone?: ThemeToken; noColor: boolean;
};
/** Control characters that arrive inside a chunk when keys are pressed faster than they are read. */
const control: Record<string, string> = {'\x01': 'a', '\x02': 'b', '\x05': 'e', '\x06': 'f', '\x0b': 'k', '\x15': 'u', '\x17': 'w', '\x19': 'y', '\x1f': '_'};

/** Every text field: editing keys as in a shell, and the messages sent earlier on the up arrow. */
export function TextField({value, onChange, onSubmit, width, history, kind, placeholder = '', focus = true, readOnly = false, arrows, tone = 'input', noColor}: Props) {
  const held = useRef<Editor>(undefined); const editor = held.current ??= new Editor(value); const recall = useRef(new Recall()).current;
  const seen = useRef(value); const [, redraw] = useReducer((count: number) => count + 1, 0);
  if (seen.current !== value) {seen.current = value; if (value !== editor.text) {editor.set(value); recall.reset();}}
  const apply = (action: () => void) => {const before = editor.text; action(); if (editor.text !== before) onChange(editor.text); redraw();};
  const walk = (older: boolean): boolean => {
    if (readOnly) return false; let moved = false;
    apply(() => {
      moved = editor.vertical(older ? -1 : 1, width); if (moved) return;
      const text = recall.step(history.of(kind), editor.text, older); if (text !== undefined) {editor.set(text); moved = true;}
    });
    return moved;
  };
  if (arrows) arrows.current = {up: () => walk(true), down: () => walk(false)};
  const shortcut = (name: string) => {
    if (name === 'a') editor.home(); else if (name === 'e') editor.end(); else if (name === 'b') editor.left(); else if (name === 'f') editor.right();
    else if (name === 'w') editor.deleteWordLeft(); else if (name === 'u') editor.deleteToStart(); else if (name === 'k') editor.deleteToEnd();
    else if (name === 'y') editor.restore(); else if (name === '_') editor.undo();
  };
  useInput((input, key) => {
    if (key.eventType === 'release' || key.tab || key.escape) return;
    if (key.return) {recall.reset(); onSubmit(editor.text); return;}
    if (key.upArrow || key.downArrow) {if (!arrows) walk(key.upArrow); return;}
    if (readOnly) return;
    const word = key.meta || key.ctrl;
    apply(() => {
      if (key.leftArrow) {if (word) editor.leftWord(); else editor.left();}
      else if (key.rightArrow) {if (word) editor.rightWord(); else editor.right();}
      else if (key.home) editor.home(); else if (key.end) editor.end();
      else if (key.backspace) {if (word) editor.deleteWordLeft(); else editor.deleteLeft();}
      else if (key.delete) {if (word) editor.deleteWordRight(); else editor.deleteRight();}
      else if (key.ctrl) shortcut(input);
      else if (key.meta) {const name = input.toLowerCase(); if (name === 'b') editor.leftWord(); else if (name === 'f') editor.rightWord(); else if (name === 'd') editor.deleteWordRight();}
      else for (const part of input.split(/([\x01\x02\x05\x06\x0b\x15\x17\x19\x1f\x7f\b])/)) {if (control[part]) shortcut(control[part]); else if (part === '\x7f' || part === '\b') editor.deleteLeft(); else editor.insert(part);}
    });
  }, {isActive: focus});
  const {text, at} = editor; const style = textStyle(tone, noColor);
  if (!text) return <Text {...textStyle('muted', noColor)}>{focus ? <><Text inverse>{placeholder[0] ?? ' '}</Text>{placeholder.slice(1)}</> : placeholder || ' '}</Text>;
  const rows = layout(text, width); const active = rowAt(rows, at);
  return <Box flexDirection="column">
    {rows.map((row, index) => {
      if (!focus || index !== active) return <Text key={index} {...style}>{text.slice(row.start, row.end) || ' '}</Text>;
      const under = [...new Intl.Segmenter().segment(text.slice(at, row.end))][0]?.segment ?? '';
      return <Text key={index} {...style}>{text.slice(row.start, at)}<Text inverse>{under || ' '}</Text>{text.slice(at + under.length, row.end)}</Text>;
    })}
  </Box>;
}
