import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {SelfStore} from '../src/factory/self-store.js';
import {SELF_DAY, recentSelfSummaries, SelfRunSummary, selfSignals} from '../src/factory/self-signals.js';
import {readBoundedRunFile} from '../src/factory/run-files.js';
import {processStart} from '../src/factory/run-log.js';

const now = Date.parse('2026-12-18T12:00:00.000Z');
function summary(id = 'a', changes: Partial<SelfRunSummary> = {}): SelfRunSummary {
  return SelfRunSummary.parse({version: 1, id, time: new Date(now).toISOString(), finalized: true, mode: 'production',
    code: 'code1', prompts: null, runtime: 'codex', model: null, outcome: 'agent_reviewed', recoveryParent: null,
    failure: null, feedback: 'none', calls: {review_context: 0, browser_diagnosis: 0, attempted: 0, completed: 0, seconds: null},
    waitingSeconds: null, checkSeconds: null, knownCostUsd: null, unknownCostCalls: 0,
    references: [], referencesOmitted: false, coverageComplete: true, ...changes});
}
function retrieval(id = 'a', changes: Partial<SelfRunSummary> = {}) {
  return summary(id, {calls: {review_context: 3, browser_diagnosis: 0, attempted: 3, completed: 3, seconds: 6},
    references: [{run: id, artifact: 'messages.jsonl', observation: 'review_context'}], ...changes});
}
async function fixture(work: (directory: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'machina-self-')));
  try {await work(directory);} finally {await rm(directory, {recursive: true, force: true});}
}

test('Self thresholds use completed calls, distinct attempts and observed rejection', () => {
  const one = retrieval('one', {calls: {review_context: 2, browser_diagnosis: 0, attempted: 3, completed: 2, seconds: null}});
  assert.deepEqual(selfSignals([one], now), []);
  const ready = summary('ready', {calls: {review_context: 0, browser_diagnosis: 2, attempted: 3, completed: 2, seconds: 2}});
  const rejection = summary('rejected', {feedback: 'rejected'});
  const ignored = summary('unaccepted', {feedback: 'rejected', outcome: 'blocked'});
  const signals = selfSignals([retrieval(), ready, rejection, ignored], now);
  assert.deepEqual(new Set(signals.map(item => item.rule)), new Set(['review_retrieval', 'readiness_diagnosis', 'operator_rejection']));
  assert.equal(signals.find(item => item.rule === 'review_retrieval')!.count, 3);
  const failures = ['a', 'b', 'c'].map(id => summary(id, {failure: 'same', recoveryParent: id === 'a' ? null : 'a'}));
  assert.deepEqual(selfSignals(failures.slice(0, 2), now), []);
  assert.deepEqual(selfSignals([failures[0], failures[0], failures[1]], now), []);
  const [signal] = selfSignals(failures, now);
  assert.equal(signal.rule, 'recurring_failure'); assert.equal(signal.count, 3);
  assert.equal(signal.sharedRecovery, true); assert.equal(signal.referencesOmitted, true);
  assert.deepEqual(selfSignals(failures.map((run, i) => ({...run, code: `code${i}`})), now), []);
});

test('Self excludes demos, all replays, repairs, Self sessions, unknown identities and incomplete failures', () => {
  for (const mode of ['demo', 'replay', 'repair', 'self'] as const) assert.deepEqual(selfSignals([retrieval('a', {mode})], now), []);
  for (const code of [null, 'unknown']) assert.deepEqual(selfSignals([retrieval('a', {code})], now), []);
  assert.deepEqual(selfSignals(['a', 'b', 'c'].map(id => summary(id, {finalized: false, failure: 'same'})), now), []);
});

