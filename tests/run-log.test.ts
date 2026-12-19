import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {codeIdentity, describeError, isLive, openRunLog, parseRunLog, processStart, redact, RUN_LOG, unfinishedRuns} from '../src/factory/run-log.js';
import {compactIndex, readIndex, recordInIndex, RUN_INDEX, type IndexRecord} from '../src/factory/run-index.js';
import {cleanFinishedRun} from '../src/factory/storage.js';

async function folder(run: (base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'machina-log-'));
  try {await run(base);} finally {await rm(base, {recursive: true, force: true});}
}
const t = '2026-01-01T00:00:00.000Z';
const indexed = (id: string, extra: Partial<Extract<IndexRecord, {type: 'run'}>> = {}): IndexRecord => ({type: 'run', id, t, title: 'An app', outcome: 'error', reason: 'failed', cost_usd: 1,
  elapsed_seconds: 10, waiting_seconds: 1, contract_seconds: 2, cycles_used: 1, runtime: 'claude', commit: 'abc', code: 'def', ...extra});

test('events are ordered, placed in their step and readable only by the owner', async () => folder(async base => {
  const log = openRunLog(base, {id: 'run-1'});
  log.at('implementation', 1); log.event('call', {id: 'message-2'});
  log.error(Object.assign(new Error('Unexpected tools'), {kind: 'runtime_protocol'}), {ref: 'call-2/stdout.jsonl'});
  log.end('error', 'Unexpected tools'); log.event('late');
  const events = parseRunLog(await readFile(join(base, RUN_LOG), 'utf8'));
  assert.deepEqual(events.map(event => [event.seq, event.type]), [[1, 'run'], [2, 'call'], [3, 'error'], [4, 'end']]);
  assert.equal(events[0].pid, process.pid); assert.equal(events[0].step, undefined);
  assert.deepEqual([events[1].step, events[1].round], ['implementation', 1]);
  assert.equal(events[2].kind, 'runtime_protocol'); assert.match(String(events[2].stack), /run-log\.test/);
  assert.equal(events[3].intact, true);
  assert.equal((await stat(join(base, RUN_LOG))).mode & 0o777, 0o600);
}));

test('credentials are removed from every logged field', async () => folder(async base => {
  const env = {MY_API_KEY: 'plain-value-123456', SHORT_TOKEN: 'abc'};
  const safe = redact('plain-value-123456 abc Bearer abcdefgh12345 sk-ant-' + 'a1'.repeat(12) + ' https://me:hunter22@host/x password="correcthorse"', env);
  for (const secret of ['plain-value', 'abcdefgh12345', 'sk-ant', 'hunter22', 'correcthorse']) assert.ok(!safe.includes(secret), secret);
  assert.ok(safe.includes(' abc ') && safe.includes('@host/x'));
  const log = openRunLog(base, {});
  log.error(Object.assign(new Error('token=supersecretvalue', {cause: new Error('Bearer abcdefgh12345')}), {detail: 'ghp_abcdefghijklmnopqrstuvwxyz'}), {nested: [{url: 'http://u:passw0rd@h'}]});
  const text = await readFile(join(base, RUN_LOG), 'utf8');
  for (const secret of ['supersecretvalue', 'abcdefgh12345', 'ghp_', 'passw0rd']) assert.ok(!text.includes(secret), secret);
}));

test('an edited log is reported, and an unwritable one never throws', async () => folder(async base => {
  const log = openRunLog(base, {}); await appendFile(join(base, RUN_LOG), '{"seq":9,"type":"forged"}\n'); log.end('error', 'x');
  assert.equal(parseRunLog(await readFile(join(base, RUN_LOG), 'utf8')).at(-1)!.intact, false);
  const failures: string[] = []; const missing = openRunLog(join(base, 'missing'), {}, message => failures.push(message));
  missing.event('step'); missing.error(new Error('x')); missing.end('error', 'x');
  assert.equal(failures.length, 1); assert.match(failures[0], /Run log unavailable/);
}));

test('errors keep their kind, cause and explanatory output', () => {
  assert.equal(describeError(Object.assign(new Error('no space'), {code: 'ENOSPC'})).kind, 'ENOSPC');
  assert.equal(describeError(new TypeError('x')).kind, 'TypeError');
  assert.equal(describeError('plain').message, 'plain');
  assert.equal(describeError(new Error('outer', {cause: new Error('inner')})).cause, 'inner');
});

