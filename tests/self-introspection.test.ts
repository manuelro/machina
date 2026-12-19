import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {SelfStore} from '../src/factory/self-store.js';
import {limitMessage, runIntrospection, listSelfSessions, loadSelfPacket, loadSelfSession, validateSelfCitations} from '../src/factory/self.js';
import {SelfLimits, Settings} from '../src/factory/settings.js';
import {SelfAssessmentReply, wireSchema} from '../src/factory/messages.js';
import {citedFailure, SelfEvidenceReader, emptySelfBudgets} from '../src/factory/self-evidence.js';
import {advance} from '../src/factory/progress.js';
import type {AgentFn} from '../src/factory/controller.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';
const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 30, run_seconds: 60, check_seconds: 30, allowance_usd: 5, minimum_call_usd: .25}});
const noChange = {outcome: 'no_change', message: 'No change justified by the available evidence.', findings: [], open_questions: []};
const ok = (reply: unknown = noChange, cost: number | null = .02): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0,
  reply, success_terminator: 'result', reported_cost_usd: cost, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01});
async function fixture(work: (store: SelfStore, sourceRoot: string, runsRoot: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-introspect-')));
  const source = join(root, 'source'); const runs = join(root, 'runs'); await mkdir(runs);
  for (const path of ['src/factory/controller.ts', 'src/factory/self-signals.ts', 'src/factory/self-observer.ts', 'src/factory/self.ts']) {
    await mkdir(dirname(join(source, path)), {recursive: true}); await writeFile(join(source, path), '// Fixture source\nexport const observed = true;\n');
  }
  try {await work(new SelfStore(join(root, 'self')), source, runs);} finally {await rm(root, {recursive: true, force: true});}
}

test('introspection uses a separately bounded Specifier call and saves a no-change result for free reopening', async () => fixture(async (store, sourceRoot, runsRoot) => {
  let calls = 0;
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async request => {
    calls++; assert.equal(request.role, 'specifier'); assert.equal(request.max_cost_usd, .5); assert.equal(request.artifact_limit_bytes, 524288);
    assert.ok(request.timeout_seconds <= 180); assert.match(request.prompt, /untrusted data/); return ok();
  }});
  assert.equal(result.status, 'completed'); assert.equal(result.assessment?.outcome, 'no_change'); assert.equal(result.knownCostUsd, .02);
  assert.equal(result.budgets.calls, 1); assert.equal(result.budgets.sourceReads, 8);
  assert.deepEqual((await listSelfSessions(store)).map(item => item.id), [result.id]);
  assert.equal((await loadSelfSession(store, result.id)).assessment?.message, noChange.message); assert.equal(calls, 1);
  assert.equal(settings.limits.allowance_usd, 5);
}));

test('introspection corrects citations at most once using the same frozen packet', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const prompts: string[] = [];
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async request => {
    prompts.push(request.prompt); return ok(prompts.length === 1 ? {...noChange, outcome: 'findings'} : noChange);
  }});
  assert.equal(result.status, 'completed'); assert.equal(result.budgets.calls, 2); assert.equal(result.budgets.sourceReads, 8);
  assert.ok(result.rejected.length); assert.match(prompts[1], /findings outcome requires/); assert.ok(prompts.every(prompt => /^Working agreement\.[\s\S]*treat repeated patches/.test(prompt)));
  assert.equal(result.budgets.promptCharacters, prompts[0].length + prompts[1].length);
  assert.equal(result.knownCostUsd, .04);
}));

test('invalid replies with unknown cost cannot authorize another call', async () => fixture(async (store, sourceRoot, runsRoot) => {
  let calls = 0;
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {calls++; return ok({}, null);}});
  assert.equal(calls, 1); assert.equal(result.unknownCostCalls, 1); assert.equal(result.knownCostUsd, 0);
  assert.equal(result.assessment, null); assert.equal(result.status, 'invalid'); assert.match(result.error!, /^The reply broke a rule: .*outcome.*did not report its cost/);
}));

