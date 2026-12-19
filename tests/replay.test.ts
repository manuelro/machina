import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {tmpdir} from 'node:os';
import {parse, stringify} from 'yaml';
import {createApp, type AgentFn} from '../src/factory/controller.js';
import {Settings} from '../src/factory/settings.js';
import {loadPrompts, promptsDirectory} from '../src/factory/prompts.js';
import {listSavedRuns, loadSavedRun} from '../src/factory/saved-run.js';
import {listReplayableRuns, loadRecording, replayRun, replaysDirectory, type ReplayOptions} from '../src/factory/replay.js';
import {BrowserPlan} from '../src/factory/messages.js';
import type {BrowserObservation} from '../src/factory/evidence.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 60, allowance_usd: 5, minimum_call_usd: .25}});
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .01, usage: {input_tokens: 100, output_tokens: 10}, reason: null, artifacts: '', elapsed_seconds: .01});
const sourceContract = {
  overview: {title: 'Value', summary: 'Change the value.', stack: ['Python'], reuses_existing_assets: true, assets_note: 'Keep the code'},
  criteria: [{id: 'AC-01', description: 'The value becomes two', scope: 'change', verification: 'source'}], assumptions: [],
  change_plan: {summary: 'Update value.py', steps: ['Update value.py'], changes: [{module: 'App', paths: ['value.py'], action: 'modify', description: 'Update the value'}],
    preserved: ['Other files'], validation: ['Review the source'], risks: []},
};
const submission = {status: 'ready_for_review', summary: 'Updated the value.', changed_files: ['value.py'], commands: [], outcomes: [], gaps: [], question: '', reason: ''};
const accepted = {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'value.py sets the value to two.'}], issues: []};
const noModel: AgentFn = async () => {throw new Error('Replay must not call a model');};

type Paths = {project: string; records: string; replays: string; base: string};
async function fixture(run: (paths: Paths) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-replay-')));
  const paths = {base, project: join(base, 'project'), records: join(base, 'records'), replays: join(base, 'replays')};
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = paths.records;
  try {
    await mkdir(paths.project); await mkdir(paths.records);
    await writeFile(join(paths.project, 'value.py'), 'value = 1\n');
    await writeFile(join(paths.project, 'helper.py'), 'def helper():\n    return 0\n');
    await run(paths);
  } finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
}
/** A source-only run: contract, Builder (edits value.py), review. */
async function recordSourceRun(project: string) {
  const agent: AgentFn = async request => {
    if (request.role === 'builder') {await writeFile(join(project, 'value.py'), 'value = 2\n'); return ok(submission);}
    return ok(request.prompt.includes('value = 2') ? accepted : sourceContract);
  };
  const report = await createApp('Change the value to two', settings, new AbortController().signal, () => {}, {externalProject: project, agent, confirm: async () => true});
  assert.equal(report.status, 'agent_reviewed', report.reason);
  return report;
}
const replay = (run: string, paths: Paths, options: ReplayOptions = {}) => replayRun(run, {directory: paths.replays, liveAgent: noModel, ...options});
/** A copy of prompts/ with one template edited. */
async function editedPrompts(base: string, name: string, edit: (text: string) => string) {
  const directory = join(base, 'prompts'); await cp(promptsDirectory, directory, {recursive: true});
  await writeFile(join(directory, `${name}.md`), edit(await readFile(join(directory, `${name}.md`), 'utf8')));
  return loadPrompts(directory);
}

test('an unchanged recording matches every call, calls no model and ends as recorded', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const outcome = await replay(recorded.runDirectory, paths);
  assert.deepEqual(outcome.rows.map(row => [row.purpose, row.status]), [['contract', 'same'], ['implementation', 'same'], ['review', 'same']]);
  assert.equal(outcome.stop, undefined); assert.deepEqual(outcome.unused, []);
  assert.equal(outcome.report.status, recorded.status); assert.equal(outcome.recorded.status, recorded.status);
  assert.equal(outcome.rows[0].cost_usd, .01); assert.deepEqual(outcome.rows[0].tokens, {input: 100, cached: 0, output: 10});
  assert.match(outcome.summary, /All 3 calls matched/);
  assert.equal(await readFile(join(paths.project, 'value.py'), 'utf8'), 'value = 2\n');
}));

