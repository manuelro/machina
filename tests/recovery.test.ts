import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, writeFile, rm, realpath, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {createApp, resumeApp, type AgentFn} from '../src/factory/controller.js';
import {listPastRuns} from '../src/factory/past-runs.js';
import {loadRecovery, listRecoverableRuns} from '../src/factory/recovery.js';
import {loadSavedRun} from '../src/factory/saved-run.js';
import {Settings} from '../src/factory/settings.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 60, allowance_usd: 5, minimum_call_usd: .25}});
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .01, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01});
const failure = (): RuntimeResult => ({...ok(null), status: 'limit_reached', reply: null, success_terminator: null, reason: 'Claude reached the remaining run budget'});
const contract = {
  overview: {title: 'Legacy value', summary: 'Set the value to two', stack: ['Python'], reuses_existing_assets: true, assets_note: 'Retain source'},
  criteria: [{id: 'AC-01', description: 'Value is two', verification: 'source', scope: 'change'}], assumptions: [],
  change_plan: {summary: 'Change value', steps: ['Update value.py'], changes: [{module: 'Value', paths: ['value.py'], action: 'modify', description: 'Set value'}], preserved: [], validation: ['Read source'], risks: []},
};
const submission = {status: 'ready_for_review', summary: 'Set value to two', changed_files: ['value.py'], commands: [], outcomes: [], gaps: [], question: '', reason: ''};
const accepted = {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'Current source sets value to two'}], issues: []};
async function fixture(run: (project: string, records: string) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-recovery-')));
  const project = join(base, 'legacy'); const records = join(base, 'records');
  await mkdir(project); await writeFile(join(project, 'value.py'), 'value = 1\n');
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = records;
  try {await run(project, records);} finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
}
async function interrupted(project: string) {
  let call = 0;
  return createApp('Set the legacy value to two', settings, new AbortController().signal, () => {}, {
    externalProject: project, confirm: async () => true,
    agent: async request => {
      call++;
      if (call === 1) return ok(contract);
      if (request.role === 'builder') {await writeFile(join(project, 'value.py'), 'value = 2\n'); return ok(submission);}
      return failure();
    },
  });
}

test('resume reuses the approved contract, reviews current files, and preserves original artifacts', async () => fixture(async project => {
  const original = await interrupted(project);
  const before = new Map(await Promise.all((await readdir(original.runDirectory, {withFileTypes: true})).filter(entry => entry.isFile()).map(entry => entry.name).map(async name => [name, await readFile(join(original.runDirectory, name))] as const)));
  const listed = await listRecoverableRuns(); assert.equal(listed.length, 1); assert.equal(listed[0].name, 'Legacy value');
  let calls = 0; let confirmed = false;
  const report = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {
    confirm: async preview => {assert.equal(calls, 0); assert.equal(preview.resuming, original.runDirectory); assert.deepEqual(preview.criteria, (await loadRecovery(original.report)).spec.criteria); confirmed = true; return true;},
    agent: async request => {calls++; assert.equal(confirmed, true); assert.equal(request.role, 'specifier'); assert.match(request.prompt, /value = 2/); return ok(accepted);},
    check: async () => {throw new Error('No external project build');},
  });
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(calls, 1);
  assert.equal(report.resumedFrom, original.runDirectory); assert.equal(report.externalProject, project);
  assert.equal(report.agent_calls, 1); assert.equal(report.known_cost_usd, .01); assert.equal(report.cycles_used, 1);
  assert.notEqual(report.runDirectory, original.runDirectory);
  for (const [name, data] of before) assert.deepEqual(await readFile(join(original.runDirectory, name)), data, name);
  assert.equal((await loadSavedRun(report.report)).resumedFrom, original.runDirectory);
  assert.deepEqual(await listRecoverableRuns(), []);
}));

test('a resumed verification repairs only after a current source defect is observed', async () => fixture(async project => {
  const original = await interrupted(project);
  await writeFile(join(project, 'value.py'), 'value = 7\n'); // Source can change after the original attempt.
  const roles: string[] = [];
  const agent: AgentFn = async request => {
    roles.push(request.role);
    if (roles.length === 1) {
      assert.match(request.prompt, /value = 7/);
      return ok({status: 'revise', criteria: [{id: 'AC-01', verdict: 'unmet', gap: 'none', evidence: 'value = 7 instead of two'}], issues: ['Set the current value to two']});
    }
    if (request.role === 'builder') {assert.match(request.prompt, /value = 7 instead of two/); await writeFile(join(project, 'value.py'), 'value = 2\n'); return ok(submission);}
    assert.match(request.prompt, /value = 2/); return ok(accepted);
  };
  const report = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {agent, confirm: async () => true});
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.deepEqual(roles, ['specifier', 'builder', 'specifier']);
}));

test('cancelling a recovery makes no model call and does not hide the recoverable parent', async () => fixture(async project => {
  const original = await interrupted(project);
  const report = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {
    confirm: async () => false, agent: async () => {throw new Error('No calls before explicit resume approval');},
  });
  assert.equal(report.status, 'interrupted'); assert.equal(report.agent_calls, 0);
  assert.equal((await listRecoverableRuns()).length, 1); assert.equal((await listRecoverableRuns())[0].file, original.report);
  // It did nothing, so it is counted on the run it would have resumed instead of being listed.
  const past = await listPastRuns(); assert.deepEqual(past.map(run => [run.directory, run.cancelledAttempts, run.resumable, run.continued]), [[original.runDirectory, 1, true, false]]);
}));

