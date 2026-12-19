import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {createApp, type AgentFn, type ControllerDeps} from '../src/factory/controller.js';
import {loadFailure, recoverCrashes} from '../src/factory/diagnosis.js';
import type {BrowserObservation} from '../src/factory/evidence.js';
import {BrowserPlan} from '../src/factory/messages.js';
import {openBrowserSession} from '../src/factory/browser.js';
import {discoverProjectServer} from '../src/factory/project-server.js';
import {buildPacket, checkCitations, createPostmortem, loadPostmortem, PACKET_LIMIT, postmortemOffered} from '../src/factory/postmortem.js';
import {readIndex, recordInIndex} from '../src/factory/run-index.js';
import {describeError, parseRunLog, RUN_LOG, type LogEvent} from '../src/factory/run-log.js';
import {loadRunRecords, pinRun, recordFeedback} from '../src/factory/run-records.js';
import {listPastRuns} from '../src/factory/past-runs.js';
import {loadSavedRun} from '../src/factory/saved-run.js';
import {Settings} from '../src/factory/settings.js';
import {maintainStorage} from '../src/factory/storage.js';
import {resolveFailure} from '../src/cli/diagnose.js';
import {runAgent, type RuntimeResult} from '../src/runtime/bridge.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 30, allowance_usd: 5, minimum_call_usd: 0.25}});
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: 0.1, usage: {}, reason: null, artifacts: 'call', elapsed_seconds: 1});
const contract = {overview: {title: 'Value', summary: 'Change the value.', stack: ['Python'], reuses_existing_assets: true, assets_note: 'Keep the code'},
  criteria: [{id: 'AC-01', description: 'The value becomes two', scope: 'change', verification: 'source'}], assumptions: [],
  change_plan: {summary: 'Update value.py', steps: ['Update value.py'], changes: [{module: 'App', paths: ['value.py'], action: 'modify', description: 'Update the value'}], preserved: ['Other files'], validation: ['Review the source'], risks: []}};
const submission = {status: 'ready_for_review', summary: 'Updated.', changed_files: ['value.py'], commands: [], outcomes: [], gaps: [], question: '', reason: ''};
const accepted = {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'ok'}], issues: []};
const SECRET = 'planted-secret-value-1234';

