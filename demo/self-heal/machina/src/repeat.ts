import {readFile} from 'node:fs/promises';
import {sourcePacket} from './source-packet.ts';

// Builds the packet again for one saved file, and counts the lines about saving habits that it lacks.
const text = await readFile(process.argv[2], 'utf8'); const packet = sourcePacket({'app.js': text}, 100_000);
console.log(text.split('\n').filter(line => line.includes('localStorage') && !packet.includes(line)).length);