test('Self deterministic window/selection and explicit unknown fields', () => {
  const runs = Array.from({length: 120}, (_, i) => summary(String(i).padStart(3, '0')));
  assert.equal(recentSelfSummaries(runs, now).length, 100);
  assert.deepEqual(recentSelfSummaries(runs.reverse(), now, 20).map(run => run.id), Array.from({length: 20}, (_, i) => String(i).padStart(3, '0')));
  assert.deepEqual(recentSelfSummaries([summary('future', {time: new Date(now + 1).toISOString()}), summary('old', {time: new Date(now - 30 * SELF_DAY - 1).toISOString()})], now), []);
  assert.equal(recentSelfSummaries([summary('boundary', {time: new Date(now - 30 * SELF_DAY).toISOString()})], now).length, 1);
  assert.equal(summary().knownCostUsd, null); assert.equal(summary().calls.seconds, null);
  assert.equal(SelfRunSummary.safeParse({...summary(), checkSeconds: Infinity}).success, false);
  assert.equal(SelfRunSummary.safeParse({...summary(), references: [{run: 'a', artifact: '../private', observation: 'other'}]}).success, false);
});

test('Self cold start, replacement, deduplication, permissions and restart', async () => fixture(async root => {
  const directory = join(root, 'self'); const store = new SelfStore(directory);
  assert.equal((await store.read(now)).summaries.length, 0);
  await assert.rejects(stat(directory), {code: 'ENOENT'});
  await store.observe(retrieval('a', {finalized: false}), now);
  await store.observe(retrieval(), now);
  await store.observe(retrieval('a', {finalized: false}), now);
  const state = await new SelfStore(directory).read(now);
  assert.equal(state.summaries.length, 1); assert.equal(state.summaries[0].finalized, true);
  assert.equal(state.suggestions.length, 1); assert.deepEqual(state.suggestions[0].references, retrieval().references);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  for (const file of ['recent.json', 'suggestions.json']) assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
}));

test('Self dismissal and assessment need new runs, respect cooldown, and explain renewal', async () => fixture(async root => {
  for (const action of ['dismissed', 'assessed', 'deferred'] as const) {
    const store = new SelfStore(join(root, action)); await store.observe(retrieval(), now);
    const key = (await store.read(now)).suggestions[0].key;
    await store.disposition(key, action, now);
    await store.observe(retrieval(), now + 8 * SELF_DAY);
    assert.equal((await store.read(now + 8 * SELF_DAY)).suggestions[0].disposition, action);
    await store.observe(retrieval('b', {time: new Date(now + SELF_DAY).toISOString()}), now + SELF_DAY);
    assert.equal((await store.read(now + SELF_DAY)).suggestions[0].disposition, action);
    await store.observe(retrieval('b', {time: new Date(now + SELF_DAY).toISOString()}), now + 8 * SELF_DAY);
    const renewed = (await store.read(now + 8 * SELF_DAY)).suggestions[0];
    assert.equal(renewed.disposition, 'pending'); assert.equal(renewed.evidenceChanged, true);
    await store.observe(retrieval('b', {time: new Date(now + SELF_DAY).toISOString()}), now + 8 * SELF_DAY);
    assert.equal((await store.read(now + 8 * SELF_DAY)).suggestions[0].lastHint, renewed.lastHint);
  }
}));

test('Self code identity changes alone cannot revive a suppressed issue', async () => fixture(async root => {
  const store = new SelfStore(root); await store.observe(retrieval(), now);
  await store.disposition((await store.read(now)).suggestions[0].key, 'dismissed', now);
  await store.observe(retrieval('a', {code: 'code2'}), now + 8 * SELF_DAY);
  assert.ok((await store.read(now + 8 * SELF_DAY)).suggestions.every(item => item.disposition === 'dismissed'));
  await store.observe(retrieval('b', {code: 'code2', time: new Date(now + 8 * SELF_DAY).toISOString()}), now + 8 * SELF_DAY);
  assert.equal((await store.read(now + 8 * SELF_DAY)).suggestions.find(item => item.code === 'code2')!.disposition, 'pending');
  await store.observe(retrieval('b', {code: 'code2', time: new Date(now + 8 * SELF_DAY).toISOString()}), now + 9 * SELF_DAY);
  assert.equal((await store.read(now + 9 * SELF_DAY)).suggestions.find(item => item.code === 'code2')!.disposition, 'pending');
}));