test('a changed template stops at the first call that uses it, with the first differing line', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const prompts = await editedPrompts(paths.base, 'external-specifier-review', text => text.replace(/^/, 'Read every line twice.\n'));
  const outcome = await replay(recorded.runDirectory, paths, {prompts});
  assert.deepEqual(outcome.rows.map(row => row.status), ['same', 'same', 'differs']);
  const stop = outcome.stop!;
  assert.equal(stop.call, 3); assert.equal(stop.purpose, 'review');
  assert.equal(stop.cause, "Machina's input changed");
  assert.equal(stop.currentLine, 'Read every line twice.'); assert.equal(stop.line, (await readFile(stop.currentPrompt!, 'utf8')).split('\n').indexOf('Read every line twice.') + 1);
  assert.equal(await readFile(stop.currentPrompt!, 'utf8'), (await readFile(join(outcome.report.runDirectory, 'message-3-prompt.txt'), 'utf8')));
  assert.equal(stop.recordedPrompt, join(recorded.runDirectory, 'message-3-prompt.txt'));
  assert.equal(outcome.report.status, 'interrupted'); assert.match(outcome.report.reason, /Offline replay stopped at call 3/);
}));

test('an extra call stops and is named; missing calls are listed as unused', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const log = join(recorded.runDirectory, 'messages.jsonl');
  const lines = (await readFile(log, 'utf8')).trim().split('\n');
  // Without the review in the recording, the current code makes one call more than it has.
  await writeFile(log, lines.slice(0, 4).join('\n') + '\n');
  const extra = await replay(recorded.runDirectory, paths);
  assert.equal(extra.stop?.call, 3); assert.equal(extra.stop?.cause, 'the current code makes a call the recording does not have');
  // With one more call in the recording than the code makes, it is reported as not made.
  await writeFile(log, lines.join('\n') + '\n');
  await writeFile(join(recorded.runDirectory, 'message-4-prompt.txt'), 'A later review');
  await appendFile(log, JSON.stringify({id: 'message-4', sender: 'controller', recipient: 'specifier', purpose: 'review_context', round: 1, parents: [], prompt: join(recorded.runDirectory, 'message-4-prompt.txt'), context: []}) + '\n');
  const fewer = await replay(recorded.runDirectory, paths);
  assert.equal(fewer.stop, undefined); assert.deepEqual(fewer.unused, [{call: 4, purpose: 'review_context'}]);
  assert.match(fewer.summary, /1 recorded calls were not made/);
}));

