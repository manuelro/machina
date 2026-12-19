import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';
import {useState} from 'react';
import {render} from 'ink';
import {Editor, layout, MessageHistory, Recall} from '../src/cli/ui/editor.js';
import {TextField} from '../src/cli/ui/text-field.js';

/** The text with the cursor shown as |. */
const shown = (editor: Editor) => `${editor.text.slice(0, editor.at)}|${editor.text.slice(editor.at)}`;

test('words, lines and whole characters are moved over and deleted, and can be put back or undone', () => {
  const editor = new Editor('Fix the marquee-banner, please');
  editor.leftWord(); assert.equal(shown(editor), 'Fix the marquee-banner, |please'); editor.leftWord(); assert.equal(shown(editor), 'Fix the marquee-|banner, please');
  editor.deleteWordLeft(); editor.deleteWordLeft(); assert.equal(shown(editor), 'Fix |banner, please');
  editor.restore(); assert.equal(shown(editor), 'Fix the marquee-|banner, please'); // both words come back in order
  editor.rightWord(); editor.deleteToEnd(); assert.equal(shown(editor), 'Fix the marquee-banner|'); editor.home(); assert.equal(shown(editor), '|Fix the marquee-banner');
  editor.deleteWordRight(); editor.deleteRight(); assert.equal(shown(editor), '|the marquee-banner'); editor.undo(); editor.undo(); assert.equal(shown(editor), '|Fix the marquee-banner');
  editor.end(); editor.deleteToStart(); assert.equal(editor.text, ''); editor.undo(); assert.equal(shown(editor), 'Fix the marquee-banner|');
  const family = new Editor('añ👩‍👩‍👧'); family.deleteLeft(); assert.equal(family.text, 'añ'); family.left(); family.deleteRight(); assert.equal(shown(family), 'a|'); family.deleteRight(); assert.equal(family.text, 'a');
  const typed = new Editor(); for (const letter of 'one two') typed.insert(letter); typed.undo(); assert.equal(typed.text, 'one '); typed.undo(); assert.equal(typed.text, '');
  typed.insert('a\r\nb\tc\u0007'); assert.equal(typed.text, 'a b c');
});

test('long text wraps at words, and the cursor moves through its rows', () => {
  const text = 'alpha beta gamma delta'; const rows = layout(text, 12); assert.deepEqual(rows.map(row => text.slice(row.start, row.end)), ['alpha beta ', 'gamma delta']);
  assert.deepEqual(layout('abcdefgh', 5).map(row => 'abcdefgh'.slice(row.start, row.end)), ['abcd', 'efgh']); assert.equal(layout('漢字漢字', 5).length, 2); assert.equal(layout('a\nb', 10).length, 2); assert.deepEqual(layout('', 10), [{start: 0, end: 0}]);
  const editor = new Editor(text); assert.equal(editor.vertical(1, 12), false); assert.equal(editor.vertical(-1, 12), true); assert.equal(shown(editor), 'alpha beta| gamma delta');
  assert.equal(editor.vertical(-1, 12), false); assert.equal(editor.vertical(1, 12), true); assert.equal(shown(editor), 'alpha beta gamma delt|a');
});

test('the history keeps 50 messages in all, apart by kind and without repeats, and a walk keeps the draft and its edits', () => {
  const history = new MessageHistory(); history.add('path', '/project'); history.add('message', ' first '); history.add('message', 'first'); history.add('message', '  ');
  assert.deepEqual(history.of('message'), ['first']); assert.deepEqual(history.of('path'), ['/project']);
  for (let index = 1; index <= 50; index++) history.add('message', `message ${index}`);
  assert.equal(history.of('message').length, 50); assert.equal(history.of('message')[0], 'message 50'); assert.deepEqual(history.of('path'), []);
  const recall = new Recall(); const list = ['newest', 'older'];
  assert.equal(recall.step(list, 'draft', false), undefined); assert.equal(recall.step(list, 'draft', true), 'newest'); assert.equal(recall.step(list, 'newest, edited', true), 'older'); assert.equal(recall.step(list, 'older', true), undefined);
  assert.equal(recall.step(list, 'older', false), 'newest, edited'); assert.equal(recall.step(list, 'newest, edited', false), 'draft'); assert.equal(recall.step(list, 'draft', false), undefined);
  assert.equal(new Recall().step(list, 'newest', true), 'older'); // what is already in the field is not offered again
});

class Input extends PassThrough {
  isTTY = true; isRaw = false;
  setRawMode(value: boolean) {this.isRaw = value; return this;}
  ref() {return this;}
  unref() {return this;}
}
test('the field understands the codes that terminals send, also several at once', async () => {
  const input = new Input(); const output = Object.assign(new PassThrough(), {isTTY: true, columns: 60, rows: 20}); let drawn = ''; output.on('data', data => {drawn += data;});
  const history = new MessageHistory(); history.add('message', 'sent before'); let value = ''; const sent: string[] = [];
  function Host() {const [text, setText] = useState(''); value = text; return <TextField value={text} onChange={setText} onSubmit={line => {sent.push(line); setText('');}} width={40} history={history} kind="message" noColor/>;}
  const app = render(<Host/>, {stdin: input as unknown as NodeJS.ReadStream, stdout: output as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false});
  const write = async (data: string) => {input.write(data); await new Promise(resolve => setTimeout(resolve, 60));};
  try {
    await write('one two three'); await write('\x01'); await write('X'); assert.equal(value, 'Xone two three'); // Ctrl+A moves instead of typing an a
    await write('\x1b[3~'); assert.equal(value, 'Xne two three'); await write('\x7f'); assert.equal(value, 'ne two three'); // Delete works forward
    for (const [keys, expected] of [['\x1bf', 'ne| two three'], ['\x1b[1;3C', 'ne two| three'], ['\x1bb', 'ne |two three'], ['\x1b[1;5C', 'ne two| three'], ['\x1b\x1b[D', 'ne |two three'], ['\x1b[F', 'ne two three|'], ['\x1b[H', '|ne two three'], ['\x05', 'ne two three|']]) {
      await write(keys); await write('|'); assert.equal(value, expected); await write('\x7f');
    }
    await write('\x1b\x7f'); assert.equal(value, 'ne two '); await write('\x17'); assert.equal(value, 'ne '); await write('\x19'); assert.equal(value, 'ne two three'); await write('\x1f'); assert.equal(value, 'ne ');
    await write('\x1bx'); await write('\x14'); assert.equal(value, 'ne '); // unknown shortcuts type nothing
    await write('abc\x17\x15'); assert.equal(value, ''); await write('my draft');
    await write('\x1b[A'); assert.equal(value, 'sent before'); assert.match(stripVTControlCharacters(drawn), /sent before/); await write('\x1b[B'); assert.equal(value, 'my draft'); await write('\r'); assert.deepEqual(sent, ['my draft']);
  } finally {app.unmount();}
});
