import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {stringify} from 'yaml';
import type {Failure} from '../src/factory/diagnosis.js';
import {selfHealEvidence} from '../src/factory/self-heal-evidence.js';

const failure = {cause: 'missing_context', evidence: ['bundle-1-context.yml']} as Failure;
async function fixture(use: (run: string, source: string, raw: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'machina-heal-facts-')); const run = join(root, 'run'); const source = join(root, 'source');
  await mkdir(run); await mkdir(source); const raw = Array.from({length: 20}, (_, i) => `source content ${i}`).join('\n');
  await writeFile(join(source, 'wall.tsx'), raw);
  const metadata = {budget: 100000, used: 66017, included: [{path: 'wall.tsx', bytes: 23998,
    sha256: createHash('sha256').update(raw).digest('hex'), ranges: [{start: 1, end: 10}], missingRanges: [{start: 11, end: 15}, {start: 14, end: 20}]}], omitted: []};
  await writeFile(join(run, 'bundle-1-context.yml'), stringify(metadata));
  await writeFile(join(run, 'agent-review-1-before-context.yml'), stringify({issues: ['wall.tsx:11-20'], criteria: []}));
  try {await use(run, source, raw);} finally {await rm(root, {recursive: true, force: true});}
}

test('local facts answer the original open questions without sending app source', async () => fixture(async (run, source, raw) => {
  const packet = await selfHealEvidence(run, failure, source);
  const expected = raw.split('\n').slice(10).reduce((sum, line, i) => sum + `${i + 11}: ${line}\n`.length, 0);
  assert.match(packet.facts, /budget=100000, used=66017, unused=33983/);
  assert.match(packet.facts, /all missing ranges requested before follow-up=true/);
  assert.match(packet.facts, /current source matches=true/);
  assert.ok(packet.facts.includes(`missing lines=10, missing rendered characters=${expected}, fits unused character budget=true`));
  assert.deepEqual(packet.references, ['bundle-1-context.yml', 'agent-review-1-before-context.yml']);
  assert.ok(!packet.facts.includes('source content')); assert.ok(packet.facts.length < 1500); assert.equal(packet.postmortem, '');
}));

test('request timing is compared with the first review, not guessed from the final blocker', async () => fixture(async (run, source) => {
  await writeFile(join(run, 'agent-review-1-before-context.yml'), stringify({issues: ['wall.tsx:11-15'], criteria: []}));
  assert.match((await selfHealEvidence(run, failure, source)).facts, /all missing ranges requested before follow-up=false/);
  await rm(join(run, 'agent-review-1-before-context.yml'));
  const packet = await selfHealEvidence(run, failure, source);
  assert.match(packet.facts, /initial review unavailable/); assert.deepEqual(packet.references, ['bundle-1-context.yml']);
}));

test('changed, missing and escaping source cannot supply a stale size estimate', async () => fixture(async (run, source) => {
  await writeFile(join(source, 'wall.tsx'), 'changed');
  assert.match((await selfHealEvidence(run, failure, source)).facts, /current source matches=false.*missing rendered characters=unknown/);
  await rm(join(source, 'wall.tsx'));
  await symlink(join(run, 'bundle-1-context.yml'), join(source, 'wall.tsx'));
  assert.match((await selfHealEvidence(run, failure, source)).facts, /current source matches=unknown/);
  assert.match((await selfHealEvidence(run, failure)).facts, /missing rendered characters=unknown/);
}));

test('compressed metadata works and invalid or absent metadata is explicit', async () => fixture(async (run, source) => {
  const {readFile} = await import('node:fs/promises');
  await writeFile(join(run, 'bundle-1-context.yml.gz'), gzipSync(await readFile(join(run, 'bundle-1-context.yml'))));
  await rm(join(run, 'bundle-1-context.yml'));
  assert.match((await selfHealEvidence(run, failure, source)).facts, /unused=33983/);
  await rm(join(run, 'bundle-1-context.yml.gz'));
  assert.match((await selfHealEvidence(run, failure, source)).facts, /no saved follow-up/);
  await writeFile(join(run, 'bundle-1-context.yml'), 'budget: -10');
  assert.match((await selfHealEvidence(run, failure, source)).facts, /unavailable or invalid/);
}));

test('saved postmortem retains claim basis, is bounded and redacted', async () => fixture(async run => {
  const secret = 'sk-ant-' + 'a1'.repeat(12);
  await writeFile(join(run, 'postmortem.yml'), stringify({created: 'now', runtime: 'claude', model: 'm', cost_usd: .1, call: 'postmortem-call-1', rejected_citations: [],
    requested: 'banner', delivered: 'partial', causal_chain: [{claim: `Possible cause ${secret}`, basis: 'hypothesis', evidence: ['bundle-1-context.yml']}], contributing: [], prevention: [], open_questions: ['x'.repeat(5000)]}));
  const packet = await selfHealEvidence(run, failure);
  assert.match(packet.postmortem, /hypothesis: bundle-1-context.yml/); assert.ok(!packet.postmortem.includes(secret));
  assert.ok(packet.postmortem.length <= 2000); assert.ok(packet.references.includes('postmortem.yml'));
}));
