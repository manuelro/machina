import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse, stringify} from 'yaml';
import {createApp, type AgentFn} from '../src/factory/controller.js';
import {loadFailure} from '../src/factory/diagnosis.js';
import {freezeSource, FROZEN, repeatFailure, undelivered} from '../src/factory/original-failure.js';
import {cleanStorage} from '../src/factory/storage.js';
import {Settings} from '../src/factory/settings.js';

const root = fileURLToPath(new URL('..', import.meta.url)); const settings = Settings.parse({runtime: 'claude', limits: {cycles: 1, questions: 1, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
const big = Array.from({length: 4000}, (_, index) => `const row${index + 1} = 'value number ${index + 1}';`).join('\n');
const review = (evidence: string) => ({status: 'revise', issues: [], criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence}]});
/** A real run in which the reviewer asks for more source than the total review budget can hold. */
async function failedRun(use: (run: string, project: string, runs: string) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-original-test-'))); const project = join(base, 'project'); const runs = join(base, 'runs'); process.env.FACTORY_RUNS_DIR = runs; let specifier = 0;
  const agent: AgentFn = async request => {
    const reply = request.role === 'builder' ? {status: 'ready_for_review', summary: 'Done', changed_files: ['pages/wall.ts'], commands: [], outcomes: [], gaps: [], question: '', reason: ''}
      : ++specifier === 1 ? {overview: {title: 'Wall', summary: 'Change it', stack: ['TypeScript'], reuses_existing_assets: true, assets_note: 'none'}, criteria: [{id: 'AC-01', title: 'Wall', description: 'Rows stay', scope: 'change', verification: 'source'}], assumptions: [],
        change_plan: {summary: 'Change', steps: ['Change'], changes: [{title: 'Change', module: 'wall', paths: ['pages/wall.ts'], action: 'modify', description: 'Change'}], preserved: ['Rows'], validation: ['Review'], risks: ['None']}} : review('Need pages/wall.ts:1000-4000 to decide.');
    return {version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .1, reason: null, model: 'm', usage: {input_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 1}, artifacts: request.artifacts, elapsed_seconds: 1} as Awaited<ReturnType<AgentFn>>;
  };
  try {
    await mkdir(join(project, 'pages'), {recursive: true}); await writeFile(join(project, 'pages/wall.ts'), big); await writeFile(join(project, 'pages/unrelated.ts'), 'export const secret = 1;\n'); await writeFile(join(project, 'package.json'), '{}');
    const report = await createApp('Change the wall', settings, new AbortController().signal, () => {}, {agent, externalProject: project}); assert.equal(report.status, 'verification_needed', report.reason);
    await use(report.runDirectory, project, runs);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(base, {recursive: true, force: true});}
}

test('a run that lacked source saves only what it needs, and fails the same way after the project changes', async () => failedRun(async (run, project, runs) => {
  assert.equal((await loadFailure(run))!.kind, 'source_did_not_fit'); assert.deepEqual((await readdir(join(run, FROZEN, 'files'), {recursive: true})).sort(), ['pages', 'pages/wall.ts']);
  const before = await repeatFailure(run, root); assert.equal(before.state, 'failing', before.text); assert.ok(before.size! > 0 && before.size! < 3001, String(before.size));
  await writeFile(join(project, 'pages/wall.ts'), 'rewritten'); assert.deepEqual(await repeatFailure(run, root), before);
  // Cleanup must not compress what the check reads by name.
  const old = new Date('2020-01-01'); await utimes(join(run, FROZEN, 'files/pages/wall.ts'), old, old); await cleanStorage({base: runs, settings: {max_total_gb: 2, compress_after_days: 0, min_free_disk_gb: 0}}); assert.deepEqual(await repeatFailure(run, root), before);
  // The lines that were supplied count as supplied, so the check can also pass.
  const file = join(run, FROZEN, 'evidence.yml'); const evidence = parse(await readFile(file, 'utf8')); await writeFile(file, stringify({...evidence, review: review('Need pages/wall.ts:3900-3910 to decide.'), wanted: [{path: 'pages/wall.ts', start: 3900, end: 3910}]})); assert.equal((await repeatFailure(run, root)).state, 'passing');
  await writeFile(join(run, FROZEN, 'files/pages/wall.ts'), 'tampered'); assert.match((await repeatFailure(run, root)).text, /saved copy of pages\/wall\.ts was changed/);
}));

test('an older run is saved later only if its files still match', async () => failedRun(async (run, project) => {
  await rm(join(run, FROZEN), {recursive: true}); assert.equal(await freezeSource(run), undefined); assert.ok((await readdir(run)).includes(FROZEN));
  await rm(join(run, FROZEN), {recursive: true}); await writeFile(join(project, 'pages/wall.ts'), `${big}\n// later`); assert.match((await freezeSource(run))!, /pages\/wall\.ts changed after the run/); assert.equal((await repeatFailure(run, root)).state, 'unavailable');
  assert.ok(!(await readdir(run)).some(name => name.startsWith('.self-heal')));
}));

test('missing lines are read from the text itself, in the right file', () => {
  const raw = 'a\nb\nc\nd'; const text = '\n----- x.ts (excerpts; 4 total lines) -----\n1: a\n2: b\n\n----- y.ts (excerpts; 4 total lines) -----\n3: c\n4: d\n';
  assert.equal(undelivered(text, 'x.ts', raw, [{start: 1, end: 4}]), 2); assert.equal(undelivered(text, 'z.ts', raw, [{start: 1, end: 9}]), 4); assert.equal(undelivered(`\n----- x.ts (${raw.length} chars, complete file) -----\n${raw}`, 'x.ts', raw, [{start: 1, end: 4}]), 0);
});
