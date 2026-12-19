import test from 'node:test';
import assert from 'node:assert/strict';
import {sourcePacket} from '../src/source-packet.ts';

test('files that fit are supplied whole', () => {
  assert.equal(sourcePacket({'a.js': 'one', 'b.js': 'two'}, 1000), '----- a.js -----\none\n----- b.js -----\ntwo\n');
});