test('Self preserves suppression records at suggestion capacity', async () => fixture(async root => {
  const store = new SelfStore(root);
  // Each run contributes three independently keyed signals; 34 observations fill 100 slots.
  for (let i = 0; i < 36; i++) await store.observe(retrieval(`r${i}`, {code: `code${i}`, feedback: 'rejected',
    calls: {review_context: 3, browser_diagnosis: 2, attempted: 5, completed: 5, seconds: null}}), now);
  const state = await store.read(now);
  assert.equal(state.suggestions.length, 100); assert.equal(state.coverageComplete, false);
  assert.ok((await stat(join(root, 'suggestions.json'))).size <= 256 * 1024);
  const key = state.suggestions[0].key; await store.disposition(key, 'dismissed', now);
  await store.observe(retrieval('extra', {code: 'extra'}), now);
  assert.equal((await store.read(now)).suggestions.find(item => item.key === key)!.disposition, 'dismissed');
}));

test('Self assessed watermarks detect more calls in the same run without reviving expired evidence', async () => fixture(async root => {
  const store = new SelfStore(root); await store.observe(retrieval(), now);
  const key = (await store.read(now)).suggestions[0].key;
  await store.disposition(key, 'assessed', now);
  await store.observe(retrieval('a', {calls: {review_context: 4, browser_diagnosis: 0, attempted: 4, completed: 4, seconds: 8}}), now + SELF_DAY);
  assert.equal((await store.read(now + SELF_DAY)).suggestions[0].disposition, 'assessed');
  await store.observe(retrieval('a', {calls: {review_context: 4, browser_diagnosis: 0, attempted: 4, completed: 4, seconds: 8}}), now + 8 * SELF_DAY);
  assert.equal((await store.read(now + 8 * SELF_DAY)).suggestions[0].disposition, 'pending');
  await store.disposition(key, 'assessed', now + 8 * SELF_DAY);
  await store.observe(summary('new', {time: new Date(now + 31 * SELF_DAY).toISOString()}), now + 31 * SELF_DAY);
  assert.deepEqual((await store.read(now + 31 * SELF_DAY)).suggestions, []);
}));

test('Self refuses incomplete state instead of losing suppression at cold start', async () => fixture(async root => {
  const store = new SelfStore(root); await store.observe(retrieval(), now);
  await rm(join(root, 'recent.json'));
  await assert.rejects(store.read(now), /incomplete store state/);
  await assert.rejects(store.observe(retrieval(), now), /incomplete store state/);
}));

test('Self rejects corrupt/versioned/oversized state rather than fabricating empty history', async () => fixture(async root => {
  const store = new SelfStore(root);
  for (const data of ['{', '{"version":2,"summaries":[]}', 'x'.repeat(256 * 1024 + 1)]) {
    await writeFile(join(root, 'recent.json'), data);
    await assert.rejects(store.read(now), /invalid recent.json/);
    await assert.rejects(store.observe(retrieval(), now), /invalid recent.json/);
    assert.equal(await readFile(join(root, 'recent.json'), 'utf8'), data);
  }
}));

test('Self skips a busy writer and recovers a stale process owner', async () => fixture(async root => {
  const store = new SelfStore(root);
  await writeFile(join(root, '.lock'), JSON.stringify({pid: process.pid, started: processStart(process.pid), token: 'b5d14c0c-427b-4e2f-9f32-c16919cb6b42'}));
  assert.deepEqual(await store.observe(retrieval(), now), {status: 'busy', coverageComplete: false});
  await writeFile(join(root, '.lock'), JSON.stringify({pid: process.pid, started: 'old owner', token: 'b5d14c0c-427b-4e2f-9f32-c16919cb6b42'}));
  assert.equal((await store.observe(retrieval(), now)).status, 'saved');
  const updates = await Promise.all(Array.from({length: 8}, (_, i) => store.observe(retrieval(`r${i}`), now)));
  assert.ok(updates.some(update => update.status === 'saved'));
  assert.ok(updates.some(update => update.status === 'busy'));
  assert.equal((await store.read(now)).suggestions.length, 1);
}));

