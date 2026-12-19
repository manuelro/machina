import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {NO_WEBGL} from '../src/factory/browser.js';
import type {RunReport} from '../src/factory/controller.js';
import {diagnose, FAILURE, fingerprint, loadEvidence, loadFailure, recoverCrashes, withHistory, type RunEvidence} from '../src/factory/diagnosis.js';
import {readIndex, recordInIndex} from '../src/factory/run-index.js';
import {readRunFile, runFileNames} from '../src/factory/run-files.js';
import {parseRunLog, RUN_LOG} from '../src/factory/run-log.js';

const t = '2026-01-01T00:00:00.000Z';
const criterion = (id: string, verification: 'source' | 'test' | 'browser' = 'source') => ({id, title: '', description: id, scope: 'change' as const, verification});
const report = (over: Partial<RunReport> = {}): RunReport => ({status: 'error', reason: 'failed', runDirectory: '/run', transcript: '/run/transcript.md', report: '/run/report.yml', build: null, reviewedSource: null, latestWorkspace: '/app',
  review: null, selfReported: null, buildPassed: null, cost_usd: 1, gaps: [], elapsed_seconds: 1, known_cost_usd: 1, unknown_cost_calls: 0, agent_calls: 1, agent_call_limit: 11, cycles_used: 1, cycles_limit: 3, questions_used: 0, questions_limit: 2, criteria: [criterion('AC-01')], ...over});
const run = (over: Partial<RunEvidence> = {}): RunEvidence => ({directory: '/run', events: [], report: report(), ...over});
const call = (kind: string, reason = 'stopped', status = 'error') => ({name: 'call-3', status, kind, reason});
const uncertain = (evidence: string, gap: 'source' | 'browser' = 'source') => ({status: 'revise' as const, issues: [], criteria: [{id: 'AC-01', verdict: 'uncertain' as const, gap, evidence}]});
const browser = (over: object) => ({id: 'browser-1-after-3-7', criterionIds: ['AC-01'], round: 1, stage: 'after' as const, timestamp: t, url: 'http://127.0.0.1:3000/', server: {pid: 1, project: '/app', owned: false}, viewport: {width: 1440, height: 900},
  reducedMotion: false, action: 'visible h1', expected: 'true', actual: 'false', outcome: 'failed' as const, purpose: 'acceptance' as const, ...over});
const waiting = (over: Partial<RunReport>) => run({report: report({status: 'verification_needed', reason: 'Source reviewed; 1 criteria need verification evidence', externalProject: '/app', ...over})});

test('each kind of observed failure has one cause', () => {
  const cases: [string, RunEvidence, string, string][] = [
    ['fixed false rejection', run({failedCall: call('runtime_protocol', 'Unexpected tools or delegation'), recheck: {status: 'accepted'}}), 'machina_bug', 'accepted_now'],
    ['oversized prompt', run({failedCall: call('context_limit')}), 'machina_bug', 'context_limit'],
    ['programming error', run({events: [{t, seq: 4, type: 'error', terminal: true, kind: 'TypeError', message: 'x is undefined', step: 'review'}]}), 'machina_bug', 'TypeError'],
    ['full disk', run({report: report({reason: 'ENOSPC: no space left on device, copyfile'})}), 'environment', 'file_system'],
    ['agent login', run({failedCall: call('', 'login required', 'blocked')}), 'environment', 'runtime_unavailable'],
    ['no server', waiting({browserBlocker: 'No running project server. Automatic startup is blocked'}), 'environment', 'project_server'],
    ['no WebGL', waiting({browserEvidence: [browser({outcome: 'blocked', actual: `x ${NO_WEBGL}`})]}), 'environment', 'webgl'],
    ['error before the change', waiting({browserEvidence: [browser({outcome: 'blocked', failureKind: 'application', actual: 'Application error also observed before'})]}), 'environment', 'existing_error'],
    ['failed check', run({report: report({status: 'limit_reached', reason: 'Cycle limit of 3 reached', checks: [{kind: 'test', passed: false, command: [], log: '/run/check-3-test-factory.log', reason: 'test:factory failed'}]})}), 'app_defect', 'test_check'],
    ['failed browser check', run({report: report({status: 'limit_reached', reason: 'Implementation self-check limit reached', browserEvidence: [browser({})]})}), 'app_defect', 'browser_check'],
    ['runtime error in the app', run({report: report({status: 'limit_reached', reason: 'Implementation self-check limit reached', browserEvidence: [browser({failureKind: 'application', actual: 'Hydration failed'})]})}), 'app_defect', 'application_error'],
    ['CLI exit', run({failedCall: call('process_exit')}), 'agent_runtime', 'process_exit'],
    ['invalid reply', run({events: [{t, seq: 4, type: 'error', terminal: true, kind: 'ZodError', message: 'bad', step: 'review'}]}), 'agent_runtime', 'ZodError'],
    ['broken contract rule', run({report: report({reason: 'Change plan references an unknown existing path: a/b.ts'})}), 'agent_runtime', 'reply_rules'],
    ['changed prompts', run({report: report({reason: 'Protected contract/prompt artifacts changed'})}), 'agent_runtime', 'protected_files'],
    ['account limit', run({failedCall: call('account_usage_limit')}), 'limit', 'account_usage_limit'],
    ['budget', run({report: report({status: 'limit_reached'}), failedCall: call('budget_limit', 'budget', 'limit_reached')}), 'limit', 'budget_limit'],
    ['round limit on review alone', run({report: report({status: 'limit_reached', reason: 'Cycle limit of 3 reached', review: {status: 'revise', issues: [], criteria: [{id: 'AC-01', verdict: 'unmet', evidence: 'looks wrong'}]}})}), 'limit', 'run_limit'],
    ['Builder blocked', run({report: report({status: 'blocked', reason: 'Builder blocked: no permission'})}), 'unknown', 'builder_blocked'],
    ['locator never matched', waiting({browserEvidence: [browser({outcome: 'blocked', actual: 'Locator matched 0 elements.'})]}), 'unknown', 'unclassified'],
  ];
  for (const [name, evidence, cause, kind] of cases) {const found = diagnose(evidence)!; assert.deepEqual([found.cause, found.kind], [cause, kind], name); assert.ok(found.next_action && found.evidence.length, name);}
});