test('only a stopped process without a final event counts as unfinished', async () => folder(async base => {
  const write = async (name: string, lines: object[], tail = '') => {await mkdir(join(base, name)); await writeFile(join(base, name, RUN_LOG), lines.map(line => JSON.stringify(line) + '\n').join('') + tail);};
  const first = (pid: number, started: string | null) => ({t, seq: 1, type: 'run', pid, started});
  await write('killed', [first(process.pid, 'a different start time'), {t, seq: 2, type: 'call'}], '{"t":"partial');
  await write('live', [first(process.pid, processStart(process.pid)!)]);
  await write('ended', [first(1, null), {t, seq: 2, type: 'end'}]);
  await mkdir(join(base, 'before-the-logger')); await writeFile(join(base, 'before-the-logger', 'report.yml'), 'status: error');
  const found = await unfinishedRuns(base);
  assert.deepEqual(found.map(run => run.directory), [join(base, 'killed')]); assert.equal(found[0].events.length, 2);
  assert.equal(isLive([], () => 'x'), false);
}));

test('the running code is identified without assuming a Git commit', async () => {
  const {commit, code} = await codeIdentity();
  assert.match(code, /^[a-f0-9]{16}$/); assert.match(commit, /^([a-f0-9]{40}|unknown)$/);
});

test('index records combine by run, ignore damaged lines and survive compaction', async () => folder(async base => {
  for (const record of [indexed('a'), indexed('b', {cause: 'limit'}), {type: 'feedback', id: 'a', t, text: 'wrong page'}, {type: 'pin', id: 'a', t, pinned: true}, {type: 'pin', id: 'b', t, pinned: true},
    {type: 'pin', id: 'b', t, pinned: false}, {type: 'evicted', id: 'b', t}, {type: 'resolved', id: 'f1', t: '2026-01-01T00:00:00.000Z', test: 'tests/first.test.ts'}, {type: 'resolved', id: 'f1', t, test: 'tests/x.test.ts'}] as IndexRecord[]) assert.equal(recordInIndex(base, record), true);
  await appendFile(join(base, RUN_INDEX), '{"type":"run"}\nnot json\n');
  const check = async () => {
    const index = await readIndex(base);
    assert.deepEqual([...index.runs.keys()], ['a', 'b']);
    assert.equal(index.runs.get('a')!.feedback, 'wrong page'); assert.equal(index.runs.get('a')!.pinned, true);
    assert.equal(index.runs.get('b')!.pinned, undefined); assert.equal(index.runs.get('b')!.evicted, true); assert.equal(index.runs.get('b')!.cause, 'limit');
    assert.equal(index.resolved.get('f1')!.test, 'tests/x.test.ts'); assert.deepEqual(index.fixes.get('f1')!.map(fix => fix.test), ['tests/first.test.ts', 'tests/x.test.ts']);
  };
  await check(); assert.equal(await compactIndex(base), false); assert.equal(await compactIndex(base, 10), true); await check();
  assert.ok(!(await readFile(join(base, RUN_INDEX), 'utf8')).includes('not json'));
}));

test('cleanup removes packages and caches but keeps source, builds and anything behind a link', async () => folder(async base => {
  const run = join(base, 'run'); const outside = join(base, 'outside');
  const put = async (path: string) => {await mkdir(join(path, '..'), {recursive: true}); await writeFile(path, 'x');};
  for (const path of ['workspace/node_modules/a/index.js', 'workspace/packages/ui/node_modules/b.js', 'workspace/.next/cache/c', 'workspace/src/app.ts', 'workspace/package-lock.json',
    'check-1/node_modules/d.js', 'check-1/dist/index.html', 'check-1/dist/node_modules/e.js', 'source-1/app.ts', 'base-source/node_modules/f.js']) await put(join(run, path));
  await put(join(outside, 'node_modules', 'keep.js')); await symlink(outside, join(run, 'workspace', 'linked')); await symlink(outside, join(run, 'check-2'));
  await cleanFinishedRun(run);
  const exists = async (path: string) => Boolean(await stat(path).catch(() => undefined));
  for (const path of ['workspace/node_modules', 'workspace/packages/ui/node_modules', 'workspace/.next', 'check-1/node_modules']) assert.equal(await exists(join(run, path)), false, path);
  for (const path of ['workspace/src/app.ts', 'workspace/package-lock.json', 'check-1/dist/index.html', 'check-1/dist/node_modules/e.js', 'source-1/app.ts', 'base-source/node_modules/f.js']) assert.equal(await exists(join(run, path)), true, path);
  assert.equal(await exists(join(outside, 'node_modules', 'keep.js')), true);
  await cleanFinishedRun(join(base, 'absent'));
}));
