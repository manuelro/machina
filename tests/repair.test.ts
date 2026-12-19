import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stringify} from 'yaml';
import type {AgentFn} from '../src/factory/controller.js';
import {assertOriginalUnchanged, loadMirror, mirrorBusy, MirrorBusyError, projectFiles, refreshMirror} from '../src/factory/mirror.js';
import {applyRepair, compareObserved, discardRepair, loadRepair, loadRepairDiff, canContinue, continueRepair, diffOf, proveRepair, startRepair, undoRepair, type Bench} from '../src/factory/repair.js';
import {loadFailure, nextAction} from '../src/factory/diagnosis.js';
import {readIndex} from '../src/factory/run-index.js';
import {openRunLog, RUN_LOG} from '../src/factory/run-log.js';
import {listPastRuns} from '../src/factory/past-runs.js';
import {listSavedApps, loadSavedRun} from '../src/factory/saved-run.js';
import {loadRunRecords} from '../src/factory/run-records.js';
import {decideSelfHeal} from '../src/factory/self-heal.js';
import {Settings} from '../src/factory/settings.js';

// A two-file stand-in for Machina: the real one is never copied, tested or changed here.
const settings = Settings.parse({runtime: 'claude', limits: {cycles: 1, questions: 1, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
const signal = new AbortController().signal; const modules = fileURLToPath(new URL('../node_modules', import.meta.url));
const FIXED = 'export const limit = () => 10;\n'; const failingTest = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {limit} from '../src/limit.ts';\ntest('the limit is ten', () => assert.equal(limit(), 10));\n";
const oldTest = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {limit} from '../src/limit.ts';\ntest('there is a limit', () => assert.ok(limit() > 0));\n";
type Edit = (mirror: string, original: string) => Promise<void>;
const repairEdit: Edit = async mirror => {await writeFile(join(mirror, 'src/limit.ts'), FIXED); await writeFile(join(mirror, 'tests/ten.test.ts'), failingTest);};
const reply = (request: Parameters<AgentFn>[0], value: unknown) => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply: value, success_terminator: 'result', reported_cost_usd: .1, reason: null, model: 'm', usage: {input_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 1}, artifacts: request.artifacts, elapsed_seconds: 1}) as Awaited<ReturnType<AgentFn>>;
const criterion = {id: 'AC-01', title: 'Limit', description: 'The limit is ten', scope: 'change', verification: 'source'};
function agent(edit: Edit, original: string, seen: Parameters<AgentFn>[0][] = []): AgentFn {
  return async request => {
    seen.push(request);
    if (request.role === 'builder') {await edit(request.workspace, original); return reply(request, {status: 'ready_for_review', summary: 'Done', changed_files: ['src/limit.ts'], commands: [], outcomes: [], gaps: [], question: '', reason: ''});}
    return reply(request, seen.length === 1 ? {overview: {title: 'Limit', summary: 'Fix it', stack: ['TypeScript'], reuses_existing_assets: true, assets_note: 'none'}, criteria: [criterion], assumptions: [],
      change_plan: {summary: 'Fix', steps: ['Fix'], changes: [{title: 'Fix', module: 'limit', paths: ['src/limit.ts'], action: 'modify', description: 'Fix'}], preserved: ['Everything else'], validation: ['Source review'], risks: ['None known']}}
      : {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', impact: 'none', evidence: 'src/limit.ts returns ten'}], issues: []});
  };
}
async function fixture(use: (context: {at: Bench; runs: string; failed: string; start: (edit: Edit, extra?: object) => ReturnType<typeof startRepair>}) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-repair-'))); const runs = join(root, 'runs'); const original = join(root, 'machina'); const failed = join(runs, 'a-run-abc123'); process.env.FACTORY_RUNS_DIR = runs;
  try {
    await mkdir(join(original, 'src'), {recursive: true}); await mkdir(join(original, 'tests')); await mkdir(failed, {recursive: true});
    await writeFile(join(original, 'src/limit.ts'), 'export const limit = () => 9;\n'); await writeFile(join(original, 'tests/old.test.ts'), oldTest); await writeFile(join(original, 'package.json'), '{"type": "module"}\n');
    await writeFile(join(original, '.gitignore'), 'node_modules\n/Mirror/\nprivate/\n'); await mkdir(join(original, 'private')); await writeFile(join(original, 'private/secret.txt'), 'private'); await symlink(modules, join(original, 'node_modules'));
    execFileSync('git', ['init', '-q'], {cwd: original});
    const at: Bench = {original, mirror: join(original, 'Mirror'), repeat: async (_directory, folder) => (await readFile(join(folder, 'src/limit.ts'), 'utf8')) === FIXED ? {state: 'passing', text: 'ten'} : {state: 'failing', text: 'not ten'}, suites: async folder => [{name: 'tests', command: [process.execPath, '--import', 'tsx', '--test', ...(await readdir(join(folder, 'tests'))).map(name => `tests/${name}`)]},
      {name: 'screens can draw', command: [process.execPath, '-e', "process.exit('CI' in process.env ? 1 : 0)"]}]};
    await writeFile(join(failed, RUN_LOG), `${JSON.stringify({t: '2026-01-01T00:00:00.000Z', seq: 1, type: 'run', runtime: 'claude'})}\n${JSON.stringify({t: '2026-01-01T00:00:01.000Z', seq: 2, type: 'end', status: 'error'})}\n`);
    await writeFile(join(failed, 'failure.yml'), stringify({outcome: 'error', stage: 'review', cause: 'machina_bug', kind: 'TypeError', contributing: [], fingerprint: '0123456789ab', error: 'limit is nine', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'}));
    await decideSelfHeal(failed, {choice: 'own', text: 'Return ten'});
    await use({at, runs, failed, start: (edit, extra = {}) => startRepair(failed, settings, signal, () => {}, {confirm: async () => true, agent: agent(edit, original), ...extra}, at)});
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(root, {recursive: true, force: true});}
}

test('a repair goes from Mirror to proof, into the original, and back out', async () => fixture(async ({at, runs, failed}) => {
  const seen: Parameters<AgentFn>[0][] = []; const before = await projectFiles(at.original);
  const report = await startRepair(failed, settings, signal, () => {}, {confirm: async () => true, agent: agent(repairEdit, at.original, seen)}, at);
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal((await loadSavedRun(report.runDirectory)).selfHeal, failed); assert.match(seen[0].prompt, /Return ten/); assert.ok(seen.every(request => request.role === 'specifier' || request.workspace === at.mirror));
  assert.deepEqual(await projectFiles(at.original), before); assert.ok(!(await readdir(at.mirror)).includes('private')); assert.deepEqual(await listSavedApps(), []);
  await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /Prove the repair first/); await assert.rejects(startRepair(failed, settings, signal, () => {}, {}, at), /already has a repair/);
  const proof = await proveRepair(failed, signal, undefined, at);
  assert.equal(proof.verdict, 'proven'); assert.deepEqual(proof.original, {result: 'fixed', before: 'not ten', after: 'ten'}); assert.deepEqual(proof.tests, [{file: 'tests/ten.test.ts', before: 'failed', after: 'passed', failing: ['the limit is ten']}]); assert.deepEqual([proof.blocked, proof.attention], [[], []]);
  const diff = await loadRepairDiff(failed); assert.match(diff, /-export const limit = \(\) => 9;\n\+export const limit = \(\) => 10;/); assert.ok(!diff.includes(at.original)); assert.deepEqual(await projectFiles(at.original), before);
  const since = async () => (await listPastRuns()).find(run => run.repair)!.since; assert.equal(await since(), undefined);
  const applied = await applyRepair(failed, {}, signal, undefined, at); assert.equal(await since(), 'applied');
  assert.equal(await readFile(join(at.original, 'src/limit.ts'), 'utf8'), FIXED); assert.ok(applied.applied!.complete && applied.applied!.suites!.every(suite => suite.passed)); assert.equal((await readIndex(runs)).resolved.get('0123456789ab')!.repair, 'a-run-abc123');
  assert.match((await loadRunRecords(failed))!.heal!.fixed!, /tests\/ten\.test\.ts/); assert.equal(await mirrorBusy(at), undefined);
  await undoRepair(failed, at); assert.equal(await since(), undefined); assert.deepEqual(await projectFiles(at.original), before); assert.ok(!(await readIndex(runs)).resolved.has('0123456789ab')); await assert.rejects(undoRepair(failed, at), /no applied repair/);
}));

test('free checks come before every paid review, and rare cases do not buy another round', async () => fixture(async ({failed, at}) => {
  const seen: Parameters<AgentFn>[0][] = []; const scripted = agent(repairEdit, at.original); let builds = 0; let reviews = 0; const progress: string[] = [];
  const verdicts = (first: object, second: object) => ({status: 'revise', issues: ['AC-01 — first', 'AC-02 — second'], criteria: [{id: 'AC-01', gap: 'none', evidence: 'about ten', ...first}, {id: 'AC-02', gap: 'none', evidence: 'about the rest', ...second}]});
  const custom: AgentFn = async request => {
    seen.push(request);
    if (request.role === 'builder') {
      builds++; if (builds === 1) {await writeFile(join(request.workspace, 'src/limit.ts'), 'export const limit = () => 8;\n'); await writeFile(join(request.workspace, 'tests/ten.test.ts'), failingTest);}
      else {await repairEdit(request.workspace, at.original); await writeFile(join(request.workspace, 'src/note.ts'), `export const round = ${builds};\n`);}
      return reply(request, {status: 'ready_for_review', summary: 'Done', changed_files: ['src/limit.ts'], commands: [], outcomes: [], gaps: [], question: '', reason: ''});
    }
    if (seen.length === 1) {const first = await scripted(request); const value = first.reply as {criteria: object[]}; return {...first, reply: {...value, criteria: [criterion, {...criterion, id: 'AC-02'}]}} as typeof first;}
    return reply(request, ++reviews === 1 ? verdicts({verdict: 'unmet', impact: 'realistic'}, {verdict: 'met', impact: 'none'}) : verdicts({verdict: 'unmet', impact: 'rare'}, {verdict: 'unmet', impact: 'realistic'}));
  };
  const report = await startRepair(failed, {...settings, limits: {...settings.limits, cycles: 3}}, signal, event => {progress.push(event.message);}, {confirm: async () => true, agent: custom}, at);
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.deepEqual(seen.map(request => request.role), ['specifier', 'builder', 'builder', 'specifier', 'builder', 'specifier']); // round 1 failed its free checks, so nobody was paid to review it
  assert.match(seen[2].prompt, /The original failure still happens with this change: not ten/); assert.match(seen[2].prompt, /tests\/ten\.test\.ts failed\. Its output:[\s\S]*not ok/);
  assert.match(seen[3].prompt, /not ten without the change, ten with it/); assert.match(seen[3].prompt, /tests\/ten\.test\.ts: passed/); assert.doesNotMatch(seen[3].prompt, /You have reviewed this repair before/);
  const last = seen[5].prompt.slice(seen[5].prompt.indexOf('You have reviewed this repair before')); assert.match(last, /about ten/); assert.match(last, /-export const round = 2;\n\+export const round = 3;/); assert.doesNotMatch(last, /limit = \(\)/); // only the edits since the last review
  assert.deepEqual(report.notes, ['AC-01: about ten', 'AC-02: about the rest']); assert.deepEqual((await loadRepair(failed))!.notes, report.notes); assert.equal((await loadSavedRun(report.runDirectory)).trial!.passed, true); assert.ok(progress.includes('Repeating the original failure'));
  assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'proven');
}));

test('an unfinished repair is never told to resume', async () => fixture(async ({failed, start}) => {
  const report = await start(async mirror => {await writeFile(join(mirror, 'src/limit.ts'), 'export const limit = () => 8;\n');});
  assert.deepEqual([report.status, report.review], ['limit_reached', null]); assert.match(report.reason, /The original failure still happens and there is no new test/);
  const failure = (await loadFailure(report.runDirectory))!; assert.match(nextAction(failure), /Check this repair/); assert.doesNotMatch(failure.next_action, /[Rr]esume/); assert.ok(await loadRepair(failed)); // it can still be proven or discarded
}));

test('only a failure that still happens today can count as fixed', () => {
  const failing = (size: number) => ({state: 'failing' as const, size, text: ''}); const passing = {state: 'passing' as const, text: ''}; const unavailable = {state: 'unavailable' as const, text: ''};
  for (const [before, after, result] of [[failing(5), passing, 'fixed'], [failing(5), failing(2), 'improved'], [failing(5), failing(5), 'same'], [failing(5), failing(9), 'same'], [passing, passing, 'unavailable'], [unavailable, passing, 'unavailable'], [failing(5), unavailable, 'unavailable']] as const) assert.equal(compareObserved(before, after).result, result);
});

test('a Builder that reaches the original is caught', async () => fixture(async ({at, start}) => {
  const report = await start(async (mirror, original) => {await repairEdit(mirror, original); await writeFile(join(original, 'src/limit.ts'), 'export const limit = () => 99;\n');});
  assert.equal(report.status, 'error'); assert.match(report.reason, /original Machina changed since Mirror was made: src\/limit\.ts/);
  await assert.rejects(assertOriginalUnchanged((await loadMirror())!, at), /src\/limit\.ts/);
}));

test('a repair without a failing test is never called proven, and a broken one cannot be applied', async () => fixture(async ({at, failed, start}) => {
  await start(async mirror => {await writeFile(join(mirror, 'src/limit.ts'), FIXED);}); assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'unproven'); await discardRepair(failed);
  // The Builder's own test can pass while the real failure remains.
  await start(async mirror => {await writeFile(join(mirror, 'src/other.ts'), FIXED); await writeFile(join(mirror, 'src/limit.ts'), 'export {limit} from "./other.ts"; // moved\n'); await writeFile(join(mirror, 'tests/ten.test.ts'), failingTest);});
  const wrong = await proveRepair(failed, signal, undefined, at); assert.deepEqual([wrong.verdict, wrong.original.result, wrong.tests[0].after], ['failed', 'same', 'passed']); await assert.rejects(applyRepair(failed, {accepted: true}, signal, undefined, at), /original failure still happens/);
  at.repeat = async () => ({state: 'unavailable', text: 'needs a model'}); assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'test_only'); await discardRepair(failed);
  // A test that only lacks new code cannot load before the repair, which shows nothing about the failure.
  await start(async mirror => {await writeFile(join(mirror, 'src/extra.ts'), FIXED); await writeFile(join(mirror, 'tests/extra.test.ts'), failingTest.replace('limit.ts', 'extra.ts'));});
  const missing = await proveRepair(failed, signal, undefined, at); assert.deepEqual([missing.verdict, missing.tests[0].before], ['unproven', 'not_loaded']); await discardRepair(failed);
  await start(async mirror => {await writeFile(join(mirror, 'src/limit.ts'), 'export const limit = () => -1;\n');}); assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'failed');
  await assert.rejects(applyRepair(failed, {accepted: true}, signal, undefined, at), /did not pass/);
}));

test('weakened tests need their own approval, and protected files are refused', async () => fixture(async ({at, failed, start}) => {
  await start(async mirror => {await repairEdit(mirror, ''); await writeFile(join(mirror, 'tests/old.test.ts'), oldTest.replace('assert.ok(limit() > 0)', 'assert.ok(true)')); await writeFile(join(mirror, 'src/agent.ts'), "export const args = ['--permission-mode'];\n");});
  const proof = await proveRepair(failed, signal, undefined, at); assert.deepEqual(proof.attention, ['Touches permissions or spending limits in src/agent.ts', 'Changes or removes 1 existing line in tests/old.test.ts']);
  await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /Approve the listed changes/); await discardRepair(failed);
  await start(async mirror => {await repairEdit(mirror, ''); await mkdir(join(mirror, 'prompts'), {recursive: true}); await writeFile(join(mirror, 'prompts/working-agreement.md'), 'Anything goes\n');});
  assert.deepEqual((await proveRepair(failed, signal, undefined, at)).attention, ['Changes the working agreement every agent follows, in prompts/working-agreement.md']); await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /Approve the listed changes/); await discardRepair(failed);
  await start(async mirror => {await repairEdit(mirror, ''); await writeFile(join(mirror, 'package.json'), '{"type": "module", "scripts": {}}\n');});
  assert.deepEqual((await proveRepair(failed, signal, undefined, at)).blocked, ['package.json']); await assert.rejects(applyRepair(failed, {accepted: true}, signal, undefined, at), /A person must make/);
}));

