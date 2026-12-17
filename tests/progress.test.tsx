import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToString} from 'ink';
import {ProgressSummary, ProgressView} from '../src/cli/ui/progress.js';
import {advance, describeChecks, describeProblem, finish, type Progress, type ProgressEvent} from '../src/factory/progress.js';
import type {FactoryCheck} from '../src/factory/evidence.js';
import type {RunReport} from '../src/factory/controller.js';

const play = (events: [number, ProgressEvent][]) => events.reduce<Progress | undefined>((progress, [second, event]) => advance(progress, event, second * 1000), undefined)!;
const step = (round: number, name: 'build' | 'check' | 'review', note?: string): ProgressEvent => ({type: 'step', round, limit: 3, step: name, note});
const start: [number, ProgressEvent][] = [[0, {type: 'contract', improving: false}], [20, {type: 'approved', criteria: 5, byOperator: true}], [20, step(1, 'build')]];
const view = (progress: Progress, second: number) => renderToString(<ProgressView progress={progress} title={'Habit\ntracker'} now={second * 1000} noColor/>, {columns: 80});
const summary = (progress: Progress) => renderToString(<ProgressSummary progress={progress} noColor/>, {columns: 80});
const check = (kind: FactoryCheck['kind'], passed: boolean, output = ''): FactoryCheck => ({kind, passed, output, command: [], log: null, reason: ''});
const report = (over: Partial<RunReport>) => ({status: 'blocked', cycles_used: 1, cycles_limit: 3, review: null, checks: [], ...over}) as RunReport;

test('the current step has its own timer, and finished steps keep their time', () => {
  const text = view(play([...start, [95, step(1, 'check')]]), 97);
  assert.match(text, /Building: Habit tracker\s+1m 37s/); assert.match(text, /✔ Contract\s+5 criteria, approved by you/);
  assert.match(text, /Round 1 of up to 3/); assert.match(text, /✔ Build the app\s+Builder\s+1m 15s/);
  assert.match(text, /● Check it\s+installing, building and running tests…\s+2s/); assert.match(text, /· Review it/);
});

test('a Builder question is shown without restarting the step timer', () => {
  const asked = play([...start, [30, step(1, 'build', 'Builder asked: "Which day starts the week?"')]]);
  assert.match(view(asked, 42), /● Build the app\s+Builder asked: "Which day starts the week\?"\s+22s\s+waiting for the Specifier's answer…/);
  assert.doesNotMatch(view(advance(asked, step(1, 'build'), 50_000), 51), /asked|waiting/);
});

test('a rejected round shrinks to its reason and the next round says why it exists', () => {
  const failed = describeChecks([check('build', true), check('test', false, '✖ AC-03 blank names (1ms)')]);
  const progress = play([...start, [30, step(1, 'check')], [32, {type: 'checked', round: 1, ...failed}], [32, step(1, 'review')],
    [40, {type: 'rejected', round: 1, ...failed}], [40, step(2, 'build')]]);
  const text = view(progress, 41);
  assert.match(text, /✖ Round 1\s+Tests failed → sent back to the Builder\s+✖ AC-03 blank names/);
  assert.match(text, /Round 2 of up to 3\s+fixing what failed/); assert.equal(text.match(/Build the app/g)?.length, 1);
  const during = view(play([...start, [30, step(1, 'check')], [32, {type: 'checked', round: 1, ...failed}], [32, step(1, 'review')]]), 33);
  assert.match(during, /✖ Check it\s+Tests failed\s+2s\s+✖ AC-03 blank names/);
});

test('a problem names the failed check first, then criteria', () => {
  const criteria = [{id: 'AC-01', verdict: 'met'}, {id: 'AC-02', verdict: 'unmet'}, {id: 'AC-03', verdict: 'uncertain'}];
  assert.equal(describeProblem([check('build', true), check('typecheck', false), check('test', false)], criteria).summary, 'Types and tests failed');
  assert.equal(describeProblem([check('build', true)], criteria).summary, 'AC-02 not met');
  assert.equal(describeProblem([check('build', true)], [criteria[2]]).summary, 'AC-03 not proven');
  assert.equal(describeChecks([check('build', true), check('typecheck', true), check('test', true)]).summary, 'Build, types and tests passed');
});

test('the closing summary follows the report for every way a run can end', () => {
  const reviewing = play([...start, [30, step(1, 'check')], [32, {type: 'checked', round: 1, ...describeChecks([check('build', true)])}], [32, step(1, 'review')]]);
  const review = {status: 'revise' as const, issues: [], criteria: [{id: 'AC-02', verdict: 'unmet' as const, evidence: ''}]};
  for (const [input, expected] of [
    [{status: 'agent_reviewed', review}, /✔ Round 1\s+Build passed → accepted/],
    [{status: 'verification_needed', review}, /\? Round 1\s+Build passed → waiting for evidence/],
    [{status: 'limit_reached', cycles_limit: 1, review}, /✖ Round 1\s+AC-02 not met → round limit reached/],
    [{status: 'limit_reached', review}, /AC-02 not met → stopped/],
    [{status: 'interrupted', cycles_used: 0}, /Stopped: you cancelled during the review/],
    [{status: 'error', cycles_used: 0}, /Stopped: the run ended during the review/],
  ] as [Partial<RunReport>, RegExp][]) assert.match(summary(finish(reviewing, report(input))), expected);
  const early = play([[0, {type: 'contract', improving: false}]]);
  assert.match(summary(finish(early, report({status: 'error'}))), /✖ Contract\s+Stopped: the run ended before any code was written/);
});