test('browser captures are served with their screenshots; a changed plan stops', async () => fixture(async paths => {
  const assertion = {purpose: 'acceptance' as const, criterion_ids: ['AC-01'], selector: '#wordmark', kind: 'style' as const, property: 'color', expected: 'rgb(255, 255, 255)', comparison: 'equals' as const};
  const plan = BrowserPlan.parse({pages: [{path: '/', width: 1280, height: 800, reduced_motion: false, actions: [], assertions: [assertion]}]});
  const contract = {...sourceContract, criteria: [{id: 'AC-01', description: 'The wordmark is white', scope: 'change', verification: 'browser'}]};
  let captures = 0;
  const observation = (round: number, stage: 'before' | 'after', artifact: string): BrowserObservation => ({id: `capture-${captures}`, criterionIds: ['AC-01'], round, stage, timestamp: new Date().toISOString(),
    url: 'http://127.0.0.1:3017/', server: {pid: 123, project: paths.project, owned: false}, viewport: {width: 1280, height: 800}, reducedMotion: false,
    action: 'style #wordmark color', expected: assertion.expected, actual: assertion.expected, outcome: stage === 'after' ? 'passed' : 'observed', artifact});
  const agent: AgentFn = async request => {
    if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
    if (request.role === 'builder') return ok(submission);
    return ok(request.prompt.includes('Factory-observed browser evidence (') ? accepted : contract);
  };
  const recorded = await createApp('Make the wordmark white', settings, new AbortController().signal, () => {}, {externalProject: paths.project, agent, confirm: async () => true,
    server: async () => ({url: 'http://127.0.0.1:3017', project: paths.project, owned: false, pid: 123, close: async () => {}}),
    browser: async (_server, artifacts) => ({close: async () => {}, run: async (_plan, round, stage) => {
      const file = `round-${round}-${stage}-attempt-${++captures}.png`;
      await mkdir(artifacts, {recursive: true}); await writeFile(join(artifacts, file), `png ${captures}`);
      return [observation(round, stage, `browser/${file}`)];
    }})});
  assert.equal(recorded.status, 'agent_reviewed', recorded.reason);
  assert.equal((await readdir(recorded.runDirectory)).filter(name => /^browser-capture-\d+\.yml$/.test(name)).length, captures);

  const outcome = await replay(recorded.runDirectory, paths, {liveServer: async () => {throw new Error('no real server in replay');}, liveBrowser: async () => {throw new Error('no real browser in replay');}});
  assert.equal(outcome.stop, undefined, outcome.summary);
  assert.ok(outcome.rows.every(row => row.status === 'same'));
  assert.equal(outcome.report.status, 'agent_reviewed');
  const copied = (await readdir(join(outcome.report.runDirectory, 'browser'))).sort();
  assert.deepEqual(copied, (await readdir(join(recorded.runDirectory, 'browser'))).sort());
  assert.deepEqual(outcome.report.browserEvidence, recorded.browserEvidence);
  const last = outcome.rows.length;
  assert.match(await readFile(join(outcome.report.runDirectory, `message-${last}-prompt.txt`), 'utf8'), /Attached browser screenshots \(in this order\):\n1\. round-1-after/);

  const captureFile = join(recorded.runDirectory, 'browser-capture-2.yml');
  const capture = parse(await readFile(captureFile, 'utf8'));
  capture.selectedPages = [0];
  await writeFile(captureFile, stringify(capture));
  const selectionMismatch = await replay(recorded.runDirectory, paths);
  assert.equal(selectionMismatch.stop?.capture, 2);
  assert.match(selectionMismatch.stop!.cause, /browser plan differs/);
  delete capture.selectedPages;
  capture.plan.pages[0].assertions[0].expected = 'rgb(0, 0, 0)';
  await writeFile(captureFile, stringify(capture));
  const changed = await replay(recorded.runDirectory, paths);
  assert.equal(changed.stop?.capture, 2); assert.equal(changed.stop?.cause, 'browser plan differs from the recording at capture 2');

  await rm(captureFile);
  const {browserCaptures: _captures, ...saved} = parse(await readFile(recorded.report, 'utf8'));
  await writeFile(recorded.report, stringify({...saved, browserEvidence: recorded.browserEvidence})); // older reports carried the records
  const old = await replay(recorded.runDirectory, paths);
  assert.equal(old.stop?.cause, 'recording predates per-capture browser records');
}));

test('a project file edited since recording is named as the cause', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const bundle = parse(await readFile(join(recorded.runDirectory, 'bundle-1.yml'), 'utf8'));
  assert.match(bundle.included.find((entry: {path: string}) => entry.path === 'value.py').sha256, /^[a-f0-9]{64}$/);
  await writeFile(join(paths.project, 'value.py'), 'value = 3\n');
  const outcome = await replay(recorded.runDirectory, paths);
  assert.equal(outcome.stop?.call, 3);
  assert.equal(outcome.stop?.cause, 'project changed since recording: value.py');
  assert.deepEqual(outcome.stop?.changedFiles, ['value.py']);
  // Storage compresses older evidence; the replay must reach the same conclusion from it.
  for (const name of (await readdir(recorded.runDirectory)).filter(name => /^(bundle|message)-.*\.(yml|txt)$|^messages\.jsonl$|^base-context\.txt$/.test(name))) {
    const file = join(recorded.runDirectory, name); await writeFile(`${file}.gz`, gzipSync(await readFile(file))); await rm(file);
  }
  const compressed = await replay(recorded.runDirectory, paths);
  assert.deepEqual([compressed.stop?.call, compressed.stop?.cause, compressed.stop?.changedFiles], [3, 'project changed since recording: value.py', ['value.py']]);
}));