test('asking for more evidence may come with a finding; no change may not', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const finding = {title: 'A gap', basis: 'hypothesis', evidence: [], current_cause: 'unknown', confidence: 'low', alternatives: [], disproved_by: 'A full record', recommendation: {action: 'collect_evidence', description: 'Record it'}, experiment: null};
  const prompts: string[] = []; const run = (outcome: string) => runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async request => {prompts.push(request.prompt); return ok({...noChange, outcome, findings: [finding]}, null);}});
  const more = await run('more_evidence'); assert.equal(more.assessment?.findings.length, 1); assert.deepEqual(more.rejected, []);
  const none = await run('no_change'); assert.equal(none.status, 'invalid'); assert.match(none.error!, /no_change outcome cannot contain findings/);
  assert.match(prompts[0], /more_evidence\s+may have findings or none; no_change has none/); // the agent is told the rule it is held to
}));

test('changed source invalidates current-state conclusions without rebasing the packet', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {
    await writeFile(join(sourceRoot, 'src/factory/controller.ts'), '// Changed during assessment'); return ok();
  }});
  assert.equal(result.status, 'stale'); assert.equal(result.sourceFresh, false); assert.equal(result.assessment, null);
  const packet = JSON.parse(await readFile(join(store.directory, 'sessions', result.id, 'packet.json'), 'utf8'));
  assert.match(packet.evidence.find((item: {path: string}) => item.path === 'src/factory/controller.ts').text, /Fixture source/);
}));

test('the largest evidence still leaves room for the correction call, also under a lower limit', async () => {
  for (const limits of [{}, {prompt_characters: 40000}]) await fixture(async (store, sourceRoot, runsRoot) => {
    for (const path of ['src/factory/controller.ts', 'src/factory/self-signals.ts', 'src/factory/self-observer.ts', 'src/factory/self.ts']) await writeFile(join(sourceRoot, path), `export const row = '${'x'.repeat(60)}';\n`.repeat(2000));
    let calls = 0; const large = Settings.parse({...settings, self: {limits}});
    const result = await runIntrospection(large, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => ok(++calls === 1 ? {...noChange, outcome: 'findings'} : noChange)});
    assert.equal(calls, 2, result.error ?? ''); assert.ok(result.assessment); assert.ok(result.budgets.promptCharacters <= large.self!.limits!.prompt_characters);
  });
});

test('exhausted total prompt allowance stops before spending', async () => fixture(async (store, sourceRoot, runsRoot) => {
  let calls = 0; const limited = Settings.parse({...settings, self: {limits: {prompt_characters: 100}}});
  const result = await runIntrospection(limited, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {calls++; return ok();}});
  assert.equal(result.status, 'limit_reached'); assert.equal(calls, 0); assert.equal(result.budgets.calls, 0);
}));

test('timeout/cancellation retain attempted-call accounting and terminal manifests', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const cancellation = new AbortController();
  const result = await runIntrospection(settings, cancellation.signal, {store, sourceRoot, runsRoot, agent: async (_request, options) => {
    cancellation.abort(); options!.signal!.throwIfAborted(); return ok();
  }});
  assert.equal(result.status, 'interrupted'); assert.equal(result.unknownCostCalls, 1); assert.equal(result.calls[0].status, 'unknown');
  assert.equal((await loadSelfSession(store, result.id)).status, 'interrupted');
  const limited = Settings.parse({...settings, self: {limits: {seconds: .05}}});
  const timeout = await runIntrospection(limited, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async (_request, options) => {
    options!.signal!.throwIfAborted();
    await new Promise<void>((_done, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('Aborted')), {once: true})); return ok();
  }});
  assert.equal(timeout.status, 'limit_reached'); assert.equal(timeout.assessment, null);
}));

test('one paid session holds the store lock; a concurrent session fails without making a call', async () => fixture(async (store, sourceRoot, runsRoot) => {
  let release!: () => void; let entered!: () => void;
  const started = new Promise<void>(resolve => {entered = resolve;});
  const first = runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {entered(); await new Promise<void>(resolve => {release = resolve;}); return ok();}});
  await started;
  await assert.rejects(runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {assert.fail('Concurrent paid call');}}), /already active|busy/);
  release(); assert.equal((await first).status, 'completed');
}));

