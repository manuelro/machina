import test from 'node:test';
import assert from 'node:assert/strict';
import {sourcePacket} from '../src/source-packet.ts';

test('a file larger than the budget is supplied as an excerpt', () => {
  const packet = sourcePacket({'app.js': `const saved = 1;\n${'x'.repeat(500)}`}, 200);
  assert.match(packet, /app\.js \(excerpt/); assert.match(packet, /const saved = 1;/); assert.ok(packet.length <= 200);
});