test('runs replay cannot handle are refused with their reason', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const reportFile = join(recorded.runDirectory, 'report.yml');
  const saved = parse(await readFile(reportFile, 'utf8'));
  await writeFile(reportFile, stringify({...saved, externalProject: undefined}));
  await assert.rejects(loadRecording(recorded.runDirectory), /generated-app run.*not saved round by round/);
  await writeFile(reportFile, stringify({...saved, externalProject: join(paths.base, 'gone')}));
  await assert.rejects(loadRecording(recorded.runDirectory), /project directory no longer exists/);
  assert.deepEqual(await listReplayableRuns(), []);
  await writeFile(reportFile, stringify(saved));
  assert.equal((await listReplayableRuns())[0].calls, 3);
  await rm(join(recorded.runDirectory, 'messages.jsonl'));
  await assert.rejects(loadRecording(recorded.runDirectory), /no messages\.jsonl/);
}));

test('live mode calls the model only after confirmation and never calls the Builder', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const reviewEdit = await editedPrompts(paths.base, 'external-specifier-review', text => 'Review carefully.\n' + text);
  const events: string[] = [];
  const live: AgentFn = async request => {events.push(`live ${request.role}`); return ok(accepted);};
  const declined = await replay(recorded.runDirectory, paths, {prompts: reviewEdit, liveAgent: live, confirmLive: async () => {events.push('asked'); return false;}});
  assert.deepEqual(events, ['asked']); assert.equal(declined.stop?.call, 3);

  events.length = 0;
  const continued = await replay(recorded.runDirectory, paths, {prompts: reviewEdit, liveAgent: live, confirmLive: async request => {
    events.push(`asked ${request.call} ${request.purpose}`); assert.equal(request.allowance_usd, 5); assert.ok(request.chars > 0); return true;
  }});
  assert.deepEqual(events, ['asked 3 review', 'live specifier']);
  assert.equal(continued.stop, undefined); assert.equal(continued.liveFrom, 3);
  assert.deepEqual(continued.rows.map(row => row.status), ['same', 'same', 'live']);
  assert.equal(continued.report.status, 'agent_reviewed');
  assert.deepEqual((await loadSavedRun(continued.report.report)).replay, {from: recorded.runDirectory, live_from: 3});

  events.length = 0;
  const contractEdit = await editedPrompts(join(paths.base, 'contract'), 'specifier-contract', text => 'Plan carefully.\n' + text);
  const reachesBuilder = await replay(recorded.runDirectory, paths, {prompts: contractEdit, liveAgent: async request => {events.push(`live ${request.role}`); return ok(sourceContract);}, confirmLive: async () => true});
  assert.deepEqual(events, ['live specifier']);
  assert.equal(reachesBuilder.stop?.call, 2); assert.equal(reachesBuilder.stop?.cause, 'the change reaches implementation; use a normal run');
  assert.equal(reachesBuilder.stop?.liveAllowed, false);
  assert.equal(await readFile(join(paths.project, 'value.py'), 'utf8'), 'value = 2\n');
}));

test('replay output goes to the replays directory and is marked as a replay', async () => fixture(async paths => {
  const recorded = await recordSourceRun(paths.project);
  const before = await listSavedRuns();
  const outcome = await replay(recorded.runDirectory, paths);
  assert.ok(outcome.report.runDirectory.startsWith(paths.replays + '/'));
  assert.deepEqual(await listSavedRuns(), before);
  const saved = await loadSavedRun(outcome.report.report);
  assert.deepEqual(saved.replay, {from: recorded.runDirectory});
  assert.ok((await stat(join(outcome.report.runDirectory, 'replay.yml'))).isFile());
  assert.equal(replaysDirectory(), resolve(import.meta.dirname, '..', 'replays'));
}));
