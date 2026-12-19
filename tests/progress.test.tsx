import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToString} from 'ink';
import {ProgressSummary, ProgressView} from '../src/cli/ui/progress.js';
import {advance, browserCheckSummary, describeChecks, describeProblem, finish, type Progress, type ProgressEvent} from '../src/factory/progress.js';
import type {FactoryCheck} from '../src/factory/evidence.js';
import {accountText, tightWindow} from '../src/factory/account.js';
import {spokenMinutes} from '../src/factory/clock.js';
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


test('incomplete browser evidence keeps its verification label during review and displays a warning', () => {
  const progress = play([...start, [30, step(1, 'check', 'Verifying the rendered app')],
    [32, {type: 'checked', round: 1, passed: false, summary: 'Browser evidence incomplete', failures: ['AC-01: SVG paint is a gradient reference']}],
    [33, step(1, 'review')]]);
  const draw = (value: Progress) => renderToString(<ProgressView progress={value} title="Wordmark" now={34_000} noColor external/>, {columns: 100});
  const text = draw(progress);
  assert.match(text, /\? Verify\s+Browser evidence incomplete/);
  assert.match(text, /AC-01: SVG paint is a gradient reference/); assert.doesNotMatch(text, /✖ Read source/);
  const updated = advance(progress, {type: 'checked', round: 1, passed: true, summary: 'Browser assertions checked', failures: []}, 35_000);
  assert.match(draw(updated), /✔ Verify\s+Browser assertions checked/);
  assert.doesNotMatch(draw(updated), /Browser evidence incomplete|SVG paint/);
});


test('repeated long browser failures have unique row keys and remain compact on a narrow terminal', context => {
  const errors: unknown[][] = [];
  context.mock.method(console, 'error', (...args: unknown[]) => {errors.push(args);});
  const raw = 'AC-01: ' + JSON.stringify({target: 'radial-gradient('.repeat(150), reference: 'other-gradient('.repeat(150)});
  const progress = play([...start, [30, step(1, 'check')], [32, {type: 'checked', round: 1, passed: false, summary: 'Browser: 3 failed · 10 blocked', failures: [raw,raw,raw]}], [33, step(1, 'review')]]);
  const text = renderToString(<ProgressView progress={progress} title="Marquee" now={34_000} noColor external/>, {columns: 70});
  assert.equal(errors.some(args => args.join(' ').includes('same key')), false);
  assert.ok(text.split('\n').length < 22); assert.ok(text.length < 1200);
  assert.match(text, /Verify/); assert.match(text, /Review it/);
  const compact = browserCheckSummary({id:'comparison',criterionIds:['AC-01'],round:1,stage:'after',timestamp:'',url:'http://localhost:3000',server:{pid:1,project:'/project',owned:false},viewport:{width:800,height:900},reducedMotion:false,action:'style_match #banner background-image',expected:'#card',actual:raw,outcome:'failed'});
  assert.equal(compact, 'AC-01 · 800×900: background-image differs from reference');
  assert.doesNotMatch(compact, /radial-gradient|target/);
});

test('a repair of Machina says so in its headline and steps, and never mentions an app', () => {
  const progress = play([[0, {type: 'contract', improving: true}], [20, {type: 'approved', criteria: 4, byOperator: true}], [20, step(1, 'build')], [95, step(1, 'check', 'Repeating the original failure')]]);
  const draw = (value: Progress, demo = false) => renderToString(<ProgressView progress={value} title="Repair" now={97_000} repair="Serve named symbols" demo={demo} noColor/>, {columns: 80}); const text = draw(progress);
  assert.match(text, /Machina is repairing itself\s+1m 37s/); assert.match(text, /Fix: Serve named symbols/); assert.match(text, /changes only if you apply the repair/);
  assert.match(text, /✔ Repair Machina\s+Builder\s+1m 15s/); assert.match(text, /● Check the repair\s+Repeating the original failure/); assert.match(text, /· Review the repair/); assert.doesNotMatch(text, /the app|Improving|Building/);
  assert.match(draw(play([[0, {type: 'contract', improving: true}]])), /planning the repair/); assert.doesNotMatch(draw(progress, true), /Your Machina/); // the demo says this itself
  assert.match(view(play([[0, {type: 'contract', improving: true}], [20, step(1, 'build')]]), 30), /● Make the change/);
});

test('the header shows how much of the account is used, and a window that has reset is never a reason to ask', () => {
  const windows = [{name: 'session' as const, used: .56, resets_at: 2_000}, {name: 'week' as const, used: .44, resets_at: 9_000}];
  assert.match(view(play([...start, [30, {type: 'account', windows}]]), 42), /42s · session 56% used/); assert.doesNotMatch(view(play(start), 42), /used/);
  assert.equal(tightWindow(windows, 50, 1_000_000)!.name, 'session'); assert.equal(tightWindow(windows, 50, 3_000_000), undefined); assert.equal(tightWindow(windows, 40, 3_000_000)!.name, 'week'); assert.equal(tightWindow(undefined, 1), undefined);
  assert.match(accountText([{...windows[1], used: .97}, windows[0]]), /^weekly limit 97% used, resets /);
  assert.deepEqual([600, 90, 60, 45, 300.04, 2700].map(spokenMinutes), ['10 minutes', '1.5 minutes', '1 minute', '45 seconds', '5 minutes', '45 minutes']);
});
