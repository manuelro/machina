import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requestFromBrief} from '../src/factory/brief.js';
import {openChat} from '../src/factory/chat.js';
import {createPostmortem} from '../src/factory/postmortem.js';
import {createSelfHeal, decideSelfHeal} from '../src/factory/self-heal.js';
import {loadRunRecords} from '../src/factory/run-records.js';
import {demoAgent, demoChatAgent, demoChat, demoFailing, demoImprovement, demoMachinaFault, demoPostmortemAgent, demoRepairAgent, demoRepairOption, demoRequest, demoSelfHealAgent} from '../src/demo/agent.js';
import {demoBench} from '../src/demo/repair.js';
import {MirrorBusyError, workshop} from '../src/factory/mirror.js';
import {applyRepair, proveRepair, startRepair, undoRepair} from '../src/factory/repair.js';
import {createApp} from '../src/factory/controller.js';
import {loadHistory} from '../src/factory/estimate.js';
import {listSavedApps, loadSavedRun} from '../src/factory/saved-run.js';
import {Settings} from '../src/factory/settings.js';

test('the demo is rejected by a real failing test, then fixed and accepted', async () => {
  const runs = await mkdtemp(join(tmpdir(), 'machina-demo-')); process.env.FACTORY_RUNS_DIR = runs;
  try {
    const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
    const events: string[] = [];
    const report = await createApp(demoRequest, settings, new AbortController().signal, e => events.push(e.message), {agent: demoAgent('new app', 0), demo: true});
    assert.equal(report.status, 'agent_reviewed', report.reason);
    assert.equal(report.cycles_used, 2); assert.equal(report.agent_calls, 5);
    const run = report.runDirectory;
    // Both scripted agents claimed success; only the factory's test run said no.
    assert.match(await readFile(join(run, 'agent-review-1.yml'), 'utf8'), /status: accepted/);
    assert.match(await readFile(join(run, 'review-1.yml'), 'utf8'), /status: revise/);
    const firstTests = await readFile(join(run, 'check-1-test-factory.log'), 'utf8');
    assert.match(firstTests, /✖ AC-03/); assert.match(firstTests, /✔ AC-01/); assert.match(firstTests, /✔ AC-02/);
    assert.match(await readFile(join(run, 'message-4-prompt.txt'), 'utf8'), /Factory test check failed/);
    assert.ok(events.includes('Factory checks: build passed · test FAILED'));
    assert.ok(events.some(message => message.startsWith('Revision needed: Tests failed')));
    // The scripted improvement starts from that result and keeps the earlier fix.
    const improved = await createApp(demoImprovement, settings, new AbortController().signal, () => {}, {agent: demoAgent('improvement', 0), demo: true, baseApp: {runDirectory: run, source: report.reviewedSource!}});
    assert.equal(improved.status, 'agent_reviewed', improved.reason); assert.equal(improved.cycles_used, 1);
    assert.deepEqual(improved.sourceChanges?.modified.slice().sort(), ['app.js', 'habits.js', 'style.css', 'tests/habits.test.mjs']);
    const rules = await readFile(join(improved.reviewedSource!, 'habits.js'), 'utf8');
    assert.match(rules, /removeHabit/); assert.match(rules, /name\.trim\(\)/);
    // Demo runs are labeled, and kept out of the library and time estimates.
    assert.equal((await loadSavedRun(report.report)).demo, true);
    assert.match(report.gaps[0], /scripted/);
    assert.match(await readFile(join(run, 'settings.yml'), 'utf8'), /runtime: scripted demo/);
    assert.deepEqual(await listSavedApps(), []);
    assert.deepEqual(await loadHistory(), []);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
});

test('the failing demo is stopped by real tests, diagnosed, and explained from its real log', async () => {
  const runs = await mkdtemp(join(tmpdir(), 'machina-demo-failing-')); process.env.FACTORY_RUNS_DIR = runs;
  try {
    const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}}); const signal = new AbortController().signal;
    const report = await createApp(demoFailing, settings, signal, () => {}, {agent: demoAgent('failing', 0), demo: true});
    assert.equal(report.status, 'limit_reached', report.reason); assert.equal(report.cycles_used, 3);
    const records = (await loadRunRecords(report.runDirectory))!;
    assert.deepEqual([records.failure!.cause, records.failure!.kind, records.offerPostmortem], ['app_defect', 'test_check', true]);
    assert.deepEqual(records.failure!.undelivered, [{id: 'AC-03', state: 'wrong', basis: 'factory'}]); // the other tests passed
    assert.equal(records.open[0].reviewer, ''); // test output is not the reviewer's opinion
    assert.match(records.failure!.detail!, /AC-03/); assert.equal(records.log.filter(line => /^Check failed/.test(line.text)).length, 3);
    const postmortem = await createPostmortem(report.runDirectory, settings, signal, demoPostmortemAgent(0));
    assert.deepEqual(postmortem.rejected_citations, []); assert.deepEqual(postmortem.causal_chain.map(item => item.basis), ['observed', 'observed', 'hypothesis', 'observed']);
    assert.deepEqual(postmortem.causal_chain.map(item => item.evidence.length), [1, 2, 0, 1]);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
});

