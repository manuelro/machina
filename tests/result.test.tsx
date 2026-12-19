import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToString} from 'ink';
import {ResultSummary, ResultDetails, detailPages, resultPresentation} from '../src/cli/ui/result.js';
import {failedTests} from '../src/factory/progress.js';
import {detailsFromReport, loadRunDetails, type RunDetails} from '../src/factory/run-details.js';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import type {RunReport} from '../src/factory/controller.js';

const report: RunReport = {status: 'agent_reviewed', reason: 'Accepted review', runDirectory: '/runs/example', report: '/runs/example/report.yml',
  transcript: '/runs/example/transcript.md', latestWorkspace: '/runs/example/workspace', reviewedSource: '/runs/example/source-1',
  build: '/runs/example/check-1/dist', buildPassed: true, workspaceMatchesBuild: true,
  review: {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', evidence: 'Source and build checked'}], issues: []},
  selfReported: null, cost_usd: null, known_cost_usd: 0, unknown_cost_calls: 3, agent_calls: 3, agent_call_limit: 11,
  elapsed_seconds: 120, cycles_used: 1, cycles_limit: 3, questions_used: 0, questions_limit: 2, gaps: ['Browser verification remains independent']};
const blocked: RunReport = {...report, status: 'blocked', reason: 'Builder blocked: Browser checks could not run under the available execution permissions.',
  workspaceMatchesBuild: false, baseApp: {runDirectory: '/runs/original', source: '/runs/original/workspace'},
  review: {status: 'revise', criteria: Array.from({length: 11}, (_, i) => ({id: `AC-${i + 1}`, verdict: i < 7 ? 'met' : 'uncertain', evidence: 'Check browser behavior'})), issues: ['Browser checks are outstanding']}};

const page = (input: RunReport, tab: string, details: RunDetails = detailsFromReport(input), part = 0) => {
  const index = detailPages(input, details).map((item, i) => ({...item, i})).filter(item => item.tab === tab)[part].i;
  return renderToString(<ResultDetails report={input} details={details} page={index} noColor/>, {columns: 90});
};

test('result semantics distinguish completed, incomplete, failed and cancelled work without treating build success as acceptance', () => {
  for (const [input, title, tone] of [
    [report, 'Update complete', 'success'], [blocked, 'Update incomplete', 'warning'],
    [{...report, status: 'error', reason: 'Runtime failed'}, 'Update failed', 'error'],
    [{...report, status: 'interrupted'}, 'Update cancelled', 'warning'],
    [{...report, status: 'limit_reached'}, 'Update incomplete', 'warning'],
    [{...report, buildPassed: false}, 'Update failed', 'error'],
    [{...report, review: null}, 'Update incomplete', 'warning'],
    [{...report, workspaceMatchesBuild: false}, 'Update incomplete', 'warning'],
  ] as const) {
    const result = resultPresentation(input, true); assert.equal(result.title, title); assert.equal(result.tone, tone);
  }
  const result = resultPresentation(blocked, true);
  assert.equal(result.signals.find(signal => signal.label === 'Build')?.value, 'Passed for a previous snapshot');
  assert.match(result.signals.find(signal => signal.label === 'Review')!.value, /7\/11 met · 4 uncertain/);
  assert.equal(result.accepted, false);
});

test('the default result is concise and readable without color; evidence and accounting are available in details', () => {
  const summary = renderToString(<ResultSummary report={blocked} editing noColor/>, {columns: 80});
  assert.match(summary, /Update incomplete/); assert.match(summary, /Not checked since the last build/);
  assert.match(summary, /Browser checks could not run/); assert.doesNotMatch(summary, /Cost:|Agent calls:|Transcript:|\/runs\/example|AC-01=/);
  assert.doesNotMatch(summary, /\x1b\[/); assert.ok(summary.split('\n').length < 25);
  const happened = page(blocked, 'What happened');
  assert.match(happened, /Newer edits not checked · 2m 00s in total · cost not reported/); assert.match(happened, /Why it stopped\s+Builder blocked: Browser checks/);
  const files = page(blocked, 'Files');
  assert.match(files, /\/runs\/example/); assert.match(files, /Latest source\s+workspace\/\s+not checked since it changed/); assert.match(files, /Checked source\s+source-1\//);
  // Internal codes and contract jargon stay in report.yml.
  for (const tab of ['What happened', 'Criteria', 'Files']) assert.doesNotMatch(page(blocked, tab), /Status code|evidence methods|Reviewed source|undefined/);
});

test('verification-only runs have a distinct build-ready outcome and a focused pending-check list, including legacy runs', () => {
  const pending: RunReport = {...blocked, status: 'verification_needed', workspaceMatchesBuild: true,
    verificationNeeded: blocked.review!.criteria.filter(criterion => criterion.verdict === 'uncertain').map(criterion => ({...criterion, description: 'Check visible error messages in the browser'}))};
  for (const status of ['verification_needed', 'limit_reached', 'blocked'] as const) {
    const presentation = resultPresentation({...pending, status}, true);
    assert.equal(presentation.title, 'Build ready · verification pending'); assert.equal(presentation.accepted, false);
  }
  const criteria = page(pending, 'Criteria');
  assert.match(criteria, /Criteria 1\/2/); assert.match(criteria, /\? AC-8\s+Check visible error messages/); assert.match(criteria, /Not proven: Check browser behavior/);
  // What needs attention comes first; the rest continues on the second page.
  const second = page(pending, 'Criteria', undefined, 1); assert.ok(second.indexOf('? AC-11') > 0 && second.indexOf('? AC-11') < second.indexOf('✔ AC-1 '));
  assert.doesNotMatch(criteria, /✔/); assert.match(page(pending, 'Criteria', undefined, 1), /✔ AC-1 /);
  assert.match(page(pending, 'What happened'), /waiting for evidence/); assert.match(page(pending, 'What happened'), /4 criteria need evidence/);
});

test('a failed focused test is a failure even when the application build passed', () => {
  const failed: RunReport = {...report, status: 'limit_reached', checks: [
    {kind: 'build', passed: true, command: ['npm', 'run', 'build'], log: null, reason: 'passed'},
    {kind: 'test', passed: false, command: ['npm', 'run', 'test:factory'], log: null, reason: 'blank-input assertion failed'},
  ]};
  const outcome = resultPresentation(failed, true);
  assert.equal(outcome.title, 'Update failed'); assert.equal(outcome.accepted, false);
  assert.equal(outcome.signals.find(signal => signal.label === 'Build')?.value, 'Passed for current source');
  assert.equal(outcome.signals.find(signal => signal.label === 'Focused tests')?.value, 'Failed');
});

test('failing test names are read from common runners, and unknown output yields none', () => {
  assert.deepEqual(failedTests('✔ ok (1ms)\n✖ AC-03 rejects blank names (0.6ms)\nℹ fail 1\n✖ failing tests:\n✖ AC-03 rejects blank names (0.6ms)'), ['AC-03 rejects blank names']);
  assert.deepEqual(failedTests('\u001b[31m   × AC-01 adds 5ms\u001b[39m\n  ✕ AC-02 counts (3 ms)\nnot ok 4 - AC-05 saves'), ['AC-01 adds', 'AC-02 counts', 'AC-05 saves']);
  assert.deepEqual(failedTests('AssertionError: expected false'), []);
});

test('details explain each round from saved evidence, including runs from before focused checks', async () => {
  const run = await mkdtemp(join(tmpdir(), 'machina-details-'));
  try {
    const check = (passed: boolean) => ({passed, checks: [{kind: 'build', passed: true, log: null, reason: ''},
      {kind: 'test', passed, log: join('/old/place', 'check-test.log'), reason: '', output: passed ? '' : '✖ AC-01 rejects blanks (1ms)'}]});
    const save = (name: string, value: unknown) => writeFile(join(run, name), stringify(value));
    await save('check-1.yml', check(false)); await save('review-1.yml', {criteria: [{id: 'AC-01', verdict: 'unmet'}]});
    await save('check-2.yml', check(true)); await save('review-2.yml', {criteria: [{id: 'AC-01', verdict: 'unmet'}]});
    await save('check-3.yml', {passed: false});
    await save('spec.yml', {criteria: [{id: 'AC-01', description: 'Blank names are rejected', verification: 'test'}]});
    await save('request.yml', {name: 'habit-tracker'});
    const failed: RunReport = {...report, runDirectory: run, status: 'limit_reached', buildPassed: false, build: null, cycles_used: 3, cost_usd: 0.004, review: null};
    const text = page(failed, 'What happened', await loadRunDetails(failed));
    assert.match(text, /Habit Tracker · Not accepted · stopped after 3 rounds · 2m 00s in total · under \$0\.01/);
    assert.match(text, /Round 1\s+Build passed\s+Tests FAILED\s+→ sent back to the Builder\s+✖ AC-01 rejects blanks/);
    assert.match(text, /Round 2\s+Build passed\s+Tests passed\s+→ sent back to the Builder\s+✖ AC-01 Blank names are rejected/);
    assert.match(text, /Round 3\s+Build FAILED\s+→ round limit reached/); assert.match(text, /The limit of 3 rounds was reached/);
    assert.doesNotMatch(text, /real browser/);
  } finally {await rm(run, {recursive: true, force: true});}
});

test('a run that stopped before any code says so plainly', () => {
  const early: RunReport = {...report, status: 'error', reason: 'Account limit reached', buildPassed: null, build: null, reviewedSource: null, review: null, cost_usd: 0};
  assert.match(page(early, 'What happened'), /stopped before any check · 2m 00s in total · \$0\.00/); assert.match(page(early, 'What happened'), /Why it stopped\s+Account limit reached/);
  assert.match(page(early, 'Criteria'), /No criteria were written/); assert.doesNotMatch(page(early, 'Files'), /source|Built app/);
});

test('external source review does not imply a build or executed tests', () => {
  const external: RunReport = {...report, externalProject: '/legacy/project', baseApp: undefined,
    build: null, buildPassed: null, reviewedSource: null, workspaceMatchesBuild: null, checks: [],
    criteria: [{id: 'AC-01', title: 'Update the value', description: 'The value becomes two', scope: 'change', verification: 'source'}],
    review: {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'The source sets the value to two.'}], issues: []}};
  const result = resultPresentation(external, true);
  assert.equal(result.title, 'Update complete'); assert.equal(result.accepted, true);
  assert.match(result.subtitle, /No builds or tests were run/);
  assert.equal(result.signals.some(signal => signal.label === 'Build' || signal.label === 'Focused tests'), false);
  assert.match(result.signals.find(signal => signal.label === 'Review')!.value, /Source reviewed/);
  const pending = resultPresentation({...external, status: 'verification_needed', review: {status: 'revise',
    criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Necessary source was omitted.'}], issues: []}}, true);
  assert.equal(pending.title, 'Update needs verification'); assert.equal(pending.accepted, false);
});


test('browser counts remain visible when a review failed before recording a completed round', () => {
  const input: RunReport = {...report, externalProject: '/project', buildPassed: null, build: null, reviewedSource: null,
    review: null, cycles_used: 0, status: 'error', reason: 'Historical runtime failure',
    browserEvidence: [{id: 'browser-1-after-1', criterionIds: ['AC-01'], round: 1, stage: 'after', timestamp: '2026-12-17',
      url: 'http://127.0.0.1:3001/', server: {pid: 1, project: '/project', owned: false}, viewport: {width: 1280, height: 800},
      reducedMotion: false, action: 'visible wordmark', expected: 'true', actual: 'true', outcome: 'passed'}]};
  const result = resultPresentation(input, true);
  assert.match(result.signals.find(signal => signal.label === 'Browser')!.value, /1 assertions passed/);
  assert.equal(result.accepted, false);
});


test('a resumed implementation remains saved when readiness is blocked and no new files were changed', () => {
  const resumed: RunReport = {...report, status:'verification_needed', externalProject:'/project', resumedFrom:'/runs/parent',
    buildPassed:null, build:null, reviewedSource:null, checks:[], review:null, browserBlocker:'Reference is not ready',
    selfReported:{status:'ready_for_review',summary:'No further source changes',changed_files:[],commands:[],outcomes:[],gaps:[],question:'',reason:''}};
  const result=resultPresentation(resumed,true);
  assert.equal(result.title,'Update needs verification');assert.equal(result.accepted,false);
  assert.equal(result.signals.find(signal=>signal.label==='Implementation')?.value,'Source saved');
});
