import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {readRunFile} from '../src/factory/run-files.js';
import {readIndex, recordInIndex} from '../src/factory/run-index.js';
import {processStart, RUN_LOG} from '../src/factory/run-log.js';
import {cleanStorage, GB, planStorage, requireDiskSpace} from '../src/factory/storage.js';
import {formatPlan} from '../src/cli/storage.js';

const limit = (bytes: number, days = 9999) => ({max_total_gb: bytes / GB, compress_after_days: days, min_free_disk_gb: 1});
type Saved = {status?: string; fingerprint?: string; day: number; live?: boolean; demo?: boolean; indexed?: boolean; baseApp?: string; bytes?: number};
async function fixture(work: (base: string, save: (id: string, run: Saved) => Promise<string>) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-storage-'))); const base = join(root, 'runs'); await mkdir(base);
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = base;
  const save = async (id: string, {status = 'error', fingerprint, day, live, demo, indexed = true, baseApp, bytes = 100_000}: Saved) => {
    const run = join(base, id); await mkdir(run, {recursive: true}); const t = new Date(Date.UTC(2026, 0, day)).toISOString();
    await writeFile(join(run, 'data.bin'), randomBytes(bytes));
    await writeFile(join(run, RUN_LOG), JSON.stringify({t, seq: 1, type: 'run', pid: process.pid, started: live ? processStart(process.pid) : 'other', ...(demo ? {demo} : {})}) + '\n' + (live ? '' : JSON.stringify({t, seq: 2, type: 'end'}) + '\n'));
    await writeFile(join(run, 'report.yml'), stringify({status, reason: 'x', runDirectory: run, transcript: join(run, 'transcript.md'), report: join(run, 'report.yml'), build: null, reviewedSource: null, latestWorkspace: join(run, 'workspace'), review: null, selfReported: null, buildPassed: null,
      cost_usd: 0, elapsed_seconds: 1, gaps: [], known_cost_usd: 0, unknown_cost_calls: 0, agent_calls: 1, agent_call_limit: 3, cycles_used: 0, cycles_limit: 3, questions_used: 0, questions_limit: 2, ...(demo ? {demo} : {}), ...(baseApp ? {baseApp: {runDirectory: baseApp, source: baseApp}} : {})}));
    if (indexed) recordInIndex(base, {type: 'run', id, t, title: id, outcome: status, reason: 'x', ...(fingerprint ? {fingerprint} : {}), cost_usd: 0, elapsed_seconds: 1, waiting_seconds: 0, contract_seconds: 0, cycles_used: 0, runtime: 'claude', commit: 'c', code: 'd'});
    return run;
  };
  try {await work(base, save);} finally {if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous; await rm(root, {recursive: true, force: true});}
}
const exists = async (path: string) => Boolean(await stat(path).catch(() => undefined));

test('the least valuable runs go first, oldest first, and repeats keep the first and latest two', async () => fixture(async (_base, save) => {
  for (const [id, run] of Object.entries<Saved>({rare: {day: 1, fingerprint: 'r'}, f1: {day: 2, fingerprint: 'f'}, f2: {day: 3, fingerprint: 'f'}, f3: {day: 4, fingerprint: 'f'}, f4: {day: 5, fingerprint: 'f'}, f5: {day: 6, fingerprint: 'f'},
    good2: {day: 8, status: 'agent_reviewed'}, good1: {day: 7, status: 'agent_reviewed'}, cancelled: {day: 9, status: 'interrupted'}, demo: {day: 10, demo: true, status: 'agent_reviewed'}})) await save(id, run);
  const plan = await planStorage({settings: limit(1)});
  assert.deepEqual(plan.remove.map(run => run.id), ['cancelled', 'demo', 'good1', 'good2', 'f2', 'f3', 'rare', 'f1', 'f4', 'f5']);
  const partial = await planStorage({settings: limit(plan.total - 1)}); assert.deepEqual(partial.remove.map(run => run.id), ['cancelled']);
  assert.deepEqual((await planStorage({settings: limit(plan.total)})).remove, []);
}));

test('cleanup removes only what was planned and keeps every index line', async () => fixture(async (base, save) => {
  await save('old', {day: 1, status: 'agent_reviewed', indexed: false}); const recent = await save('new', {day: 2, status: 'agent_reviewed'});
  const size = (await planStorage({settings: limit(1)})).runs[0].bytes;
  const result = (await cleanStorage({settings: limit(size * 1.5)}))!;
  assert.deepEqual(result.removed.map(run => run.id), ['old']); assert.equal(result.over, false);
  assert.equal(await exists(join(base, 'old')), false); assert.equal(await exists(recent), true);
  const index = await readIndex(base); assert.equal(index.runs.get('old')!.evicted, true); assert.equal(index.runs.get('new')!.evicted, undefined);
  assert.equal(await exists(join(base, '.storage.lock')), false);
}));