test('an old report is not a crash, and a blocked Builder is placed in its own step', async () => {
  const old = diagnose({directory: '/run', events: [], lastPurpose: 'implementation', unreadable: {status: 'blocked', reason: 'Milestone A stops here'}})!;
  assert.deepEqual([old.outcome, old.kind, old.stage], ['blocked', 'old_report', 'implementation']);
  const blocked = diagnose(run({lastPurpose: 'revision', report: report({status: 'blocked', reason: 'Builder blocked: x', review: uncertain('x')})}))!;
  assert.equal(blocked.stage, 'implementation');
});

test('missing source needs the bundle to confirm what the reviewer said', () => {
  const evidence = waiting({review: uncertain('pages/wall.tsx:616-637 was omitted')});
  assert.equal(diagnose(evidence)!.cause, 'unknown');
  assert.equal(diagnose({...evidence, bundle: {file: 'bundle-1.yml', included: [{path: 'pages/wall.tsx'}], omitted: [{path: 'other.ts'}]}})!.cause, 'unknown');
  const found = diagnose({...evidence, bundle: {file: 'bundle-1.yml', included: [{path: 'pages/wall.tsx', ranges: []}], omitted: []}})!;
  assert.deepEqual([found.cause, found.detail, found.evidence], ['missing_context', 'pages/wall.tsx', ['bundle-1.yml', 'review-1.yml']]);
  // With several partial files mentioned, only the one whose requested lines stayed missing is to blame.
  const ranges = [{start: 3752, end: 3820}, {start: 3914, end: 4049}];
  const exact = diagnose({...waiting({review: uncertain('pages/Hero.tsx:1-9 is fine, but pages/wall.tsx:3752-3820 was unavailable')}), bundle: {file: 'bundle-1-context.yml', included: [{path: 'pages/wall.tsx', ranges: [], missingRanges: ranges}, {path: 'pages/Hero.tsx', ranges: []}], omitted: []}})!;
  assert.equal(exact.detail, 'pages/wall.tsx lines 3752-3820, 3914-4049'); assert.match(exact.next_action, /not your app/);
});

test('what stopped the run comes first, and proof is kept apart from opinion', () => {
  const failing = report({status: 'limit_reached', criteria: [criterion('AC-01', 'browser'), criterion('AC-02'), criterion('AC-03')], browserEvidence: [browser({})],
    review: {status: 'revise', issues: [], criteria: [{id: 'AC-01', verdict: 'met', evidence: ''}, {id: 'AC-02', verdict: 'unmet', evidence: ''}, {id: 'AC-03', verdict: 'met', evidence: ''}]}});
  const found = diagnose(run({report: failing, failedCall: call('budget_limit', 'budget', 'limit_reached')}))!;
  assert.equal(found.cause, 'limit'); assert.deepEqual(found.contributing, ['app_defect']);
  assert.deepEqual(found.undelivered, [{id: 'AC-01', state: 'wrong', basis: 'factory'}, {id: 'AC-02', state: 'wrong', basis: 'review'}]);
  assert.ok(found.evidence.includes('browser-capture-3.yml'));
});

