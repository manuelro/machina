import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requestFromBrief} from '../src/factory/brief.js';
import {openChat} from '../src/factory/chat.js';
import {demoAgent, demoChatAgent, demoChat, demoImprovement, demoRequest} from '../src/demo/agent.js';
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