test('running, pinned, open and needed runs are never removed, and an excess is reported', async () => fixture(async (base, save) => {
  const parent = await save('parent', {day: 1}); await save('pinned', {day: 2, baseApp: parent}); await save('running', {day: 3, live: true}); const open = await save('open', {day: 4}); await save('plain', {day: 5});
  recordInIndex(base, {type: 'pin', id: 'pinned', t: '', pinned: true});
  const result = (await cleanStorage({settings: limit(1), keep: [open]}))!;
  assert.deepEqual(result.removed.map(run => run.id), ['plain']); assert.equal(result.over, true);
  assert.equal(result.plan.runs.find(run => run.id === 'parent')!.kept, 'needed by a kept run');
  assert.match(formatPlan(await planStorage({settings: limit(1), keep: [open]}), GB), /Kept runs alone are over the limit/);
}));

test('older runs, links and anything outside the folder are left alone', async () => fixture(async (base, save) => {
  const outside = join(base, '..', 'outside'); await mkdir(outside); await writeFile(join(outside, RUN_LOG), '{"t":"2026-01-01T00:00:00Z","seq":1,"type":"run"}\n'); await writeFile(join(outside, 'keep'), 'x');
  await symlink(outside, join(base, 'linked')); await mkdir(join(base, 'before')); await writeFile(join(base, 'before', 'report.yml'), 'status: error');
  const run = await save('run', {day: 1}); await symlink(outside, join(run, 'link'));
  const result = (await cleanStorage({settings: limit(1)}))!;
  assert.deepEqual(result.removed.map(item => item.id), ['run']); assert.equal(result.plan.older.count, 1);
  assert.equal(await exists(join(outside, 'keep')), true); assert.equal(await exists(join(base, 'before', 'report.yml')), true);
}));

test('older evidence is compressed and still readable; reports, images and source are not', async () => fixture(async (base, save) => {
  const run = await save('run', {day: 1}); const fresh = await save('fresh', {day: 1, live: true}); const text = 'evidence\n'.repeat(2000);
  for (const name of ['call-1', 'workspace', 'browser']) await mkdir(join(run, name));
  for (const name of ['messages.jsonl', 'call-1/stdout.jsonl', 'workspace/app.ts', 'browser/a.png', 'spec.yml']) await writeFile(join(run, name), text);
  await writeFile(join(run, 'small.yml'), 'a: 1'); await writeFile(join(fresh, 'messages.jsonl'), text);
  assert.equal((await cleanStorage({settings: limit(GB, 1)}))!.compressed, 1);
  for (const name of ['messages.jsonl', 'call-1/stdout.jsonl']) {assert.equal(await exists(join(run, name)), false); assert.equal(await exists(join(run, `${name}.gz`)), true); assert.equal(await readRunFile(run, name), text);}
  for (const name of ['workspace/app.ts', 'browser/a.png', 'spec.yml', 'report.yml', 'small.yml', RUN_LOG]) assert.equal(await exists(join(run, name)), true, name);
  assert.equal(await exists(join(fresh, 'messages.jsonl')), true); assert.equal(await exists(join(base, 'index.jsonl')), true);
}));

test('only one process cleans at a time, and a dead holder does not block it', async () => fixture(async (base, save) => {
  await save('run', {day: 1}); const lock = join(base, '.storage.lock');
  await writeFile(lock, JSON.stringify({pid: process.pid, started: processStart(process.pid)}));
  assert.equal(await cleanStorage({settings: limit(1)}), undefined); assert.equal(await exists(join(base, 'run')), true);
  await writeFile(lock, JSON.stringify({pid: process.pid, started: 'another process'}));
  assert.equal((await cleanStorage({settings: limit(1)}))!.removed.length, 1);
}));

test('a short disk is cleaned once, then blocks the run with the reason', async () => fixture(async (base, save) => {
  await save('run', {day: 1}); const settings = limit(1);
  let calls = 0; await requireDiskSpace({settings}, async () => {calls++; return 2 * GB;}); assert.equal(calls, 1); assert.equal(await exists(join(base, 'run')), true);
  await requireDiskSpace({settings}, async () => ++calls === 2 ? 0 : 2 * GB); assert.equal(await exists(join(base, 'run')), false);
  await assert.rejects(requireDiskSpace({settings}, async () => 0.5 * GB), /Only 0\.5 GB is free; Machina needs 1\.0 GB/);
  assert.ok((await readFile(join(base, 'index.jsonl'), 'utf8')).includes('evicted'));
}));