test('delivered and cancelled runs have no diagnosis unless the operator rejects the result', () => {
  assert.equal(diagnose(run({report: report({status: 'agent_reviewed'})})), undefined);
  assert.equal(diagnose(run({report: report({status: 'interrupted'}), feedback: 'too expensive'})), undefined);
  const rejected = diagnose(run({report: report({status: 'agent_reviewed'}), feedback: 'wrong page, password=hunter2222'}))!;
  assert.equal(rejected.kind, 'operator_rejected'); assert.equal(rejected.feedback, 'wrong page, password=[redacted]');
});

test('a fingerprint ignores paths, IDs, numbers and times but not the failure itself', () => {
  const one = fingerprint('review', 'x', 'Cannot read /Users/a/run-1/file.ts:12 after 30.5s (id 8f3a1c9d)\nstack');
  assert.equal(one, fingerprint('review', 'x', 'Cannot read /tmp/b/other.ts:99 after 2s (id 1b2c3d4e5f)\ndifferent'));
  assert.notEqual(one, fingerprint('review', 'x', 'Cannot write /tmp/b/other.ts:99 after 2s (id 1b2c3d4e5f)'));
  const schema = (key: string) => JSON.stringify([{code: 'unrecognized_keys', keys: [key]}], null, 2);
  assert.notEqual(fingerprint('review', 'ZodError', schema('a')), fingerprint('review', 'ZodError', schema('b')));
  assert.notEqual(one, fingerprint('contract', 'x', 'Cannot read /tmp/b/other.ts:99 after 2s (id 1b2c3d4e5f)'));
});

async function folder(work: (base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'machina-diagnosis-'));
  try {await work(base);} finally {await rm(base, {recursive: true, force: true});}
}
test('a killed run is diagnosed once, from its last step', async () => folder(async base => {
  const directory = join(base, 'run-a'); await mkdir(directory);
  await writeFile(join(directory, RUN_LOG), [{t, seq: 1, type: 'run', pid: process.pid, started: 'another process', title: 'An app', runtime: 'claude', commit: 'c', code: 'd'}, {t, seq: 2, type: 'call', step: 'implementation', round: 1}].map(line => JSON.stringify(line) + '\n').join('') + '{"t":"cut');
  assert.deepEqual(await recoverCrashes(base), [directory]);
  const failure = (await loadFailure(directory))!;
  assert.deepEqual([failure.outcome, failure.stage, failure.kind, failure.evidence], ['crashed', 'implementation', 'crash', ['events.jsonl#2']]);
  assert.equal(parseRunLog(await readFile(join(directory, RUN_LOG), 'utf8')).at(-1)!.status, 'crashed');
  assert.equal((await readIndex(base)).runs.get('run-a')!.outcome, 'crashed');
  assert.deepEqual(await recoverCrashes(base), []);
}));

test('repeats are counted from real runs only, and a resolved failure can return', async () => folder(async base => {
  const found = diagnose(run({failedCall: call('process_exit')}))!;
  const record = {type: 'run' as const, t, title: '', outcome: 'error', reason: '', fingerprint: found.fingerprint, cost_usd: null, elapsed_seconds: 1, waiting_seconds: 0, contract_seconds: 0, cycles_used: 0, runtime: 'claude', commit: '', code: ''};
  for (const extra of [{id: 'a'}, {id: 'b'}, {id: 'self'}, {id: 'c', demo: true}, {id: 'd', replay: true}]) recordInIndex(base, {...record, ...extra});
  assert.deepEqual([(await withHistory(found, base, 'self')).seen_before, (await withHistory(found, base, 'self')).returned], [2, undefined]);
  recordInIndex(base, {type: 'resolved', id: found.fingerprint, t, test: 'tests/x.test.ts'});
  assert.equal((await withHistory(found, base, 'self')).returned, true);
}));

test('saved evidence is read plain or compressed, and only the last call can have stopped a run', async () => folder(async base => {
  for (const name of ['call-2', 'call-10']) await mkdir(join(base, name));
  await writeFile(join(base, 'call-2', 'result.json'), JSON.stringify({status: 'error', reason: 'handled earlier'}));
  await writeFile(join(base, 'call-10', 'result.json.gz'), gzipSync(JSON.stringify({status: 'error', reason: 'last'})));
  await writeFile(join(base, 'call-10', 'failure.json.gz'), gzipSync('{"kind":"process_exit"}'));
  await writeFile(join(base, 'messages.jsonl.gz'), gzipSync('{"purpose":"contract"}\n{"reply":{}}\n{"purpose":"revision"}\n{"purp'));
  const evidence = await loadEvidence(base);
  assert.deepEqual(evidence.failedCall, {name: 'call-10', status: 'error', kind: 'process_exit', reason: 'last'});
  assert.equal(evidence.lastPurpose, 'revision'); assert.equal(diagnose(evidence)!.stage, 'implementation');
  assert.ok((await runFileNames(base)).includes('messages.jsonl'));
  await assert.rejects(readRunFile(base, FAILURE), {code: 'ENOENT'});
}));
