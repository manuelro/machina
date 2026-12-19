import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {renderToString} from 'ink';
import {stringify} from 'yaml';
import {CheckDetail, CheckList, checkPages} from '../src/cli/ui/checks.js';
import {ResultSummary, resultPresentation, reviewedCriteria} from '../src/cli/ui/result.js';
import type {RunReport} from '../src/factory/controller.js';
import {humanVerified, isComplete, isVerificationPending} from '../src/factory/review-outcome.js';
import {detailsFromReport} from '../src/factory/run-details.js';
import {confirmCheck} from '../src/factory/run-records.js';
import {loadRecovery} from '../src/factory/recovery.js';
import {loadSavedRun} from '../src/factory/saved-run.js';

const long = `The wordmark color comes from the surface behind it. ${'If that surface changes, the color is computed again. '.repeat(12)}LAST WORD.`;
async function fixture(work: (run: string, project: string, report: RunReport) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-confirm-'))); const run = join(root, 'runs/one'); const project = join(root, 'project');
  process.env.FACTORY_RUNS_DIR = join(root, 'runs');
  try {
    await mkdir(run, {recursive: true}); await mkdir(project); await writeFile(join(project, 'wall.ts'), 'one'); await writeFile(join(project, 'other.ts'), 'unrelated');
    const report: RunReport = {status: 'verification_needed', reason: 'Source reviewed; evidence needed', externalProject: project, runDirectory: run, report: join(run, 'report.yml'), transcript: join(run, 'transcript.md'),
      latestWorkspace: project, reviewedSource: null, build: null, buildPassed: null, checks: [],
      criteria: ['AC-01', 'AC-02', 'AC-03'].map(id => ({id, title: `Title ${id}`, description: long, scope: 'change', verification: 'source'})),
      review: {status: 'revise', issues: [], criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'wall.ts:1 sets it'}, {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: long}, {id: 'AC-03', verdict: 'uncertain', gap: 'source', evidence: 'Not supplied'}]},
      selfReported: {status: 'ready_for_review', summary: '', changed_files: ['wall.ts', '../outside.ts'], commands: [], outcomes: [], gaps: [], question: '', reason: ''},
      cost_usd: 1, known_cost_usd: 1, unknown_cost_calls: 0, agent_calls: 3, agent_call_limit: 11, elapsed_seconds: 60, cycles_used: 1, cycles_limit: 3, questions_used: 0, questions_limit: 2, gaps: []};
    await writeFile(join(run, 'report.yml'), stringify(report));
    await writeFile(join(run, 'bundle-1.yml'), stringify({included: [{path: 'wall.ts', sha256: createHash('sha256').update('one').digest('hex')}, {path: 'other.ts', sha256: 'never cited, so never compared'}]}));
    await work(run, project, report);
  } finally {delete process.env.FACTORY_RUNS_DIR; await rm(root, {recursive: true, force: true});}
}

test('a run is complete once the operator confirms every unproven check, and the agents’ record is unchanged', () => fixture(async run => {
  const before = await readFile(join(run, 'report.yml'), 'utf8');
  await confirmCheck(run, 'AC-02', 'Checked at 3 widths');
  let saved = await loadSavedRun(run);
  assert.equal(humanVerified(saved), false); assert.equal(isVerificationPending(saved), true); // one is still open
  await confirmCheck(run, 'AC-03', ''); saved = await loadSavedRun(run);
  assert.equal(humanVerified(saved), true); assert.equal(isComplete(saved), true); assert.equal(isVerificationPending(saved), false);
  assert.equal(saved.status, 'verification_needed'); assert.equal(await readFile(join(run, 'report.yml'), 'utf8'), before);
  const result = resultPresentation(saved, true);
  assert.equal(result.title, 'Update complete · 2 checks confirmed by you'); assert.equal(result.tone, 'success');
  const text = renderToString(<ResultSummary report={saved} editing noColor/>, {columns: 100});
  assert.match(text, /1\/3 met by the reviewer/); assert.match(text, /AC-02 by you · \w+ \d+ · "Checked at 3 widths"/); assert.doesNotMatch(text, /Accepted|Needs attention/);
  await assert.rejects(loadRecovery(run), /Completed and demo runs cannot be resumed/);
  await confirmCheck(run, 'AC-03', undefined); assert.equal(isComplete(await loadSavedRun(run)), false); // withdrawn
}));