test('the Machina problem demo really withholds source, and its options cite real records', async () => {
  const runs = await mkdtemp(join(tmpdir(), 'machina-demo-fault-')); process.env.FACTORY_RUNS_DIR = runs;
  try {
    const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}}); const signal = new AbortController().signal;
    const report = await createApp(demoMachinaFault, settings, signal, () => {}, {agent: demoAgent('machina fault', 0), demo: true});
    assert.equal(report.status, 'verification_needed', report.reason); assert.equal(report.buildPassed, true);
    const records = (await loadRunRecords(report.runDirectory))!; assert.deepEqual([records.failure!.kind, records.heal], ['source_did_not_fit', {}]); assert.match(records.failure!.detail!, /^AC-04: app\.js did not fit\. Missing: app\.js lines \d+-\d+$/); assert.equal(report.agent_calls, 4); // one more review, and no repeat of a request that cannot fit
    const heal = await createSelfHeal(report.runDirectory, settings, signal, demoSelfHealAgent(0));
    assert.deepEqual(heal.rejected_citations, []); assert.ok(heal.options[1].cause.evidence.includes('source-requests-1.yml')); assert.deepEqual(heal.new_files, []); assert.deepEqual(heal.options.map(option => option.cause.basis), ['observed', 'observed']);
    assert.match(heal.options[0].cause.evidence[0], /^src\/factory\/bundle\.ts(:\d+)?$/);
    await assert.rejects(createSelfHeal(report.runDirectory, settings, signal), /cannot be sent to a model/);
    // The repair is scripted, but its copy, proof, apply and undo are the real ones, on a stand-in.
    const at = await demoBench(report.runDirectory); const file = join(at.original, 'src/source-packet.ts'); const first = await readFile(file, 'utf8'); const index = () => readFile(join(runs, 'index.jsonl'), 'utf8');
    try {
      await decideSelfHeal(report.runDirectory, {choice: 'option', option: demoRepairOption}); const start = (replace: boolean, bench = at) => startRepair(report.runDirectory, settings, signal, () => {}, {confirm: async () => true, agent: demoRepairAgent(0), replace}, bench);
      await assert.rejects(start(true, {...at, original: workshop.original, mirror: workshop.mirror}), /cannot repair Machina/); await assert.rejects(start(false), MirrorBusyError);
      const repaired = await start(true); assert.deepEqual([repaired.status, repaired.demo], ['agent_reviewed', true], repaired.reason);
      const proof = await proveRepair(report.runDirectory, signal, undefined, at); assert.equal(proof.verdict, 'proven', JSON.stringify(proof)); assert.equal(proof.original.result, 'fixed'); assert.match(proof.original.before, /of app\.js about saving habits missing/); assert.deepEqual([proof.attention, proof.blocked], [[], []]);
      await applyRepair(report.runDirectory, {}, signal, undefined, at); assert.notEqual(await readFile(file, 'utf8'), first); await undoRepair(report.runDirectory, at); assert.equal(await readFile(file, 'utf8'), first);
      const again = await createSelfHeal(report.runDirectory, settings, signal, demoSelfHealAgent(0)); assert.match(again.options[0].cause.claim, /earlier assessment still holds/); assert.deepEqual((await loadRunRecords(report.runDirectory))!.heal!.attempts!.map(item => item.repair!.state), ['undone']);
      assert.doesNotMatch(await index(), /"type":"(resolved|reopened)"/); await assert.rejects(readFile(join(runs, 'mirror.json')), /ENOENT/);
    } finally {await rm(join(at.original, '..'), {recursive: true, force: true});}
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
});

test('the demo chat ends in a brief that the contract and review follow', async () => {
  const runs = await mkdtemp(join(tmpdir(), 'machina-demo-chat-')); process.env.FACTORY_RUNS_DIR = runs;
  try {
    const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
    const signal = new AbortController().signal; const chat = await openChat({settings, agent: demoChatAgent(0)});
    for (const message of demoChat.idea) await chat.send(message, signal);
    assert.deepEqual(chat.brief.open, []);
    const report = await createApp(requestFromBrief(chat.brief), settings, signal, () => {}, {agent: demoAgent('after chat', 0), demo: true, chat: chat.record()});
    assert.equal(report.status, 'agent_reviewed', report.reason); assert.match(report.criteria!.at(-1)!.title, /^Leave out/);
    assert.equal(report.usage!.calls.filter(call => call.stage === 'chat').length, 2); assert.equal(report.agent_calls, 5);
    assert.ok(Math.abs(report.cost_usd! - .96) < 1e-9);
    assert.match(report.runDirectory, /habit-tracker-with-daily-streaks-\w{6}$/); // named from the brief's first line
    assert.match(await readFile(join(report.runDirectory, 'transcript.md'), 'utf8'), /Chat with the operator[\s\S]*Agreed brief[\s\S]*Leave out:\n- Accounts\n- Syncing/);
    await chat.discard(); assert.match(await readFile(join(report.runDirectory, 'chat', 'chat.yml'), 'utf8'), /exchanges:/);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
});