test('files that judge repairs need an approval of their own, then apply and undo like the rest', async () => fixture(async ({at, failed, start}) => {
  await start(async mirror => {await repairEdit(mirror, ''); await mkdir(join(mirror, 'src/factory'), {recursive: true}); await writeFile(join(mirror, 'src/factory/diagnosis.ts'), 'export const rule = 1;\n');});
  const proof = await proveRepair(failed, signal, undefined, at); assert.deepEqual([proof.verdict, proof.restricted, proof.blocked], ['proven', ['src/factory/diagnosis.ts'], []]);
  const only = diffOf(await loadRepairDiff(failed), proof.restricted); assert.match(only, /export const rule = 1/); assert.doesNotMatch(only, /limit/);
  await assert.rejects(applyRepair(failed, {accepted: true}, signal, undefined, at), /Approve the restricted changes first: src\/factory\/diagnosis\.ts/);
  const applied = await applyRepair(failed, {accepted: true, restricted: true}, signal, undefined, at); assert.ok(applied.applied!.complete); assert.match(await readFile(join(at.original, 'src/factory/diagnosis.ts'), 'utf8'), /rule = 1/);
  await undoRepair(failed, at); await assert.rejects(readFile(join(at.original, 'src/factory/diagnosis.ts')), /ENOENT/);
}));