test('evidence read failures consume read/content budgets and limits never reset', async () => fixture(async (_store, sourceRoot, runsRoot) => {
  const budgets = emptySelfBudgets(); const reader = new SelfEvidenceReader(SelfLimits.parse({reads: 1, history_bytes: 100, source_reads: 2, source_bytes: 100}), budgets,
    new AbortController().signal, async () => {}, sourceRoot);
  const {SelfRunSummary} = await import('../src/factory/self-signals.js');
  const summary = SelfRunSummary.parse({version: 1, id: 'missing', time: new Date().toISOString(), finalized: true, mode: 'production', code: 'c', prompts: null,
    runtime: 'claude', model: null, outcome: 'error', recoveryParent: null, failure: 'fingerprint', feedback: 'none',
    calls: {review_context: 0, browser_diagnosis: 0, attempted: 0, completed: 0, seconds: null}, waitingSeconds: null, checkSeconds: null, knownCostUsd: null,
    unknownCostCalls: 0, references: [], referencesOmitted: false, coverageComplete: false});
  await reader.history([summary], Date.now(), runsRoot);
  assert.equal(budgets.reads, 1); assert.equal(budgets.historyBytes, 100);
  await reader.history([summary], Date.now(), runsRoot); assert.equal(budgets.reads, 1); assert.equal(budgets.historyBytes, 100);
  assert.ok(reader.gaps.some(gap => /limit/.test(gap)));
}));

test('citation validation rejects invented IDs, unsupplied lines and unsupported repair actions', () => {
  const finding = {title: 'Cause', basis: 'observed', evidence: [{id: 'E1', start: 1, end: 20}], current_cause: 'present', confidence: 'low', alternatives: [],
    disproved_by: 'A counterexample', recommendation: {action: 'self_heal', description: 'Investigate'}, experiment: null};
  const reply = SelfAssessmentReply.parse({outcome: 'findings', message: 'Investigate', findings: [finding], open_questions: []});
  const errors = validateSelfCitations(reply, [{id: 'E1', kind: 'source', run: null, path: 'src/a.ts', hash: 'h', text: 'x', start: 1, end: 2, truncated: true, readBytes: 1}]);
  assert.ok(errors.some(error => /line range/.test(error))); assert.ok(errors.some(error => /saved failure/.test(error)));
  reply.findings[0].evidence[0].id = 'invented'; assert.ok(validateSelfCitations(reply, []).some(error => /Unknown evidence/.test(error)));
  assert.doesNotMatch(JSON.stringify(wireSchema(SelfAssessmentReply)), /"default"|"pattern"/);
});

test('advisory progress preserves timers, rounds, spending and prior advisory identity', () => {
  let progress = advance(undefined, {type: 'step', round: 1, limit: 3, step: 'build'}, 10);
  const before = progress.rounds;
  progress = advance(progress, {type: 'advisory', key: 'a', rule: 'review_retrieval', count: 2}, 50);
  assert.equal(progress.started, 10); assert.equal(progress.rounds, before);
  progress = advance(progress, {type: 'advisory', key: 'b', rule: 'operator_rejection', count: 1}, 60);
  assert.equal(progress.advisory?.key, 'a');
  assert.equal(advance(progress, {type: 'observations_unavailable'}, 70).rounds, before);
});

test('session retention preserves pending experiments and recovers interrupted accounting without restarting calls', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const {randomUUID} = await import('node:crypto');
  const first = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => ok()});
  const oldId = randomUUID(); const old = {...first, id: oldId, created: '2026-01-01T00:00:00.000Z', cutoff: '2026-01-01T00:00:00.000Z', status: 'assessing', assessment: null};
  await mkdir(join(store.directory, 'sessions', oldId)); await writeFile(join(store.directory, 'sessions', oldId, 'manifest.json'), JSON.stringify(old));
  let calls = 0;
  await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {calls++; return ok();}});
  const recovered = await loadSelfSession(store, oldId); assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.budgets.calls, 1); assert.equal(calls, 1);
  // Fill the bounded store with terminal records. The oldest linked experiment is retained.
  const linked = {...first, pendingExperiment: true, created: '2025-01-01T00:00:00.000Z'};
  await writeFile(join(store.directory, 'sessions', first.id, 'manifest.json'), JSON.stringify(linked));
  for (let i = (await listSelfSessions(store)).length; i < 20; i++) {
    const id = randomUUID(); await mkdir(join(store.directory, 'sessions', id));
    await writeFile(join(store.directory, 'sessions', id, 'manifest.json'), JSON.stringify({...first, id, created: new Date(Date.UTC(2026, 0, i + 1)).toISOString()}));
  }
  await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => ok()});
  const retained = await listSelfSessions(store); assert.equal(retained.length, 20); assert.ok(retained.some(item => item.id === first.id));
}));