test('repeated recovery failures list only the latest usable attempt', async () => fixture(async project => {
  const original = await interrupted(project);
  const report = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {agent: async () => failure(), confirm: async () => true});
  assert.equal(report.status, 'limit_reached'); const list = await listRecoverableRuns();
  assert.equal(list.length, 1); assert.equal(list[0].file, report.report);
  const past = new Map((await listPastRuns()).map(run => [run.directory, run])); assert.equal(past.size, 2);
  assert.deepEqual([past.get(report.runDirectory)!.resumable, past.get(original.runDirectory)!.resumable, past.get(original.runDirectory)!.continued], [true, false, true]);
  await writeFile(original.report, '{'); assert.equal((await listPastRuns()).find(run => run.directory === original.runDirectory)!.state, 'unreadable'); // never hidden
}));

test('missing source, invalid contracts and contract-only runs are not recoverable', async () => fixture(async project => {
  const original = await interrupted(project);
  await writeFile(join(original.runDirectory, 'spec.yml'), stringify({...contract, criteria: []}));
  assert.deepEqual(await listRecoverableRuns(), []); await assert.rejects(loadRecovery(original.report));
  await writeFile(join(original.runDirectory, 'spec.yml'), stringify(contract));
  await rm(project, {recursive: true, force: true});
  await assert.rejects(loadRecovery(original.report), /no longer available/);
}));

test('generated projects resume on a fresh workspace and refresh required checks before review', async () => fixture(async (_project, records) => {
  const spec = {...contract, change_plan: undefined};
  let calls = 0;
  const checks: string[] = [];
  const check = async (workspace: string, run: string) => {
    checks.push(workspace); const snapshot = join(run, 'source-1'); await mkdir(snapshot); await writeFile(join(snapshot, 'value.py'), await readFile(join(workspace, 'value.py')));
    return {passed: true, buildPassed: true, snapshot, directory: run, dist: null, reason: 'Fixture check passed', commands: [], checks: []};
  };
  const original = await createApp('Make a value app', settings, new AbortController().signal, () => {}, {check,
    agent: async request => {
      if (++calls === 1) return ok(spec);
      if (request.role === 'builder') {await writeFile(join(request.workspace, 'value.py'), 'value = 2\n'); return ok(submission);}
      return failure();
    },
  });
  assert.equal(original.status, 'limit_reached', original.reason);
  const resumed = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {check,
    agent: async request => {assert.equal(request.role, 'specifier'); return ok(accepted);},
  });
  assert.equal(resumed.status, 'agent_reviewed', resumed.reason); assert.equal(checks.length, 2);
  assert.notEqual(resumed.latestWorkspace, original.latestWorkspace); assert.ok(resumed.latestWorkspace.startsWith(records));
  assert.equal(await readFile(join(original.latestWorkspace, 'value.py'), 'utf8'), 'value = 2\n');
}));


test('browser recovery refreshes saved plans and never accepts old assertions as current evidence', async () => fixture(async project => {
  const browserContract = {...contract, criteria: [{...contract.criteria[0], verification: 'browser'}]};
  const plan = {pages: [{path: '/', width: 1280, height: 800, reduced_motion: false, actions: [], assertions: [{purpose: 'acceptance', criterion_ids: ['AC-01'], selector: '#value', kind: 'text', property: '', expected: 'two', comparison: 'equals'}]}]};
  let initialCalls = 0; let sessions = 0; const stages: string[] = [];
  const server = async () => ({url: 'http://127.0.0.1:3033', pid: 123, project, owned: false, close: async () => {}});
  const browser = async () => {sessions++; return {close: async () => {}, run: async (_plan: unknown, round: number, stage: 'before' | 'after') => {
    stages.push(`${sessions}:${stage}`);
    return [{id: `session-${sessions}`, criterionIds: ['AC-01'], round, stage, timestamp: new Date().toISOString(), url: 'http://127.0.0.1:3033/',
      server: {pid: 123, project, owned: false}, viewport: {width: 1280, height: 800}, reducedMotion: false,
      action: 'text #value', expected: 'two', actual: 'two', outcome: 'passed' as const}];
  }};};
  const original = await createApp('Verify the web value', settings, new AbortController().signal, () => {}, {externalProject: project, server, browser,
    agent: async request => {
      initialCalls++;
      if (initialCalls === 1) return ok(browserContract);
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
      if (request.role === 'builder') return ok(submission);
      return failure();
    },
  });
  assert.equal(original.status, 'limit_reached', original.reason);
  let resumedCalls = 0;
  const resumed = await resumeApp(original.report, settings, new AbortController().signal, () => {}, {server, browser,
    agent: async request => {resumedCalls++; assert.equal(request.role, 'specifier'); assert.match(request.prompt, /session-2/); return ok(accepted);},
  });
  assert.equal(resumed.status, 'agent_reviewed', resumed.reason); assert.equal(resumedCalls, 1);
  assert.deepEqual(stages, ['1:before', '1:after', '1:after', '2:after']);
  assert.equal(resumed.browserEvidence?.length, 1); assert.equal(resumed.browserEvidence?.[0].id, 'session-2');
}));