async function fixture(work: (paths: {base: string; project: string; runs: string}) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-logger-'))); const project = join(base, 'project'); const runs = join(base, 'runs');
  const saved = {runs: process.env.FACTORY_RUNS_DIR, secret: process.env.PLANTED_TOKEN, self: process.env.MACHINA_SELF_DIR}; process.env.FACTORY_RUNS_DIR = runs; process.env.PLANTED_TOKEN = SECRET;
  process.env.MACHINA_SELF_DIR = join(base, 'self');
  try {await mkdir(project); await mkdir(runs); await writeFile(join(project, 'value.py'), 'value = 1\n'); await work({base, project, runs});}
  finally {
    if (saved.runs === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = saved.runs;
    if (saved.secret === undefined) delete process.env.PLANTED_TOKEN; else process.env.PLANTED_TOKEN = saved.secret;
    if (saved.self === undefined) delete process.env.MACHINA_SELF_DIR; else process.env.MACHINA_SELF_DIR = saved.self;
    await rm(base, {recursive: true, force: true});
  }
}
const sourceAgent = (project: string, prompts: string[] = []): AgentFn => async request => {
  prompts.push(request.prompt);
  if (request.role === 'builder') {await writeFile(join(project, 'value.py'), 'value = 2\n'); return ok(submission);}
  return ok(request.prompt.includes('value = 2') ? accepted : contract);
};
const run = (project: string, agent: AgentFn, deps: ControllerDeps = {}, signal = new AbortController().signal) => createApp('Change the value to two', settings, signal, () => {}, {externalProject: project, agent, confirm: async () => true, ...deps});
const events = async (directory: string) => parseRunLog(await readFile(join(directory, RUN_LOG), 'utf8'));

test('a delivered run leaves a log and an index line, and no failure files', async () => fixture(async ({project, runs}) => {
  const report = await run(project, sourceAgent(project)); assert.equal(report.status, 'agent_reviewed', report.reason);
  const log = await events(report.runDirectory); const last = log.at(-1)!;
  assert.deepEqual([log[0].type, last.type, last.status, last.intact], ['run', 'end', 'agent_reviewed', true]);
  assert.deepEqual(log.map(event => event.seq), log.map((_, index) => index + 1));
  assert.deepEqual(log.filter(event => event.type === 'call').map(event => event.step), ['contract', 'implementation', 'review']);
  assert.equal((await stat(join(report.runDirectory, RUN_LOG))).mode & 0o777, 0o600);
  const names = await readdir(report.runDirectory); assert.ok(!names.includes('failure.yml') && !names.includes('postmortem.yml'));
  const line = [...(await readIndex(runs)).runs.values()][0]; assert.equal(line.outcome, 'agent_reviewed'); assert.equal(line.cost_usd, report.cost_usd); assert.equal(line.cause, undefined);
}));

test('a failed call is diagnosed, listed and counted when it happens again', async () => fixture(async ({project}) => {
  const failing: AgentFn = async request => request.role === 'builder' ? {...ok(null), status: 'error', exit_code: 1, success_terminator: null, reason: `claude exited with ${SECRET}`} : ok(contract);
  const first = await run(project, failing); const second = await run(project, failing);
  const failure = (await loadFailure(second.runDirectory))!;
  assert.deepEqual([failure.outcome, failure.stage, failure.seen_before], ['error', 'implementation', 1]);
  assert.equal(failure.fingerprint, (await loadFailure(first.runDirectory))!.fingerprint);
  assert.deepEqual(failure.undelivered, [{id: 'AC-01', state: 'unproven', basis: 'none'}]);
  for (const name of [RUN_LOG, 'failure.yml']) assert.ok(!(await readFile(join(second.runDirectory, name), 'utf8')).includes(SECRET), name);
  assert.deepEqual((await listPastRuns()).map(item => item.directory), [second.runDirectory, first.runDirectory]);
}));

test('a cancelled run is logged without a diagnosis and keeps an optional reason', async () => fixture(async ({project, runs}) => {
  const report = await run(project, async () => ok(contract), {confirm: async () => false}); assert.equal(report.status, 'interrupted');
  assert.ok(!(await readdir(report.runDirectory)).includes('failure.yml'));
  await recordFeedback(report.runDirectory, 'too much scope'); const [line] = (await readIndex(runs)).runs.values();
  assert.deepEqual([line.outcome, line.feedback, line.cause], ['interrupted', 'too much scope', undefined]);
  assert.deepEqual((await listPastRuns()).map(item => [item.state, item.cause]), [['stopped', undefined]]);
}));

test('an error during setup still ends in a report, a log entry with its stack, and a diagnosis', async () => fixture(async ({project}) => {
  const report = await run(project, sourceAgent(project), {chat: {directory: '/nonexistent/chat', calls: [], exchanges: [], brief: {build: 'x', must: [], keep: [], leave_out: [], open: []}}});
  assert.equal(report.status, 'error'); assert.equal((await loadSavedRun(report.runDirectory)).status, 'error');
  const error = (await events(report.runDirectory)).find(event => event.type === 'error')!;
  assert.equal(error.terminal, true); assert.match(String(error.stack), /controller/); assert.equal((await loadFailure(report.runDirectory))!.stage, 'setup');
}));

const observation = (id: string, outcome: BrowserObservation['outcome'], stage: 'before' | 'after', round: number): BrowserObservation => ({id, criterionIds: ['AC-01'], round, stage, timestamp: '2026-01-01T00:00:00.000Z', url: 'http://127.0.0.1:3017/', server: {pid: 1, project: '/project', owned: false},
  viewport: {width: 1280, height: 800}, reducedMotion: false, purpose: undefined, action: 'visible h1', state: 'a state', checkKey: 'a key', // not the schema's field order, as in real captures
  expected: 'true', actual: outcome === 'blocked' ? 'Browser action could not complete' : 'true', outcome, ...(outcome === 'blocked' ? {error: `locator.waitFor: Timeout 4000ms exceeded ${SECRET}`} : {})});
test('original browser errors reach the log and the saved evidence, never a prompt', async () => fixture(async ({project}) => {
  const prompts: string[] = []; let captures = 0;
  const plan = BrowserPlan.parse({pages: [{path: '/', width: 1280, height: 800, reduced_motion: false, actions: [], assertions: [{purpose: 'acceptance', criterion_ids: ['AC-01'], selector: 'h1', kind: 'visible', property: '', expected: 'true', comparison: 'equals'}]}]});
  const agent: AgentFn = async request => {
    prompts.push(request.prompt);
    if (request.role === 'builder') return ok(submission);
    const fields = request.schema.properties as object; if ('pages' in fields) return ok('supersedes' in fields ? {...plan, supersedes: []} : plan);
    if ('verdict' in fields || 'overview' in fields) return ok({...contract, criteria: [{...contract.criteria[0], verification: 'browser'}]});
    return ok({status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'browser', evidence: 'not observed'}], issues: []});
  };
  const report = await run(project, agent, {server: async () => ({url: 'http://127.0.0.1:3017', project, owned: false, pid: 1, close: async () => {}}),
    browser: async () => ({close: async () => {}, run: async (_plan, round, stage) => [observation(`browser-${round}-${stage}-${++captures}-1`, 'blocked', stage, round)]})});
  const log = await readFile(join(report.runDirectory, RUN_LOG), 'utf8');
  assert.ok(captures > 0); assert.match(log, /locator\.waitFor: Timeout 4000ms exceeded \[redacted\]/);
  for (const prompt of prompts) assert.doesNotMatch(prompt, /locator\.waitFor/);
  const saved = await loadSavedRun(report.runDirectory); assert.deepEqual(saved.browserEvidence, JSON.parse(JSON.stringify(report.browserEvidence)));
  const text = parse(await readFile(report.report, 'utf8')); assert.equal(text.browserCaptures, captures); assert.equal(text.browserEvidence, undefined);
  // A capture that cannot be rebuilt must not cost the report its evidence: the next run loses its first capture.
  const lossy = await run(project, agent, {server: async () => ({url: 'http://127.0.0.1:3017', project, owned: false, pid: 1, close: async () => {}}),
    browser: async (_server, artifacts) => ({close: async () => {await rm(join(artifacts, '..', 'browser-capture-1.yml'), {force: true});}, run: async (_plan, round, stage) => [observation(`browser-${round}-${stage}-${++captures}-1`, 'blocked', stage, round)]})});
  const kept = parse(await readFile(lossy.report, 'utf8')); assert.equal(kept.browserCaptures, undefined); assert.equal(kept.browserEvidence.length, lossy.browserEvidence!.length);
}));