test('storage capacity cannot evict pending experiments or start a paid call without space', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const first = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => ok()});
  await writeFile(join(store.directory, 'sessions', first.id, 'manifest.json'), JSON.stringify({...first, pendingExperiment: true}));
  const file = await (await import('node:fs/promises')).open(join(store.directory, 'sessions', first.id, 'retained.bin'), 'w');
  await file.truncate(50 * 1024 * 1024); await file.close(); // Sparse fixture: actual retention accounting, no large memory allocation.
  let calls = 0;
  await assert.rejects(runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {calls++; return ok();}}), /storage is full/);
  assert.equal(calls, 0); assert.equal((await listSelfSessions(store)).length, 1);
}));

test('a scripted repeated signal yields a persisted cited assessment and marks covered evidence assessed', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const {SelfRunSummary} = await import('../src/factory/self-signals.js');
  const run = SelfRunSummary.parse({version: 1, id: 'trigger', time: new Date().toISOString(), finalized: true, mode: 'production', code: 'c', prompts: null,
    runtime: 'claude', model: null, outcome: 'agent_reviewed', recoveryParent: null, failure: null, feedback: 'none',
    calls: {review_context: 3, browser_diagnosis: 0, attempted: 3, completed: 3, seconds: 3}, waitingSeconds: 0, checkSeconds: 0, knownCostUsd: .04,
    unknownCostCalls: 0, references: [{run: 'trigger', artifact: 'messages.jsonl', observation: 'review_context'}], referencesOmitted: false, coverageComplete: true});
  await store.observe(run); const suggestion = (await store.read()).suggestions[0]; assert.equal(suggestion.disposition, 'pending');
  await mkdir(join(runsRoot, 'trigger')); await writeFile(join(runsRoot, 'trigger/messages.jsonl'), '{"observed":"three settled review_context calls"}\n');
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, suggestion: suggestion.key, trigger: run.id,
    agent: async request => {
      const id = /\[(E\d+)\] run trigger recent.json/.exec(request.prompt)![1];
      return ok({outcome: 'findings', message: 'Collect evidence before proposing changes.', findings: [{title: 'Repeated retrieval', basis: 'observed', evidence: [{id, start: null, end: null}],
        current_cause: 'unknown', confidence: 'low', alternatives: ['Task-specific evidence needs'], disproved_by: 'Representative runs need no follow-up',
        recommendation: {action: 'collect_evidence', description: 'Compare the next eligible runs.'}, experiment: null}], open_questions: []});
    }});
  assert.ok(result.assessment); assert.equal(result.rejected.length, 0); assert.equal((await store.read()).suggestions[0].disposition, 'assessed');
  assert.equal((await loadSelfSession(store, result.id)).assessment!.findings[0].basis, 'observed');
}));

test('bounded store selection consumes the same read allowance before any paid call', async () => fixture(async (store, sourceRoot, runsRoot) => {
  let calls = 0;
  const restricted = Settings.parse({...settings, self: {limits: {reads: 1}}});
  const result = await runIntrospection(restricted, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {calls++; return ok();}});
  assert.equal(calls, 0); assert.equal(result.status, 'limit_reached'); assert.equal(result.budgets.reads, 1);
  assert.equal(result.budgets.historyBytes, 0); assert.equal(result.budgets.calls, 0);
}));

test('source freshness detects changes beyond the supplied prefix', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const {appendFile} = await import('node:fs/promises');
  const path = join(sourceRoot, 'src/factory/controller.ts'); await writeFile(path, '// Observed prefix\n' + 'x'.repeat(100000));
  const result = await runIntrospection(settings, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async () => {
    await appendFile(path, '\n// Changed outside the decoded prefix\n'); return ok();
  }});
  assert.equal(result.status, 'stale'); assert.equal(result.sourceFresh, false); assert.equal(result.assessment, null);
}));