test('Self store and bounded reader reject symlinks and escaping paths', async () => fixture(async root => {
  await mkdir(join(root, 'outside')); await writeFile(join(root, 'outside', 'secret'), 'private');
  await symlink(join(root, 'outside'), join(root, 'linked'));
  await assert.rejects(new SelfStore(join(root, 'linked')).observe(retrieval(), now), /real directories/);
  await symlink(join(root, 'outside', 'secret'), join(root, 'recent.json'));
  await assert.rejects(new SelfStore(root).read(now), /invalid recent.json/);
  for (const name of ['../outside/secret', '/secret', 'linked/secret', 'recent.json']) {
    await assert.rejects(readBoundedRunFile(root, name, {maxBytes: 100, deadline: Date.now() + 2000}));
  }
  assert.equal(await readFile(join(root, 'outside', 'secret'), 'utf8'), 'private');
}));

test('bounded evidence reader enforces decoded limits on plain/gzip, UTF-8 and missing files', async () => fixture(async root => {
  const data = 'é'.repeat(1024 * 1024);
  await writeFile(join(root, 'plain'), data); await writeFile(join(root, 'packed.gz'), gzipSync(data));
  for (const name of ['plain', 'packed']) {
    const result = await readBoundedRunFile(root, name, {maxBytes: 101, deadline: Date.now() + 2000});
    assert.equal(result.bytes, 101); assert.equal(result.text, 'é'.repeat(50)); assert.equal(result.truncated, true);
  }
  await writeFile(join(root, 'exact'), 'test');
  assert.deepEqual(await readBoundedRunFile(root, 'exact', {maxBytes: 4, deadline: Date.now() + 2000}), {text: 'test', bytes: 4, truncated: false, compressed: false});
  assert.equal((await readBoundedRunFile(root, 'exact', {maxBytes: 0, deadline: Date.now() + 2000})).truncated, true);
  await assert.rejects(readBoundedRunFile(root, 'absent', {maxBytes: 10, deadline: Date.now() + 2000}), {code: 'ENOENT'});
  await writeFile(join(root, 'broken.gz'), 'invalid gzip');
  await assert.rejects(readBoundedRunFile(root, 'broken', {maxBytes: 10, deadline: Date.now() + 2000}));
}));

test('bounded evidence reader honors deadline, cancellation and invalid limits', async () => fixture(async root => {
  await writeFile(join(root, 'file'), 'test');
  await assert.rejects(readBoundedRunFile(root, 'file', {maxBytes: 10, deadline: Date.now() - 1}), /deadline/);
  await assert.rejects(readBoundedRunFile(root, 'file', {maxBytes: -1, deadline: Date.now() + 1000}), /limits/);
  await assert.rejects(readBoundedRunFile(root, 'file', {maxBytes: 10, deadline: Date.now() + 1000, signal: AbortSignal.abort()}), {name: 'AbortError'});
}));

test('saved feedback produces an observed rejection signal and survives summary finalization', async () => fixture(async root => {
  const store = new SelfStore(root); await store.observe(summary('a', {finalized: false}));
  await store.feedback('a', true);
  assert.equal((await store.read()).suggestions.find(item => item.rule === 'operator_rejection')?.count, 1);
  await store.observe(summary('a'));
  const state = await store.read(); assert.equal(state.summaries[0].feedback, 'rejected');
  assert.ok(state.summaries[0].references.some(item => item.observation === 'rejection'));
  assert.equal(state.suggestions.find(item => item.rule === 'operator_rejection')?.count, 1);
}));

test('strict Self settings keep older configurations valid and cannot widen hard ceilings', async () => {
  const {Settings} = await import('../src/factory/settings.js');
  const configuration = {runtime: 'codex', limits: {cycles: 3, questions: 2, agent_seconds: 600, run_seconds: 2700, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}};
  assert.equal(Settings.parse(configuration).self, undefined);
  assert.deepEqual(Settings.parse({...configuration, self: {}}).self, {enabled: true, allowance_usd: .5});
  for (const self of [{allowance_usd: 0}, {allowance_usd: Infinity}, {limits: {calls: 3}}, {limits: {seconds: 181}}, {limits: {source_files: 17}}, {limits: {history_bytes: 1048577}}, {unknown: true}]) {
    assert.equal(Settings.safeParse({...configuration, self}).success, false);
  }
});