test('a browser that cannot start, a failing dev server and a broken bridge keep their own words, redacted', async () => fixture(async ({base, project}) => {
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH; process.env.PLAYWRIGHT_BROWSERS_PATH = join(base, 'no-browsers');
  await mkdir(join(project, 'node_modules', 'vite', 'bin'), {recursive: true});
  await writeFile(join(project, 'package.json'), JSON.stringify({type: 'commonjs', scripts: {dev: 'vite'}, devDependencies: {vite: '1'}}));
  for (const file of ['node_modules/vite/bin/vite.js', 'node_modules/.bin/vite']) {await mkdir(join(project, file, '..'), {recursive: true}); await writeFile(join(project, file), '#!/usr/bin/env node\nconsole.error("Port config is broken " + process.env.PLANTED_TOKEN); setTimeout(() => process.exit(1), 50);'); await chmod(join(project, file), 0o755);}
  await writeFile(join(project, 'node_modules/vite/package.json'), JSON.stringify({name: 'vite', version: '1.0.0', bin: {vite: 'bin/vite.js'}}));
  const python = join(base, 'fake-python'); await writeFile(python, '#!/bin/sh\ncat > /dev/null\necho "Traceback: no module named yaml $PLANTED_TOKEN" >&2\nexit 1\n'); await chmod(python, 0o755);
  try {
    const server = await discoverProjectServer(project, {signal: new AbortController().signal, seconds: 10, listeners: async () => []}).then(() => assert.fail('started'), describeError);
    assert.equal(server.kind, 'project_server'); assert.match(server.detail!, /Port config is broken \[redacted\]/); assert.doesNotMatch(server.message, /broken/);
    const bridge = await runAgent({version: 1, runtime: 'claude', role: 'specifier', prompt: 'x', schema: {type: 'object'}, workspace: base, artifacts: join(base, 'a'), timeout_seconds: 5}, {python}).then(() => assert.fail('ran'), describeError);
    assert.match(bridge.detail!, /no module named yaml \[redacted\]/); assert.doesNotMatch(bridge.message, /yaml/);
  } finally {if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH; else process.env.PLAYWRIGHT_BROWSERS_PATH = previous;}
  const script = join(base, 'launch.ts'); await writeFile(script, `import {openBrowserSession} from ${JSON.stringify(new URL('../src/factory/browser.ts', import.meta.url).pathname)};\nimport {describeError} from ${JSON.stringify(new URL('../src/factory/run-log.ts', import.meta.url).pathname)};\nopenBrowserSession({url: 'http://127.0.0.1:1', pid: 1, project: '/', owned: false, close: async () => {}}, ${JSON.stringify(join(base, 'shots'))}).then(() => {}, error => console.log(JSON.stringify(describeError(error))));\n`);
  const {execFile} = await import('node:child_process'); const {promisify} = await import('node:util');
  const {stdout} = await promisify(execFile)(process.execPath, ['--import', 'tsx', script], {cwd: new URL('..', import.meta.url).pathname, env: {...process.env, PLAYWRIGHT_BROWSERS_PATH: join(base, 'no-browsers')}});
  const launch = JSON.parse(stdout); assert.equal(launch.kind, 'browser_launch'); assert.match(launch.cause, /Executable doesn't exist/); assert.equal(typeof openBrowserSession, 'function');
}));

test('rejecting an accepted result gives it a diagnosis; pins and crashes are recorded', async () => fixture(async ({project, runs}) => {
  const report = await run(project, sourceAgent(project)); assert.equal((await loadRunRecords(report.runDirectory))!.canReject, true);
  await recordFeedback(report.runDirectory, 'wrong value'); await pinRun(report.runDirectory, true);
  const records = (await loadRunRecords(report.runDirectory))!;
  assert.match(records.log[0].text, /Started with claude/); assert.ok(records.log.some(line => /^Sent to the builder \(implementation\)/.test(line.text))); assert.match(records.log.at(-1)!.text, /^Ended: agent reviewed/);
  assert.deepEqual([records.failure!.kind, records.failure!.feedback, records.canReject, records.offerPostmortem, records.pinned], ['operator_rejected', 'wrong value', false, true, true]);
  const [rejected] = await listPastRuns(); assert.deepEqual([rejected.directory, rejected.state, rejected.pinned], [report.runDirectory, 'failed', true]);
  // A fix recorded later is shown beside the result, which stays what it was. One from before the run says nothing.
  const {fingerprint} = records.failure!; const fixed = async (t: string) => {recordInIndex(runs, {type: 'resolved', id: fingerprint, t, test: 'tests/x.test.ts'}); const [item] = await listPastRuns(); return [item.state, item.since];};
  assert.equal(rejected.since, undefined); assert.deepEqual(await fixed('2020-01-01T00:00:00.000Z'), ['failed', undefined]); assert.deepEqual(await fixed(new Date(Date.now() + 60_000).toISOString()), ['failed', 'repaired']);
  const saved = join(report.runDirectory, 'failure.yml'); await writeFile(saved, (await readFile(saved, 'utf8')) + 'returned: true\n'); assert.equal((await listPastRuns())[0].since, 'repaired'); // it had come back after an earlier fix, and was fixed again
  recordInIndex(runs, {type: 'reopened', id: fingerprint, t: new Date().toISOString()});
  const crashed = join(runs, 'crashed'); await cp(report.runDirectory, crashed, {recursive: true}); for (const name of ['report.yml', 'failure.yml']) await rm(join(crashed, name));
  const lines = (await readFile(join(crashed, RUN_LOG), 'utf8')).trim().split('\n').slice(0, -3); const first = JSON.parse(lines[0]); lines[0] = JSON.stringify({...first, started: 'before'}); await writeFile(join(crashed, RUN_LOG), lines.join('\n') + '\n');
  await maintainStorage({settings: {max_total_gb: 1, compress_after_days: 1, min_free_disk_gb: 1}}); assert.deepEqual(await recoverCrashes(runs), []);
  const found = (await listPastRuns()).find(item => item.directory === crashed)!; assert.deepEqual([found.state, found.hasReport, found.logged], ['failed', false, true]);
  assert.equal((await loadRunRecords(crashed))!.outcome, 'crashed');
}));

test('a demo failure is diagnosed and shown in the demo only, and never reaches a model', async () => fixture(async ({project}) => {
  const failing: AgentFn = async () => ({...ok(null), status: 'error', reason: 'x'});
  const demo = await run(project, failing, {demo: true}); const real = await run(project, failing);
  assert.equal((await loadRunRecords(demo.runDirectory))!.demo, true); assert.match((await loadRunRecords(demo.runDirectory))!.log[0].text, /scripted demo agents/);
  assert.deepEqual((await listPastRuns()).map(item => item.directory), [real.runDirectory]); assert.deepEqual((await listPastRuns(true)).map(item => item.directory), [demo.runDirectory]);
  assert.equal((await loadFailure(real.runDirectory))!.seen_before, 0); // the demo does not count as the same failure seen before
  await assert.rejects(createPostmortem(demo.runDirectory, settings, new AbortController().signal), /cannot be sent to a model/);
}));
test('replays are logged but never diagnosed', async () => fixture(async ({base, project}) => {
  const report = await run(project, async () => ({...ok(null), status: 'error', reason: 'x'}), {replay: {from: base}});
  assert.equal((await events(report.runDirectory))[0].replay, true); assert.ok(!(await readdir(report.runDirectory)).includes('failure.yml')); assert.equal(await loadRunRecords(report.runDirectory), undefined);
}));

const claim = (basis: 'observed' | 'hypothesis', evidence: string[]) => ({claim: 'It stopped.', basis, evidence});
const reply = {requested: 'A value', delivered: 'Nothing', causal_chain: [claim('observed', [`${RUN_LOG}#2`]), claim('observed', ['invented.log'])], contributing: [], prevention: [{fix: 'Retry', regression_test: 'A fake CLI exit'}], open_questions: []};
test('a postmortem is one capped, tool-free call whose invented citations are removed', async () => fixture(async ({project}) => {
  const report = await run(project, async request => request.role === 'builder' ? {...ok(null), status: 'error', reason: 'odd failure'} : ok(contract));
  const before = (await loadFailure(report.runDirectory))!; assert.equal((await loadRunRecords(report.runDirectory))!.offerPostmortem, true);
  const seen: Parameters<AgentFn>[0][] = [];
  const postmortem = await createPostmortem(report.runDirectory, settings, new AbortController().signal, async request => {seen.push(request); return ok(reply);});
  assert.equal(seen.length, 1); assert.deepEqual([seen[0].role, seen[0].max_cost_usd], ['specifier', 0.5]); assert.ok(seen[0].prompt.length <= PACKET_LIMIT); assert.match(seen[0].prompt, /odd failure/);
  assert.deepEqual(await readdir(seen[0].workspace), []);
  assert.deepEqual(postmortem.causal_chain.map(item => item.basis), ['observed', 'hypothesis']); assert.deepEqual(postmortem.rejected_citations, ['invented.log']);
  assert.deepEqual(await loadFailure(report.runDirectory), before); assert.deepEqual(await loadPostmortem(report.runDirectory), postmortem);
  assert.equal((await loadRunRecords(report.runDirectory))!.offerPostmortem, false); assert.equal((await loadSavedRun(report.runDirectory)).cost_usd, report.cost_usd);
}));

test('a failed postmortem call is not retried and says what it cost', async () => fixture(async ({project}) => {
  const report = await run(project, async request => request.role === 'builder' ? {...ok(null), status: 'error', reason: 'odd failure'} : ok(contract)); let calls = 0;
  await assert.rejects(createPostmortem(report.runDirectory, settings, new AbortController().signal, async () => {calls++; return {...ok(null), status: 'limit_reached', reason: 'budget'};}), /not created: budget \(cost \$0\.10\)/);
  assert.equal(calls, 1); assert.equal(await loadPostmortem(report.runDirectory), undefined);
}));

test('the packet stays within its limit for the largest failure, and is redacted', async () => fixture(async () => {
  const long = `${SECRET} ${'x'.repeat(5000)}`; const t = '2026-01-01T00:00:00.000Z'; const ids = Array.from({length: 60}, (_, index) => `AC-${index}`);
  const log: LogEvent[] = Array.from({length: 3000}, (_, index) => ({t, seq: index + 1, type: index % 9 ? 'progress' : 'error', step: 'review', round: 2, kind: 'x', message: long, cause: long, detail: long}));
  const failure = {outcome: 'error', stage: 'review', cause: 'unknown' as const, kind: 'x', contributing: [], fingerprint: 'a', error: long.slice(0, 2000), detail: long.slice(0, 4000), undelivered: ids.map(id => ({id, state: 'wrong' as const, basis: 'review' as const})), evidence: ids.slice(0, 12), cost_usd: 1, seen_before: 0, next_action: 'x', feedback: long.slice(0, 400)};
  const {inputs, references} = buildPacket(failure, log, undefined, long); const {loadPrompts} = await import('../src/factory/prompts.js');
  const prompt = (await loadPrompts()).render('postmortem', inputs); assert.ok(prompt.length <= PACKET_LIMIT, String(prompt.length)); assert.ok(!prompt.includes(SECRET));
  assert.ok(references.has(`${RUN_LOG}#3000`) && !references.has(`${RUN_LOG}#500`)); assert.match(inputs.timeline, /events left out/);
  assert.deepEqual(checkCitations({...reply, causal_chain: [claim('observed', [`${RUN_LOG}#500`])]}, references).rejected, [`${RUN_LOG}#500`]);
}));

test('postmortems are offered only where the diagnosis leaves something to learn', () => {
  const failure = {outcome: 'error', stage: 'review', cause: 'unknown' as const, kind: 'x', contributing: [], fingerprint: 'a', error: 'e', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const spent = {cycles_used: 3, cost_usd: 4, allowance_usd: 5}; const cheap = {cycles_used: 1, cost_usd: 0.1, allowance_usd: 5};
  const missing = [{id: 'AC-01', state: 'wrong' as const, basis: 'review' as const}];
  const cases: [object, object, boolean][] = [[{}, cheap, true], [{seen_before: 2}, cheap, false], [{seen_before: 2, returned: true}, cheap, true], [{cause: 'environment'}, spent, false], [{cause: 'limit'}, spent, false], [{cause: 'limit', undelivered: missing}, spent, true],
    [{cause: 'limit', undelivered: missing}, cheap, false], [{cause: 'app_defect'}, spent, true], [{cause: 'machina_bug'}, cheap, false]];
  for (const [change, run, offered] of cases) assert.equal(postmortemOffered({...failure, ...change}, run as typeof spent), offered, JSON.stringify([change, run]));
});

test('a fix is recorded only when its test passes', async () => fixture(async ({runs}) => {
  assert.equal(await resolveFailure('0123456789ab', 'tests/run-log.test.ts', runs), 'tests/run-log.test.ts'); assert.equal((await readIndex(runs)).resolved.get('0123456789ab')!.test, 'tests/run-log.test.ts');
  await assert.rejects(resolveFailure('0123456789ab', 'src/factory/run-log.ts', runs), /Not a test file/); await assert.rejects(resolveFailure('nope', 'tests/run-log.test.ts', runs), /12 characters/);
}));
