import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {sourceBundle} from '../src/factory/bundle.js';
import {createApp, type AgentFn, type CheckFn, type ReviewSummary} from '../src/factory/controller.js';
import {loadFailure} from '../src/factory/diagnosis.js';
import type {SourceNeed} from '../src/factory/messages.js';
import {repeatFailure} from '../src/factory/original-failure.js';
import {correctOpenLines, followUpSource, needLine, sourceGap, type SourceRequests} from '../src/factory/review-source.js';
import {MAX_SOURCE_RETRIEVALS} from '../src/factory/run-files.js';
import {Settings} from '../src/factory/settings.js';
import {nameRanges} from '../src/factory/source-context.js';

const machina = fileURLToPath(new URL('..', import.meta.url));
const settings = Settings.parse({runtime: 'claude', limits: {cycles: 1, questions: 1, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 50, minimum_call_usd: .25}});
const filler = (name: string, count: number) => Array.from({length: count}, (_, index) => `// ${name} filler line number ${index + 1}`);
const at = (lines: string[], line: number, ...text: string[]) => {lines.splice(line - 1, text.length, ...text); return lines.join('\n');};
const files = {
  'package.json': '{}',
  'theme/palette.ts': at(filler('palette', 900), 500, 'export const colors = {', '  breakpointTier: [', "    'red',", '  ],', '  last: 1,', '};'),
  'pages/wall.ts': at(filler('wall', 1500), 1, "import {colors} from '../theme/palette.js';") .replace('// wall filler line number 700', 'const tier = colors.breakpointTier;'),
  'pages/huge.ts': at(filler('huge', 6000), 3000, 'const hiddenTable = {', '  first: 1,', '};'), 'notes.md': 'colors are nice', 'logo.png': 'x',
};
type Want = Partial<SourceNeed>;
const need = (want: Want): SourceNeed => ({id: 'AC-01', want: 'lines', path: '', name: '', start: 0, end: 0, ...want});
const lacking = (...needs: Want[]): ReviewSummary => ({status: 'revise', issues: [], criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'More source is needed.'}], needs: needs.map(need)});
const accepted: ReviewSummary = {status: 'accepted', issues: [], criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'It does.'}], needs: []};
async function project(use: (root: string, base: string) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-requests-'))); const root = join(base, 'project'); process.env.FACTORY_RUNS_DIR = join(base, 'runs');
  try {for (const [path, text] of Object.entries(files)) {await mkdir(dirname(join(root, path)), {recursive: true}); await writeFile(join(root, path), text);} await use(root, base);}
  finally {delete process.env.FACTORY_RUNS_DIR; await rm(base, {recursive: true, force: true});}
}
const first = (root: string) => sourceBundle(root, 100_000, ['package.json'], 'package.json', {followUp: true});

test('each kind of request is found, sent in full, and reported', async () => project(async root => {
  const ask = async (want: Want) => {const found = (await followUpSource(root, lacking(want), await first(root), ''))!; return {...found, need: found.needs[0]};};
  const lines = await ask({path: 'pages/wall.ts', start: 700, end: 720}); assert.ok(lines.usable); assert.equal(lines.need.result, 'delivered'); assert.match(lines.bundle.text, /^700: const tier = colors\.breakpointTier;$/m);
  // A plain word is a name when it is asked for as one, and its whole declaration arrives from the file that has it.
  for (const path of ['pages/wall.ts', 'wall.ts', '']) {
    const name = await ask({want: 'name', name: 'colors', path}); assert.equal(name.need.result, 'delivered', path); assert.match(name.bundle.text, /500: export const colors = \{[\s\S]*505: \};/); assert.equal(name.need.targets[0].path, 'theme/palette.ts');
  }
  const file = await ask({want: 'file', path: './theme/palette.ts'}); assert.equal(file.need.result, 'delivered'); assert.match(file.bundle.text, /theme\/palette\.ts \(\d+ chars, complete file\)/);
  const large = await ask({want: 'file', path: 'pages/huge.ts'}); assert.ok(large.usable); assert.equal(large.need.result, 'did_not_fit'); assert.equal(large.need.missing![0].ranges.at(-1)!.end, 6000); assert.ok(large.bundle.text.length <= 100_000);
  for (const [want, why] of [[{path: 'pages/gone.ts', start: 1, end: 2}, /not a file in the project/], [{want: 'name', name: 'neverDeclared'}, /no file in the project mentions/], [{path: 'pages/wall.ts', start: 9000, end: 9001}, /has only 1500 lines/], [{want: 'file', path: 'logo.png'}, /not a text file/], [{want: 'file', path: '../secret.ts'}, /not a file in the project/]] as [Want, RegExp][]) {
    const missing = await ask(want); assert.equal(missing.need.result, 'not_found'); assert.equal(missing.usable, false); assert.match(needLine(missing.need), why);
  }
}));

