import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateRun, requestComplexity, type HistorySample} from '../src/factory/estimate.js';
import {estimateText} from '../src/cli/ui/contract.js';
import {Settings} from '../src/factory/settings.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 600, run_seconds: 2700, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});

test('request complexity is bounded and increases with longer, multi-feature requests', () => {
  for (const req of ['x', 'a very long request '.repeat(20), 'add, mark, streaks and persist with validation']) {
    const c = requestComplexity(req);
    assert.ok(c >= 0.75 && c <= 1.6, `in range: ${c}`);
  }
  assert.ok(requestComplexity('add habits, streaks, and persistence with reminders') > requestComplexity('a counter'));
});

test('with no history the estimate uses seeded defaults and an ordered, budget-bounded range', () => {
  const e = estimateRun('a habit tracker', settings, []);
  assert.equal(e.samples, 0);
  assert.match(e.basis, /seeded defaults/);
  assert.ok(e.low <= e.typical && e.typical <= e.high);
  assert.ok(e.high <= settings.limits.run_seconds);
});

test('history blends the estimate toward observed per-cycle durations', () => {
  const history: HistorySample[] = [{elapsed_seconds: 300, cycles_used: 1}, {elapsed_seconds: 360, cycles_used: 2}];
  const withHistory = estimateRun('a habit tracker', settings, history);
  const seeded = estimateRun('a habit tracker', settings, []);
  assert.match(withHistory.basis, /based on 2 prior runs/);
  assert.equal(withHistory.samples, 2);
  assert.ok(withHistory.typical > seeded.typical); // observed per-cycle (200) exceeds the 120 prior
});

test('malformed or zero-duration history samples are ignored', () => {
  const history: HistorySample[] = [{elapsed_seconds: 0, cycles_used: 1}, {elapsed_seconds: 200, cycles_used: 0}];
  const e = estimateRun('a habit tracker', settings, history);
  assert.equal(e.samples, 0);
  assert.match(e.basis, /seeded defaults/);
});

test('the high bound never exceeds the run-time budget', () => {
  const tight = Settings.parse({...settings, limits: {...settings.limits, run_seconds: 60}});
  const e = estimateRun('add habits, streaks, persistence, reminders, and tags', tight, [{elapsed_seconds: 1200, cycles_used: 1}]);
  assert.ok(e.high <= Math.max(tight.limits.run_seconds, e.typical));
});

test('estimateText is short, and says when it is only a guess', () => {
  const estimate = {low: 90, typical: 240, high: 840, samples: 4, basis: 'based on 4 prior runs'};
  assert.equal(estimateText(estimate), 'usually about 4 min, up to 14 min');
  assert.equal(estimateText({...estimate, samples: 0}), 'no past runs to go by; roughly 4 min, up to 14 min');
  assert.equal(estimateText({...estimate, high: 240}), 'usually about 4 min');
  assert.equal(estimateText({...estimate, cost_usd: .54}), 'usually about $0.54 and 4 min, up to 14 min');
  assert.equal(estimateText(), 'no estimate available');
});

test('cost estimates use only past runs on the same runtime that reported a cost', () => {
  const run = {elapsed_seconds: 100, cycles_used: 1};
  const history: HistorySample[] = [{...run, runtime: 'claude', cost_usd: .4}, {...run, runtime: 'claude', cost_usd: .6}, {...run, runtime: 'claude', cost_usd: null}, {...run, runtime: 'codex', cost_usd: null}];
  assert.equal(estimateRun('x', settings, history).cost_usd, .5);
  assert.equal(estimateRun('x', {...settings, runtime: 'codex'}, history).cost_usd, undefined);
});