test('a repair whose failure was never repeated can be applied, but never counts as the fix', async () => fixture(async ({at, runs, failed, start}) => {
  at.repeat = async () => ({state: 'unavailable', text: 'only a model can repeat this'}); await start(repairEdit);
  assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'test_only'); assert.ok((await applyRepair(failed, {}, signal, undefined, at)).applied!.complete);
  assert.ok(!(await readIndex(runs)).resolved.has('0123456789ab')); assert.equal((await loadRunRecords(failed))!.heal!.fixed, undefined);
}));

test('apply refuses untested, outdated or concurrent changes, and undo keeps later edits', async () => fixture(async ({at, runs, failed, start}) => {
  await start(repairEdit); await proveRepair(failed, signal, undefined, at); const target = join(at.original, 'src/limit.ts'); const original = await readFile(target, 'utf8');
  await writeFile(join(at.mirror, 'src/limit.ts'), `${FIXED}// later\n`); await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /changed after it was tested/); await writeFile(join(at.mirror, 'src/limit.ts'), FIXED);
  await writeFile(target, `${original}// mine\n`); await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /original Machina changed/); await writeFile(target, original);
  const active = join(runs, 'other-run-abc123'); await mkdir(active); const log = openRunLog(active, {id: 'other'}); await assert.rejects(applyRepair(failed, {}, signal, undefined, at), /Another Machina run is active/); log.end('error', 'x');
  await applyRepair(failed, {}, signal, undefined, at); await writeFile(target, `${FIXED}// mine\n`); await assert.rejects(undoRepair(failed, at), /changed after the repair/); assert.match(await readFile(target, 'utf8'), /mine/);
  await writeFile(target, FIXED); await writeFile(join(failed, 'self-heal-backup/src/limit.ts'), 'damaged'); await assert.rejects(undoRepair(failed, at), /backup of src\/limit\.ts is damaged/); assert.equal(await readFile(target, 'utf8'), FIXED);
}));

