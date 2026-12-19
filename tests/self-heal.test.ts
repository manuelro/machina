import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse, stringify} from 'yaml';
import type {AgentFn} from '../src/factory/controller.js';
import {loadFailure, type Failure} from '../src/factory/diagnosis.js';
import {recordInIndex} from '../src/factory/run-index.js';
import {RUN_LOG} from '../src/factory/run-log.js';
import {loadRunRecords} from '../src/factory/run-records.js';
import {AGREEMENT_LIMIT} from '../src/factory/prompts.js';
import {createSelfHeal, decideSelfHeal, healSource, selfHealEligible, SELF_HEAL_BRIEF, SOURCE_LIMIT} from '../src/factory/self-heal.js';
import {Settings} from '../src/factory/settings.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
const signal = new AbortController().signal; const SECRET = 'sk-ant-' + 'a1'.repeat(12);
const base: Failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context', kind: 'source_not_supplied', contributing: [], fingerprint: '0123456789ab', error: 'The reviewer was not given source it needed', detail: 'pages/wall.tsx lines 10-20',
  undelivered: [{id: 'AC-05', state: 'unproven', basis: 'review'}], evidence: ['bundle-1.yml'], cost_usd: 1, seen_before: 0, next_action: 'x'};
const option = (change = {}) => ({kind: 'fix', title: 'Share the budget', cause: {claim: 'Too little room.', basis: 'observed', evidence: ['bundle-1.yml', 'src/factory/bundle.ts', `${RUN_LOG}#99`, 'src/factory/bundle.ts:99990-99999', 'src/cli/index.ts']},
  confidence: 'high', disproved_by: 'A full bundle', change: 'Share it', files: ['src/factory/bundle.ts', 'src/factory/invented.ts'], size: 'small', risk: 'Cost', test: {level: 'offline', description: 'A large file fits'}, ...change});
const agentFor = (options: unknown[], seen: Parameters<AgentFn>[0][] = [], change = {}): AgentFn => async request => {seen.push(request); return {version: 1, type: 'result', status: 'ok', exit_code: 0, reply: {options, open_questions: []}, success_terminator: 'result', reported_cost_usd: .1, reason: null, model: 'm',
  usage: {input_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 1}, artifacts: request.artifacts, elapsed_seconds: 1, ...change} as Awaited<ReturnType<AgentFn>>;};