test('introspection is told which failures were repaired since, and which came back after a repair', async () => fixture(async (store, sourceRoot, runsRoot) => {
  const {SelfRunSummary} = await import('../src/factory/self-signals.js'); const {recordInIndex, readIndex} = await import('../src/factory/run-index.js');
  const ago = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
  const run = (id: string, hours: number, failure: string | null) => SelfRunSummary.parse({version: 1, id, time: ago(hours), finalized: true, mode: 'production', code: 'c', prompts: null, runtime: 'claude', model: null, outcome: 'error', recoveryParent: null, failure, feedback: 'none',
    calls: {review_context: 0, browser_diagnosis: 0, attempted: 1, completed: 1, seconds: 1}, waitingSeconds: 0, checkSeconds: 0, knownCostUsd: 0, unknownCostCalls: 0, references: [], referencesOmitted: false, coverageComplete: true});
  const runs = [run('fixed-run', 5, 'aaa'), run('returned-run', 8, 'bbb'), run('open-run', 20, 'ccc'), run('later-run', 1, null)];
  for (const item of runs) {await store.observe(item); await mkdir(join(runsRoot, item.id)); await writeFile(join(runsRoot, item.id, 'failure.yml'), `fingerprint: ${item.failure}\n`);}
  for (const [id, hours] of [['aaa', 9], ['aaa', 3], ['bbb', 10]] as const) recordInIndex(runsRoot, {type: 'resolved', id, t: ago(hours), test: `tests/${id}.test.ts`});
  const limited = Settings.parse({...settings, self: {limits: {detailed_runs: 2}}}); let prompt = '';
  const result = await runIntrospection(limited, new AbortController().signal, {store, sourceRoot, runsRoot, agent: async request => {prompt = request.prompt; return ok();}});
  const record = (id: string) => {const found = new RegExp(`run ${id} repair-record\\n(.*)`).exec(prompt); return found && JSON.parse(found[1]);};
  const fixed = record('fixed-run'); assert.equal(fixed.status, 'repaired after this run'); assert.equal(fixed.proven_by_test, 'tests/aaa.test.ts'); assert.equal(fixed.runs_supplied_since_repair, 1); assert.equal(fixed.same_failure_since_repair, 0); assert.ok(fixed.earlier_repair_that_did_not_prevent_this_run);
  assert.match(record('returned-run').status, /came back after a repair/); assert.equal(record('open-run'), null); assert.equal(record('later-run'), null);
  assert.deepEqual(result.selection.map(item => item.id), ['returned-run', 'open-run']); // open failures come first, although the repaired one is newer
  assert.match(prompt, /do not raise it as a current\s+problem/);
  // The link goes to the run a finding cites, and prefers one that is still open.
  const packet = await loadSelfPacket(store, result.id); const {fixes} = await readIndex(runsRoot); const cite = (...ids: string[]) => citedFailure(ids.map(id => packet.find(item => item.run === id)!), packet, runs, fixes);
  assert.equal(cite('open-run')!.run, 'open-run'); assert.ok(cite('fixed-run')!.repaired); assert.deepEqual(cite('fixed-run', 'later-run', 'open-run'), {run: 'open-run'}); assert.equal(cite('later-run'), undefined);
}));

test('the agent is asked for labelled points, and a wordy or older answer is still accepted', () => {
  const wire = wireSchema(SelfAssessmentReply) as {required: string[]; properties: {message: {maxLength: number}}};
  assert.ok(wire.required.includes('points')); assert.equal(wire.properties.message.maxLength, 1600); // the runtime refuses a reply outside these limits, so they stay wide
  assert.deepEqual(SelfAssessmentReply.parse({...noChange, message: 'x'.repeat(1500)}).points, []);
});

test('only an error about a limit counts as one', () => {
  for (const text of ['Cumulative introspection prompt limit reached', 'Introspection artifact exceeds its storage allowance', 'Invalid evidence read limits']) assert.ok(limitMessage(new Error(text)), text);
  for (const value of [new Error('prompts/builder.md uses unknown input {{model_limit}}. Available: request, command_limit'), new Error('The packet was unlimited'), 'limit']) assert.ok(!limitMessage(value));
});