test('a confirmation lapses when the reviewed source changes, but not when an unrelated file does', () => fixture(async (run, project) => {
  await confirmCheck(run, 'AC-02', ''); await confirmCheck(run, 'AC-03', '');
  await writeFile(join(project, 'other.ts'), 'edited'); assert.equal(humanVerified(await loadSavedRun(run)), true);
  await writeFile(join(project, 'wall.ts'), 'two'); const saved = await loadSavedRun(run);
  assert.equal(humanVerified(saved), false); assert.equal(saved.confirmationLapsed, true);
  assert.match(renderToString(<ResultSummary report={saved} editing noColor/>, {columns: 100}), /no longer counts: the source has changed/);
  await assert.rejects(confirmCheck(run, 'AC-02', ''), /wall\.ts changed after the review/); // the other verdicts are out of date too
}));

test('only unproven checks can be confirmed: never failed ones, and never beside a failed one', () => fixture(async (run, _project, report) => {
  await assert.rejects(confirmCheck(run, 'AC-01', ''), /cannot be confirmed/); await assert.rejects(confirmCheck(run, 'AC-99', ''), /cannot be confirmed/);
  report.review!.criteria[0].verdict = 'unmet'; await writeFile(join(run, 'report.yml'), stringify(report));
  await assert.rejects(confirmCheck(run, 'AC-02', ''), /cannot be confirmed/);
  // A hand-written or damaged record cannot complete it either.
  await writeFile(join(run, 'confirmed.yml'), stringify({version: 1, source: {}, confirmed: ['AC-01', 'AC-02', 'AC-03'].map(id => ({id, t: new Date().toISOString()}))}));
  assert.equal(isComplete(await loadSavedRun(run)), false);
  await writeFile(join(run, 'confirmed.yml'), '{'); assert.equal((await loadSavedRun(run)).confirmed, undefined);
}));

test('the result names missing source instead of blaming a browser check that passed', () => fixture(async (_run, _project, report) => {
  report.criteria![0].verification = 'browser';
  const result = resultPresentation(report, true);
  assert.match(result.subtitle, /lacked the source/); assert.doesNotMatch(result.subtitle, /Browser/); assert.match(result.next, /View pending checks/);
}));

test('the list stays short, and an open check shows every word across its pages', () => fixture(async (_run, _project, report) => {
  const criteria = reviewedCriteria(report, detailsFromReport(report));
  const choices = [...criteria.map(item => ({id: item.id, label: item.title})), {id: 'back', label: 'Back to result'}];
  const list = renderToString(<CheckList criteria={criteria} choices={choices} selected={0} noColor/>, {columns: 80});
  assert.match(list, /2 checks need you · 1 of 3 met by the reviewer/); assert.match(list, /❯ \? AC-02\s+Title AC-02/); assert.match(list, /did not receive all the source/);
  assert.doesNotMatch(list, /surface/); assert.ok(list.split('\n').length < 16);
  for (const [columns, rows] of [[60, 24], [100, 35], [200, 60]]) {
    const pages = checkPages(criteria[0], columns, rows);
    for (const tab of ['Requirement', "Reviewer's evidence"]) assert.equal(pages.filter(page => page.tab === tab).flatMap(page => page.lines).join(' '), long.replace(/\s+/g, ' ').trim());
    for (const [index] of pages.entries()) {
      const text = renderToString(<CheckDetail criterion={criteria[0]} pages={pages} page={index} noColor/>, {columns});
      assert.doesNotMatch(text, /…/); assert.ok(text.split('\n').length <= rows - 8, `${columns}x${rows} page ${index + 1}`);
    }
  }
}));