test('a request already met, or repeated after it did not fit, never pays for another review', async () => project(async root => {
  const want = {path: 'pages/wall.ts', start: 700, end: 720}; const once = (await followUpSource(root, lacking(want), await first(root), ''))!;
  const again = (await followUpSource(root, lacking(want), once.bundle, '', once.needs))!; assert.equal(again.usable, false); assert.equal(again.needs[0].repeated, true); assert.match(needLine(again.needs[0]), /already supplied/);
  const whole = (await followUpSource(root, lacking({want: 'file', path: 'pages/huge.ts'}), await first(root), ''))!;
  assert.equal((await followUpSource(root, lacking({want: 'file', path: 'pages/huge.ts'}), whole.bundle, '', whole.needs))!.usable, false);
  // Asking for the missing part instead is progress, and what came before stays.
  const part = (await followUpSource(root, lacking({path: 'pages/huge.ts', start: 5900, end: 5950}), once.bundle, '', once.needs))!; assert.ok(part.usable); assert.match(part.bundle.text, /^5900: /m); assert.match(part.bundle.text, /^700: const tier/m);
}));

test('proof of finished verdicts is kept when a large request competes with it', async () => project(async root => {
  const before = await sourceBundle(root, 100_000, ['theme/palette.ts'], 'theme/palette.ts:495-510', {followUp: true});
  const review: ReviewSummary = {status: 'revise', issues: [], needs: [{...need({want: 'file', path: 'pages/huge.ts'}), id: 'AC-02'}, {...need({want: 'file', path: 'pages/wall.ts'}), id: 'AC-02'}],
    criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'theme/palette.ts:495-510 sets it'}, {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: 'Not supplied.'}]};
  const found = (await followUpSource(root, review, before, ''))!; assert.ok(found.usable); for (const line of [495, 500, 510]) assert.match(found.bundle.text, new RegExp(`^${line}: `, 'm'));
}));

test('a declaration ends where its block ends, in braces or by indentation', () => {
  const text = ['const before = 1;', 'export function pick({', '  a,', '}) {', '  if (a) {', '    return 1;', '  }', '', '  return 2;', '}', 'const after = 2;'].join('\n');
  assert.deepEqual(nameRanges(text, 'pick'), {defined: true, ranges: [{start: 1, end: 10}]}); assert.deepEqual(nameRanges(text, 'after'), {defined: true, ranges: [{start: 9, end: 11}]});
  assert.deepEqual(nameRanges('def one():\n    a = 1\n\n    return a\n\ndef two():\n    pass', 'one').ranges, [{start: 1, end: 5}]); assert.deepEqual(nameRanges('nothing', 'one'), {defined: false, ranges: []});
});

const spec = {overview: {title: 'Wall', summary: 'Change it', stack: ['TypeScript'], reuses_existing_assets: true, assets_note: 'none'}, criteria: [{id: 'AC-01', title: 'Wall', description: 'It works', scope: 'change', verification: 'source'}], assumptions: []};
const plan = {change_plan: {summary: 'Change', steps: ['Change'], changes: [{title: 'Change', module: 'page', paths: ['package.json'], action: 'modify', description: 'Change'}], preserved: ['Rows'], validation: ['Review'], risks: []}};
/** The real loop with scripted reviews. `kind` chooses an existing project or a newly generated app. */
async function run(root: string, kind: 'existing' | 'new', reviews: ReviewSummary[], limits: Partial<typeof settings.limits> = {}) {
  const prompts: string[] = []; let calls = 0;
  const agent: AgentFn = async request => {
    const reply = request.role === 'builder' ? {status: 'ready_for_review', summary: 'Done', changed_files: ['package.json'], commands: [], outcomes: [], gaps: [], question: '', reason: ''} : calls++ ? (prompts.push(request.prompt), reviews[prompts.length - 1]) : kind === 'existing' ? {...spec, ...plan} : spec;
    if (!reply) throw new Error('One review too many');
    return {version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: 1, reason: null, model: 'm', usage: {}, artifacts: request.artifacts, elapsed_seconds: 1} as Awaited<ReturnType<AgentFn>>;
  };
  const check = (async (_workspace: string, directory: string) => {const snapshot = join(directory, 'source-1'); await cp(root, snapshot, {recursive: true}); return {passed: true, reason: 'Passed', snapshot, directory: join(directory, 'check-1'), dist: join(directory, 'check-1', 'dist'), commands: []};}) as unknown as CheckFn;
  const report = await createApp('Change the wall', {...settings, limits: {...settings.limits, ...limits}}, new AbortController().signal, () => {}, {agent, check, ...(kind === 'existing' ? {externalProject: root} : {})});
  const requests = await readFile(join(report.runDirectory, 'source-requests-1.yml'), 'utf8').then(text => parse(text) as SourceRequests, () => undefined);
  return {report, prompts, requests, failure: await loadFailure(report.runDirectory), names: await readdir(report.runDirectory)};
}
const step = (index: number) => lacking({path: 'pages/wall.ts', start: index * 100, end: index * 100 + 20});

