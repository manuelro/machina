import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {renderToString} from 'ink';
import {spentText, TimeAndCost, timeText} from '../src/cli/ui/usage.js';
import {runClock} from '../src/factory/clock.js';
import type {RunReport} from '../src/factory/controller.js';
import {loadUsage, readTokens, totals, type RunUsage} from '../src/factory/usage.js';

const report = {elapsed_seconds: 127, waiting_seconds: 13, agent_calls: 3, agent_call_limit: 11, known_cost_usd: .75, cost_usd: .75, unknown_cost_calls: 0} as RunReport;
const call = (stage: 'contract' | 'build' | 'review', round: number, seconds: number, cost_usd: number | null, input: number, cached: number, output: number) =>
  ({stage, round, seconds, cost_usd, tokens: {input, cached, output}, model: 'model-a'});
const usage: RunUsage = {allowance_usd: 5, checks: [{round: 1, seconds: 5}], calls: [
  call('contract', 0, 55, .26, 30_533, 14_211, 6_442), call('build', 1, 40, .27, 72_548, 50_460, 4_167), call('review', 1, 14, .22, 26_851, 2_549, 1_367)]};
const draw = (value: RunUsage | undefined, run = report) => renderToString(<TimeAndCost report={run} usage={value} noColor/>, {columns: 90});

test('waiting for the operator does not use up the run time limit', async () => {
  const clock = runClock(.15);
  clock.pause(); await delay(250); assert.equal(clock.signal.aborted, false); assert.ok(clock.worked() < .1);
  clock.resume(); assert.ok(clock.waited() >= .2); assert.ok(clock.remaining() > 0);
  const keepAlive = setTimeout(() => {}, 1000); await delay(250); clearTimeout(keepAlive);
  assert.equal(clock.signal.aborted, true); assert.equal(clock.signal.reason.name, 'TimeoutError');
});

test('cached input is counted once for each runtime, and unreported tokens stay unknown', () => {
  const raw = {input_tokens: 100, cache_read_tokens: 60, cache_write_tokens: 10, output_tokens: 5};
  assert.deepEqual(readTokens(raw, 'claude'), {input: 170, cached: 60, output: 5});
  assert.deepEqual(readTokens(raw, 'codex'), {input: 100, cached: 60, output: 5});
  assert.equal(readTokens({}, 'claude'), null);
  assert.equal(totals([...usage.calls, {...usage.calls[0], tokens: null}]).tokens, null);
});

test('the page shows each step, totals without waiting time, cache share, model and limits', () => {
  const text = draw(usage);
  assert.match(text, /Contract\s+55s\s+\$0\.26\s+30\.5k\s+6\.4k/); assert.match(text, /Round 1\s+Build\s+40s\s+\$0\.27\s+72\.5k/);
  assert.match(text, /Checks\s+5s\s+–\s+–/); assert.match(text, /Total\s+1m 54s\s+\$0\.75\s+129\.9k\s+12\.0k/);
  assert.match(text, /Waiting for your reply\s+13s, not counted/); assert.match(text, /Reused from cache\s+52%/);
  assert.match(text, /model-a/); assert.match(text, /\$0\.75 of \$5\.00 · 3 of 11 agent calls/); assert.match(text, /list price/);
  assert.match(draw(usage, {...report, demo: true}), /sample numbers\. The demo is free/);
  assert.match(draw(undefined), /No agent calls were recorded/);
});

test('an unreported cost is never shown as a number', () => {
  const text = draw({...usage, calls: usage.calls.map(item => ({...item, cost_usd: null}))});
  assert.match(text, /Total\s+1m 54s\s+not reported/); assert.doesNotMatch(text, /\$/);
  assert.equal(spentText({known_usd: 0, unknown_calls: 1}), 'cost not reported');
  assert.equal(spentText({known_usd: .2, unknown_calls: 1}), 'at least $0.20, rest not reported');
});

test('runs saved before usage was recorded are rebuilt from their messages', async () => {
  const run = await mkdtemp(join(tmpdir(), 'machina-usage-'));
  try {
    const reply = {elapsed_seconds: 10, reported_cost_usd: .1, usage: {input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4}};
    const purposes = ['contract', 'implementation', 'clarification', 'implementation', 'review', 'revision', 'review', 'review_correction'];
    await writeFile(join(run, 'settings.yml'), 'runtime: claude\nlimits: {allowance_usd: 5}\n');
    await writeFile(join(run, 'messages.jsonl'), purposes.flatMap(purpose => [{purpose}, {reply}]).map(row => JSON.stringify(row)).join('\n'));
    const loaded = (await loadUsage(run))!;
    assert.deepEqual(loaded.calls.map(item => `${item.stage} ${item.round}`), ['contract 0', 'build 1', 'question 1', 'build 1', 'review 1', 'build 2', 'review 2', 'review 2']);
    const old = {...report, waiting_seconds: undefined};
    assert.equal(timeText(old, loaded), '1m 20s of agent work'); assert.match(draw(loaded, old), /did not record the time spent on checks/);
    assert.equal(await loadUsage(join(run, 'missing')), undefined);
  } finally {await rm(run, {recursive: true, force: true});}
});