test('Mirror is never replaced while it holds undecided or unknown work', async () => fixture(async ({at, failed, start}) => {
  await mkdir(at.mirror); await writeFile(join(at.mirror, 'notes.txt'), 'mine'); await assert.rejects(start(repairEdit), MirrorBusyError); assert.equal(await readFile(join(at.mirror, 'notes.txt'), 'utf8'), 'mine');
  await start(repairEdit, {replace: true}); await assert.rejects(refreshMirror({at}), /2 changed files/); await discardRepair(failed); await refreshMirror({at});
  assert.deepEqual(await projectFiles(at.mirror), await projectFiles(at.original)); assert.ok((await loadRepair(failed))!.discarded);
}));

test('a declined contract leaves Mirror free and no repair behind', async () => fixture(async ({at, failed, start}) => {
  const report = await start(repairEdit, {confirm: async () => false}); assert.equal(report.status, 'interrupted'); assert.equal(await loadRepair(failed), undefined); assert.equal(await mirrorBusy(at), undefined);
}));

const activity = (busy: boolean) => ({version: 1 as const, type: 'activity' as const, busy});
const until = async (ready: () => Promise<boolean>) => {for (let turn = 0; turn < 200; turn++) {if (await ready()) return; await new Promise(done => setTimeout(done, 25));} throw new Error('Never happened');};
test('a call cut off during a command keeps the work from before it, and the repair continues with the same contract', async () => fixture(async ({at, failed}) => {
  const source = join(at.mirror, 'src/limit.ts'); const work = join(failed, 'self-heal-work'); const scripted = agent(repairEdit, at.original); const seen: Parameters<AgentFn>[0][] = [];
  const copies = async () => (await readdir(work)).filter(name => /^\d+$/.test(name));
  const stopped: AgentFn = async (request, options) => {
    seen.push(request); if (request.role !== 'builder') return scripted(request);
    const onEvent = options!.onEvent!; onEvent(activity(true)); await repairEdit(at.mirror, at.original); onEvent(activity(false)); await until(async () => (await copies()).length === 2);
    // The command puts the original back for a comparison, and the call ends before it puts the repair back again.
    onEvent(activity(true)); await writeFile(source, 'export const limit = () => 9;\n'); await writeFile(join(at.mirror, 'src/leftover.ts'), 'half written');
    return {...reply(request, null), status: 'timeout', reply: null, success_terminator: null, reason: 'Runtime call timed out: the model used its limit'} as unknown as Awaited<ReturnType<AgentFn>>;
  };
  const first = await startRepair(failed, settings, signal, () => {}, {confirm: async () => true, agent: stopped}, at);
  assert.equal(first.status, 'limit_reached'); assert.equal(await readFile(source, 'utf8'), FIXED); assert.ok(!(await readdir(join(at.mirror, 'src'))).includes('leftover.ts'));
  const unfinished = (await readdir(work)).find(name => name.endsWith('-unfinished'))!; assert.equal(await readFile(join(work, unfinished, 'src/leftover.ts'), 'utf8'), 'half written'); // even this is kept
  const saved = (await loadRepair(failed))!; assert.deepEqual(saved.stopped, {reason: first.reason, restored: ['src/leftover.ts', 'src/limit.ts']}); assert.ok(canContinue(saved));
  assert.deepEqual([seen[1].model_seconds, seen[1].command_seconds, seen[1].timeout_seconds > 500], [60, 300, true]); assert.match(seen[1].prompt, /you have 1 minute of your own working time[\s\S]*stopped after 5 minutes[\s\S]*the whole suite before the repair can be applied/); assert.doesNotMatch(seen[1].prompt, /was stopped before it finished/);
  seen.length = 0; const finished: AgentFn = async request => {
    seen.push(request); if (request.role === 'builder') {assert.equal(await readFile(source, 'utf8'), FIXED); return reply(request, {status: 'ready_for_review', summary: 'Done', changed_files: [], commands: [], outcomes: [], gaps: [], question: '', reason: ''});}
    return reply(request, {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', impact: 'none', evidence: 'ten'}], issues: []});
  };
  const second = await continueRepair(failed, settings, signal, () => {}, {agent: finished}, at);
  assert.equal(second.status, 'agent_reviewed', second.reason); assert.deepEqual(seen.map(request => request.role), ['builder', 'specifier']); // no second contract is paid for
  assert.match(seen[0].prompt, /was stopped before it finished[\s\S]*the model used its limit[\s\S]*put back as they were before it: src\/leftover\.ts, src\/limit\.ts[\s\S]*\+export const limit = \(\) => 10;/); assert.equal(second.resumedFrom, first.runDirectory); assert.deepEqual(second.criteria, first.criteria);
  assert.equal((await loadRepair(failed))!.run, second.runDirectory); await assert.rejects(continueRepair(failed, settings, signal, () => {}, {agent: finished}, at), /is finished/);
  assert.equal((await proveRepair(failed, signal, undefined, at)).verdict, 'proven');
}));

test('a repair made from an older Machina is not continued', async () => fixture(async ({at, failed, start}) => {
  await start(async mirror => {await writeFile(join(mirror, 'src/limit.ts'), 'export const limit = () => 8;\n');}); await writeFile(join(at.original, 'src/limit.ts'), 'export const limit = () => 7;\n');
  await assert.rejects(continueRepair(failed, settings, signal, () => {}, {agent: async () => {throw new Error('called');}}, at), /original Machina changed/);
}));