for (const kind of ['existing', 'new'] as const) test(`a reviewer of ${kind === 'new' ? 'a new app' : 'an existing project'} can follow one question to the next until it has its answer`, async () => project(async root => {
  // A new app's first review has every file that fits, so only the file that does not can be missing.
  const path = kind === 'new' ? 'pages/huge.ts' : 'pages/wall.ts'; const name = kind === 'new' ? 'hiddenTable' : 'colors'; const ask = (start: number) => lacking({path, start, end: start + 20}); const late = kind === 'new' ? 5500 : 300;
  const {report, prompts, requests, names} = await run(root, kind, [ask(kind === 'new' ? 5000 : 100), lacking({want: 'name', name}), ask(late), accepted]);
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(prompts.length, 1 + MAX_SOURCE_RETRIEVALS); assert.equal(report.agent_call_limit, 1 + 2 + MAX_SOURCE_RETRIEVALS + 2);
  assert.match(prompts[0], /Requests left in this round after this review: 3\./); assert.match(prompts[1], /Requests left in this round after this review: 2\.[\s\S]*AC-01: pages\/(wall|huge)\.ts:\d+-\d+ is supplied/); assert.match(prompts[3], /last request of this round/);
  assert.match(prompts[2], new RegExp(`const ${name} = \\{`)); assert.match(prompts[2], /Prior review/); assert.match(prompts[3], new RegExp(`^${late}: `, 'm'));
  assert.deepEqual([requests!.passes, requests!.stop, requests!.open.length], [3, 'settled', 0]); for (const pass of [1, 2, 3]) assert.ok(names.includes(`bundle-1-context-${pass}.yml`));
}));

test('each way to end without source is a failure of its own, and repeats without a model', async () => project(async root => {
  const prints = new Set<string>();
  const ends = async (reviews: ReviewSummary[], kind: string, state: string, detail: RegExp) => {
    const {report, failure} = await run(root, 'existing', reviews); assert.equal(report.status, 'verification_needed', report.reason); assert.equal(failure!.kind, kind, JSON.stringify(failure)); assert.equal(failure!.cause, 'missing_context'); assert.match(failure!.detail ?? '', detail);
    prints.add(failure!.fingerprint); const repeated = await repeatFailure(report.runDirectory, machina); assert.equal(repeated.state, state, repeated.text); return repeated;
  };
  assert.match((await ends([step(1), step(2), step(3), step(4)], 'source_requests_used', 'failing', /400-420 was found but never sent: pages\/wall\.ts lines 400-420/)).text, /21 requested lines missing: the round had used 3 of 3 requests/);
  const huge = lacking({want: 'file', path: 'pages/huge.ts'}); await ends([huge, huge], 'source_did_not_fit', 'failing', /did not fit\. Missing: pages\/huge\.ts lines/);
  await ends([lacking({want: 'name', name: 'absentName'})], 'source_not_found', 'unavailable', /absentName was not found/); // the project does not have it, so no repair could find it
  await ends([step(1), step(1)], 'source_asked_again', 'unavailable', /already supplied/);
  await ends([lacking()], 'source_not_named', 'unavailable', /^$/);
  assert.equal(prints.size, 5);
}));

test('what was missing is told apart: never sent, did not fit, not found, or already sent', () => {
  const base = need({path: 'a/wall.ts', start: 1, end: 5}); const at = [{path: 'a/wall.ts', lines: [{start: 1, end: 5}]}];
  const gap = sourceGap({passes: 3, stop: 'requests_used', delivered: [], open: [{...base, result: 'delivered', targets: at}, {...base, result: 'delivered', repeated: true, targets: at},
    {...base, want: 'file', path: 'b.ts', result: 'did_not_fit', targets: [{path: 'b.ts', lines: 'whole', total: 90}], missing: [{path: 'b.ts', ranges: [{start: 50, end: 90}]}]}, {...base, want: 'name', path: '', name: 'gone', result: 'not_found', targets: []}]});
  assert.deepEqual(gap.counts, {'never sent': 1, 'already sent': 1, 'did not fit': 1, 'not found': 1}); assert.equal(gap.files, 2);
  assert.deepEqual(gap.pieces.map(piece => [piece.path, piece.name, piece.lines, piece.state]), [['a/wall.ts', '', '1-5', 'never sent'], ['a/wall.ts', '', '1-5', 'already sent'], ['b.ts', '', '50-90', 'did not fit'], ['', 'gone', '', 'not found']]);
  assert.equal(correctOpenLines('AC-01: a.ts:1-2 is supplied: a.ts lines 1-2'), 'AC-01: a.ts:1-2 was found but never sent: a.ts lines 1-2');
});

test('a review is kept when too little is left to pay for another', async () => project(async root => {
  const {report, prompts, requests, failure} = await run(root, 'existing', [step(1)], {allowance_usd: 3.1});
  assert.equal(report.status, 'verification_needed', report.reason); assert.equal(prompts.length, 1); assert.equal(requests!.stop, 'run_limit'); assert.equal(failure!.cause, 'limit'); assert.equal(report.review!.needs!.length, 1);
}));