async function fixture(failure: Partial<Failure>, use: (directory: string, runs: string) => Promise<void>) {
  const runs = await mkdtemp(join(tmpdir(), 'machina-heal-')); process.env.FACTORY_RUNS_DIR = runs; const directory = join(runs, 'a-run-abc123'); await mkdir(directory);
  try {
    const events = [{type: 'run', runtime: 'claude', code: 'older'}, {type: 'error', step: 'review', terminal: true, kind: 'x', message: `odd ${SECRET}`}].map((event, index) => JSON.stringify({t: '2026-01-01T00:00:00.000Z', seq: index + 1, ...event}));
    await writeFile(join(directory, RUN_LOG), `${events.join('\n')}\n`); await writeFile(join(directory, 'failure.yml'), stringify({...base, ...failure})); await writeFile(join(directory, 'request.yml'), stringify({request: 'A banner'}));
    await use(directory, runs);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
}

test('self heal is offered only where Machina itself may be at fault', () => {
  const cases: [Failure['cause'], string, boolean][] = [['machina_bug', 'TypeError', true], ['missing_context', 'source_not_supplied', true], ['unknown', 'crash', true], ['unknown', 'old_report', false], ['agent_runtime', 'runtime_protocol', true],
    ['agent_runtime', 'process_exit', false], ['agent_runtime', 'protected_files', false], ['app_defect', 'test_check', false], ['environment', 'webgl', false], ['limit', 'account_usage_limit', false]];
  for (const [cause, kind, offered] of cases) assert.equal(selfHealEligible({cause, kind}), offered, `${cause} ${kind}`);
});

test('one capped call sees the relevant source, and only real citations survive', async () => fixture({}, async directory => {
  assert.deepEqual((await loadRunRecords(directory))!.heal, {}); // available, nothing spent
  const seen: Parameters<AgentFn>[0][] = []; const before = await loadFailure(directory);
  const saved = await createSelfHeal(directory, settings, signal, agentFor([option()], seen));
  assert.equal(seen.length, 1); assert.deepEqual([seen[0].role, seen[0].max_cost_usd], ['specifier', 1]); assert.deepEqual(await readdir(seen[0].workspace), []);
  assert.match(seen[0].prompt, /----- src\/factory\/bundle\.ts/); assert.match(seen[0].prompt, /It has changed since the run/); assert.doesNotMatch(seen[0].prompt, /Every option must be/);
  assert.ok(!seen[0].prompt.includes(SECRET)); assert.match(seen[0].prompt, /^Working agreement\.[\s\S]*stay on the recorded failure/); assert.ok(seen[0].prompt.length < SOURCE_LIMIT + 25_000);
  assert.match(seen[0].prompt, /no saved follow-up bundle metadata/);
  assert.match(seen[0].prompt, /hasNewSourceEvidence\(bundle, recovered, paths, requested\)/);
  assert.match(seen[0].prompt, /retainsSourceSupport\(bundle, recovered/);
  assert.deepEqual(saved.options[0].cause.evidence, ['bundle-1.yml', 'src/factory/bundle.ts']); assert.equal(saved.options[0].cause.basis, 'observed');
  assert.deepEqual(saved.rejected_citations, [`${RUN_LOG}#99`, 'src/factory/bundle.ts:99990-99999', 'src/cli/index.ts']); assert.deepEqual(saved.new_files, ['src/factory/invented.ts']);
  assert.deepEqual((await loadRunRecords(directory))!.heal!.options, saved); assert.deepEqual(await loadFailure(directory), before);
}));

test('an unsettled cause can only propose better evidence', async () => fixture({cause: 'unknown', kind: 'crash'}, async directory => {
  const seen: Parameters<AgentFn>[0][] = [];
  await assert.rejects(createSelfHeal(directory, settings, signal, agentFor([option()], seen)));
  assert.match(seen[0].prompt, /Every option must be `capture_evidence`/); assert.deepEqual((await loadRunRecords(directory))!.heal, {});
  const saved = await createSelfHeal(directory, settings, signal, agentFor([option({kind: 'capture_evidence'})])); assert.equal(saved.call, 'self-heal-call-1');
}));

test('the one proposal call receives computed facts and can cite their artifacts', async () => fixture({evidence: ['bundle-1-context.yml']}, async directory => {
  await writeFile(join(directory, 'bundle-1-context.yml'), stringify({budget: 100000, used: 66017,
    included: [{path: 'wall.tsx', bytes: 23998, sha256: 'a'.repeat(64), ranges: [{start: 1, end: 10}], missingRanges: [{start: 11, end: 20}]}], omitted: []}));
  await writeFile(join(directory, 'agent-review-1-before-context.yml'), stringify({issues: ['wall.tsx:11-20'], criteria: []}));
  const seen: Parameters<AgentFn>[0][] = [];
  const saved = await createSelfHeal(directory, settings, signal, agentFor([option({cause: {claim: 'The range was already requested.', basis: 'observed', evidence: ['bundle-1-context.yml', 'agent-review-1-before-context.yml']}})], seen));
  assert.equal(seen.length, 1); assert.match(seen[0].prompt, /unused=33983/);
  assert.match(seen[0].prompt, /all missing ranges requested before follow-up=true/);
  assert.match(seen[0].prompt, /Do not ask again for facts already supplied/);
  assert.deepEqual(saved.options[0].cause.evidence, ['bundle-1-context.yml', 'agent-review-1-before-context.yml']);
  assert.ok(seen[0].prompt.length < SOURCE_LIMIT + 25_000);
}));

const older = 'source_not_supplied'; const exactKind = 'source_did_not_fit';
test('a failure that is already fixed never reaches a model', async () => {
  let calls = 0; const agent: AgentFn = async () => {calls++; throw new Error('called');};
  // A fix for the older, mixed kind may have been for another failure, so it settles nothing.
  await fixture({kind: older}, async (directory, runs) => {
    recordInIndex(runs, {type: 'resolved', id: base.fingerprint, t: '2026-01-02T00:00:00.000Z', test: 'tests/context.test.ts'}); assert.equal((await loadRunRecords(directory))!.heal!.fixed, undefined);
  });
  await fixture({kind: older, returned: true}, async (directory, runs) => {
    recordInIndex(runs, {type: 'resolved', id: base.fingerprint, t: '2026-01-02T00:00:00.000Z', test: 'tests/context.test.ts'}); assert.equal((await loadRunRecords(directory))!.heal!.earlier, undefined);
  });
  await fixture({kind: exactKind}, async (directory, runs) => {
    recordInIndex(runs, {type: 'resolved', id: base.fingerprint, t: '2026-01-02T00:00:00.000Z', test: 'tests/context.test.ts'});
    assert.match((await loadRunRecords(directory))!.heal!.fixed!, /tests\/context\.test\.ts/); await assert.rejects(createSelfHeal(directory, settings, signal, agent), /Already fixed/);
  });
  await fixture({kind: exactKind, returned: true}, async (directory, runs) => {
    recordInIndex(runs, {type: 'resolved', id: base.fingerprint, t: '2026-01-02T00:00:00.000Z', test: 'tests/context.test.ts'}); assert.deepEqual((await loadRunRecords(directory))!.heal, {earlier: 'tests/context.test.ts'}); // it came back, so it is open again
  });
  await fixture({cause: 'machina_bug', kind: 'accepted_now'}, async directory => {await assert.rejects(createSelfHeal(directory, settings, signal, agent), /Already fixed/);});
  await fixture({cause: 'app_defect', kind: 'test_check'}, async directory => {assert.equal((await loadRunRecords(directory))!.heal, undefined); await assert.rejects(createSelfHeal(directory, settings, signal, agent), /only for failures/);});
  assert.equal(calls, 0);
});

test('a failed call is not retried and says what it cost', async () => fixture({}, async directory => {
  const seen: Parameters<AgentFn>[0][] = [];
  await assert.rejects(createSelfHeal(directory, settings, signal, agentFor([], seen, {status: 'limit_reached', reason: 'budget', reply: null})), /self heal options were not created: budget \(cost \$0\.10\)/); assert.equal(seen.length, 1);
}));

test('the limit comes from settings, and the error names it instead of the run budget', async () => fixture({}, async directory => {
  const seen: Parameters<AgentFn>[0][] = []; const raised = Settings.parse({...settings, self_heal: {allowance_usd: 2.5}});
  await assert.rejects(createSelfHeal(directory, raised, signal, agentFor([], seen, {status: 'limit_reached', reason: 'Claude reached the remaining run budget. Implementation edits are retained.', reply: null, reported_cost_usd: 2.52})), (error: Error) => {
    assert.match(error.message, /reached its own \$2\.50 limit .* separate from the run's allowance\. Raise self_heal\.allowance_usd in settings\.yml to allow more\. \(cost \$2\.52\)/); assert.doesNotMatch(error.message, /remaining run budget|Implementation/); return true;});
  assert.equal(seen[0].max_cost_usd, 2.5); assert.throws(() => Settings.parse({...settings, self_heal: {allowance_usd: 0}}));
}));

test('a reply finished before the limit was noticed is checked and saved, with a note', async () => fixture({}, async directory => {
  const saved = await createSelfHeal(directory, settings, signal, agentFor([option()], [], {status: 'limit_reached', reason: 'Claude reached the remaining run budget', success_terminator: null, reported_cost_usd: 1.02}));
  assert.equal(saved.over_limit_usd, 1); assert.equal(saved.cost_usd, 1.02); assert.equal(saved.rejected_citations.length, 3); // citations are checked as usual
  assert.deepEqual((await loadRunRecords(directory))!.heal!.options, saved);
}));

test('the decision is saved, and a choice becomes a written request', async () => fixture({}, async directory => {
  await assert.rejects(decideSelfHeal(directory, {choice: 'option', option: 1}), /does not exist/); await assert.rejects(decideSelfHeal(directory, {choice: 'own', text: ' '}), /Describe/);
  await decideSelfHeal(directory, {choice: 'declined'}); assert.equal((await loadRunRecords(directory))!.heal!.decision!.choice, 'declined'); assert.ok(!(await readdir(directory)).includes(SELF_HEAL_BRIEF));
  await createSelfHeal(directory, settings, signal, agentFor([option()])); await decideSelfHeal(directory, {choice: 'option', option: 1});
  const brief = await readFile(join(directory, SELF_HEAL_BRIEF), 'utf8'); assert.match(brief, /Share the budget/); assert.match(brief, /fail before the change/); assert.match(brief, /0123456789ab/);
  await decideSelfHeal(directory, {choice: 'own', text: `Use my idea ${SECRET}`}); const own = await readFile(join(directory, SELF_HEAL_BRIEF), 'utf8'); assert.match(own, /Use my idea/); assert.ok(!own.includes(SECRET));
}));

test('source is chosen from the error stack first, and every mapped file exists', async () => {
  const stack = 'TypeError: x\n    at finish (file:///a/machina/src/factory/usage.ts:40:3)'; const t = '2026-01-01T00:00:00.000Z';
  const {focus, lines} = healSource({...base, cause: 'machina_bug'}, [{t, seq: 1, type: 'error', stack}]); assert.equal(focus[0], 'src/factory/usage.ts'); assert.deepEqual(lines, ['src/factory/usage.ts:10-70']);
  for (const cause of ['missing_context', 'agent_runtime', 'unknown'] as const) for (const stage of ['contract', 'clarification', 'implementation', 'review', 'browser', 'setup'])
    for (const path of healSource({...base, cause, stage}, []).focus) await readFile(new URL(`../${path}`, import.meta.url));
});

test('diagnosing again learns from the last attempt, keeps it, and clears the old choice', async () => fixture({}, async directory => {
  await createSelfHeal(directory, settings, signal, agentFor([option({title: 'First idea'}), option({title: 'Second idea'})])); await decideSelfHeal(directory, {choice: 'option', option: 2});
  const first = (await loadRunRecords(directory))!.heal!; assert.deepEqual(first.news, []); assert.equal(first.attempts, undefined);
  // An open repair must be settled first, and nothing is spent.
  const changes = {added: [], modified: ['src/factory/bundle.ts'], removed: []}; const repair = {t: '2026-01-01T00:00:00.000Z', run: '/runs/repair', outcome: 'agent_reviewed', notes: [`AC-03 needs proof ${SECRET}`],
    proof: {t: '2026-01-01T00:00:00.000Z', tested: 'x', changes, tests: [], suites: [{name: 'typecheck', passed: true, log: 'x.log'}], blocked: ['src/factory/diagnosis.ts'], attention: [], original: {result: 'unavailable', before: 'lines not recorded', after: 'lines not recorded'}, verdict: 'test_only'}};
  const seen: Parameters<AgentFn>[0][] = []; await writeFile(join(directory, 'self-heal-repair.yml'), stringify(repair)); await assert.rejects(createSelfHeal(directory, settings, signal, agentFor([option()], seen)), /already has a repair/); assert.equal(seen.length, 0);
  await writeFile(join(directory, 'self-heal-repair.yml'), stringify({...repair, discarded: '2026-01-02T00:00:00.000Z'})); await writeFile(join(directory, 'self-heal.diff'), '+changed');
  await writeFile(join(directory, 'postmortem.yml'), stringify({created: '2999-01-01T00:00:00.000Z', runtime: 'claude', model: null, cost_usd: .1, call: 'postmortem-call-1', rejected_citations: [], summary: 's', causal_chain: [], contributing: [], prevention: {change: 'c', regression_test: 't'}, open_questions: []}));
  assert.ok((await loadRunRecords(directory))!.heal!.news!.includes('a repair you discarded'));
  // A call without a usable reply changes nothing.
  const files = async () => Promise.all(['self-heal.yml', 'self-heal-decision.yml', 'self-heal-request.md', 'self-heal-repair.yml', 'self-heal.diff'].map(name => readFile(join(directory, name), 'utf8'))); const before = await files();
  await assert.rejects(createSelfHeal(directory, settings, signal, agentFor([], [], {status: 'error', reason: 'odd', reply: null}))); assert.deepEqual(await files(), before); assert.equal((await loadRunRecords(directory))!.heal!.attempts, undefined);
  const saved = await createSelfHeal(directory, settings, signal, agentFor([option({title: 'Better idea', cause: {claim: 'The second idea missed this.', basis: 'observed', evidence: ['self-heal-history.yml#1', 'self-heal-history.yml#2']}})], seen));
  const {prompt} = seen[0]; assert.match(prompt, /Earlier attempts[\s\S]*self-heal-history\.yml#1[\s\S]*Option 2[^\n]*Second idea[\s\S]*chose option 2[\s\S]*then discarded by the operator[\s\S]*verdict test_only[\s\S]*typecheck: passed/); assert.ok(!prompt.includes(SECRET)); assert.ok(prompt.length < SOURCE_LIMIT + 25_000 + AGREEMENT_LIMIT);
  assert.deepEqual(saved.options[0].cause.evidence, ['self-heal-history.yml#1']); assert.deepEqual(saved.rejected_citations, ['self-heal-history.yml#2']); // only attempts that exist can be cited
  const now = (await loadRunRecords(directory))!.heal!; assert.deepEqual(now.options, saved); assert.equal(now.decision, undefined); assert.equal(now.repair, undefined); assert.ok(!(await readdir(directory)).includes(SELF_HEAL_BRIEF));
  assert.equal(now.attempts!.length, 1); assert.deepEqual([now.attempts![0].options!.options[1].title, now.attempts![0].decision!.option, now.attempts![0].repair!.state, now.attempts![0].repair!.diff], ['Second idea', 2, 'discarded', '+changed']);
  await createSelfHeal(directory, settings, signal, agentFor([option()])); assert.deepEqual((await loadRunRecords(directory))!.heal!.attempts!.map(attempt => attempt.options!.options[0].title), ['First idea', 'Better idea']);
}));

test('options saved before Machina recorded its code say that a change is possible, not certain', async () => fixture({}, async directory => {
  await createSelfHeal(directory, settings, signal, agentFor([option()])); const file = join(directory, 'self-heal.yml'); const {machina, ...older} = parse(await readFile(file, 'utf8')); assert.ok(machina);
  await writeFile(file, stringify(older)); assert.match((await loadRunRecords(directory))!.heal!.news!.join(), /possibly Machina's own code/);
  await writeFile(file, stringify({...older, machina: 'other'})); assert.deepEqual((await loadRunRecords(directory))!.heal!.news, ["Machina's own code or instructions"]);
}));
