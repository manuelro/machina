import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {contextFor, sourceSection, missingSourceRanges, requestedSourceRanges} from '../src/factory/source-context.js';
import {sourceBundle, hasNewSourceEvidence, retainsSourceSupport} from '../src/factory/bundle.js';
import {followUpSource} from '../src/factory/review-source.js';
import {createApp, type AgentFn} from '../src/factory/controller.js';
import {Settings} from '../src/factory/settings.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';

test('follow-up reserves spare space for citations across files before optional opening lines', async t => {
  const root = await mkdtemp(join(tmpdir(), 'machina-citations-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const paths = ['first.ts', 'second.ts'];
  for (const path of paths) {
    const opening = Array(11).fill('// optional ' + 'x'.repeat(2300));
    await writeFile(join(root, path), [...opening, '// ' + path + 'y'.repeat(45_000)].join('\n'));
  }
  const before = await sourceBundle(root, 100_000, [], '', {followUp: true});
  const {bundle, usable} = (await followUpSource(root, {
    status: 'revise', issues: [], criteria: [
      {id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Need first.ts:12 and second.ts:12'},
    ],
  }, before, ''))!;
  assert.ok(usable);
  for (const path of paths) {
    assert.ok(bundle.text.includes('12: // ' + path + 'y'.repeat(45_000)));
    assert.deepEqual(bundle.included.find(item => item.path === path)?.ranges, [{start: 12, end: 12}]);
  }
  assert.doesNotMatch(bundle.text, /optional|Requested source not supplied/);
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= bundle.budget);
});

test('follow-up summarizes long omission lists without cutting a range', async t => {
  const root = await mkdtemp(join(tmpdir(), 'machina-notice-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await writeFile(join(root, 'wall.ts'), Array(1600).fill('// ' + 'x'.repeat(100)).join('\n'));
  const spans = Array.from({length: 180}, (_, i) => 1201 + 2 * i);
  const request = 'wall.ts:1-1100, ' + spans.map(n => `${n}-${n}`).join(', ');
  const bundle = await sourceBundle(root, 100_000, ['wall.ts'], request, {followUp: true});
  const wall = bundle.included[0]!;
  const last = wall.ranges![0]!.end;
  assert.ok(last > 800 && last < 1100);
  const missing = [{start: last + 1, end: 1100}, ...spans.map(start => ({start, end: start}))];
  assert.deepEqual(wall.missingRanges, missing);
  assert.deepEqual(bundle.omitted.find(item => item.missingRanges)?.missingRanges, missing);
  assert.match(bundle.text, /Requested source not supplied\. See bundle metadata for all missing spans\.\n$/);
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= bundle.budget);
});

for (const count of [1, 310, 100]) {
  test(`follow-up supplies a complete numbered file of ${count} lines without stale omissions`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'machina-complete-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const lines = Array.from({length: count}, (_, i) => `// ${i} ${'x'.repeat(count === 1 ? 31_000 : 90)}`);
    await writeFile(join(root, 'wall.ts'), lines.join('\n'));
    await writeFile(join(root, 'support.ts'), 'export const proof = true;');
    const before = await sourceBundle(root, 100_000, ['support.ts'], 'support.ts', {followUp: true});
    const {bundle, usable} = (await followUpSource(root, {
      status: 'revise', issues: [], criteria: [
        {id: 'AC-01', verdict: 'met', evidence: 'support.ts establishes proof'},
        {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: `Need wall.ts:1-${count}`},
      ],
    }, before, ''))!;
    assert.ok(usable);
    assert.deepEqual(bundle.included.find(entry => entry.path === 'support.ts'), before.included[0]);
    assert.match(bundle.text, /export const proof = true;/);
    assert.ok(bundle.text.includes(lines.map((line, i) => `${i + 1}: ${line}\n`).join('')));
    const wall = bundle.included.find(entry => entry.path === 'wall.ts')!;
    assert.deepEqual(wall.ranges, [{start: 1, end: count}]);
    assert.equal(wall.missingRanges, undefined);
    assert.deepEqual(bundle.omitted, []);
    assert.doesNotMatch(bundle.text, /Requested source not supplied/);
    assert.equal(bundle.used, bundle.text.length);
    assert.ok(bundle.used <= 100_000);
  });
}

for (const end of [400, 1600]) {
  test(`follow-up expands requested wall excerpts through line ${end} within the review budget`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'machina-excerpts-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    const lines = Array.from({length: 1800}, (_, i) => `const wall${i + 1} = "${'x'.repeat(52)}";`);
    await writeFile(join(root, 'wall.ts'), lines.join('\n'));
    await writeFile(join(root, 'support.ts'), 'export const proof = true;');
    await writeFile(join(root, 'other.ts'), 'const unrelated = true;');
    const before = await sourceBundle(root, 100_000, ['support.ts'], 'support.ts', {followUp: true});
    const {bundle, usable} = (await followUpSource(root, {
      status: 'revise', issues: [], criteria: [
        {id: 'AC-01', verdict: 'met', evidence: 'support.ts establishes proof'},
        {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: `Need wall.ts:1750-1751, 1-${end}`},
      ],
    }, before, ''))!;
    assert.ok(usable);
    assert.equal(bundle.budget, 100_000);
    assert.equal(bundle.used, bundle.text.length);
    assert.ok(bundle.used <= bundle.budget);
    assert.deepEqual(bundle.included.find(entry => entry.path === 'support.ts'), before.included[0]);
    assert.match(bundle.text, /export const proof = true;/);
    assert.doesNotMatch(bundle.text, /const unrelated/);
    const wall = bundle.included.find(entry => entry.path === 'wall.ts')!;
    const delivered = bundle.text.split('\n').filter(line => /^\d+: const wall/.test(line));
    const last = end === 400 ? end : delivered.length - 2;
    assert.ok(last >= 400 && last < 1600);
    const expected = [...lines.slice(0, last).map((line, i) => `${i + 1}: ${line}`), ...[1750, 1751].map(n => `${n}: ${lines[n - 1]}`)];
    assert.deepEqual(delivered, expected);
    assert.deepEqual(wall.ranges, [{start: 1, end: last}, {start: 1750, end: 1751}]);
    const rendered = sourceSection('wall.ts', lines.join('\n'), bundle.budget, [], wall.ranges, [], true)!;
    assert.ok(bundle.text.includes(rendered.text));
    assert.equal(wall.bytes, rendered.text.length);
    const missing = last === end ? undefined : [{start: last + 1, end}];
    assert.deepEqual(wall.missingRanges, missing);
    assert.deepEqual(bundle.omitted.filter(item => item.missingRanges).map(item => [item.path, item.missingRanges]),
      missing ? [['wall.ts', missing]] : []);
    if (missing) assert.ok(bundle.text.includes(`wall.ts:${last + 1}-${end}`));
    else assert.doesNotMatch(bundle.text, /Requested source not supplied/);
  });
}

/** Four files with named missing lines, met proof with and without lines, and far more optional content than fits. */
async function crowdedFollowUp(t: {after(fn: () => Promise<void>): void}, missingLines: number) {
  const root = await mkdtemp(join(tmpdir(), 'machina-crowded-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const raw = (name: string) => Array.from({length: 1000}, (_, i) => `const ${name}${i + 1} = "${'x'.repeat(80)}";`).join('\n');
  const names = (stem: string, count: number) => Array.from({length: count}, (_, i) => `${stem}${i + 1}`);
  const [needed, loose, proof] = [names('needed', 4), names('loose', 4), names('proof', 2)];
  for (const name of [...needed, ...loose, ...proof, 'uncited']) await writeFile(join(root, `${name}.ts`), raw(name));
  await writeFile(join(root, 'small.ts'), 'export const small = "WHOLE_PROOF";');
  await mkdir(join(root, 'archive'));
  for (let i = 100; i < 400; i++) await writeFile(join(root, 'archive', `entry-with-a-rather-long-file-name-${i}.txt`), '');
  const delivered = [...loose.map(name => `${name}.ts:301-460`), ...proof.map(name => `${name}.ts:401-430`), 'uncited.ts:601-620'].join('; ');
  const before = await sourceBundle(root, 100_000, [...loose, ...proof, 'uncited', 'small'].map(name => `${name}.ts`), delivered, {followUp: true});
  assert.ok(!before.included.some(entry => entry.missingRanges));
  assert.equal(before.included.find(entry => entry.path === 'small.ts')!.ranges, undefined);
  const wanted = needed.map(name => ({name, start: 501, end: 500 + missingLines}));
  const met = `${proof.map(name => `${name}.ts:401-430`).join('; ')}; uncited.ts and small.ts establish the rest`;
  const {bundle, usable} = (await followUpSource(root, {
    status: 'revise', issues: [`Need ${needed[0]}.ts:501-${500 + missingLines}`], criteria: [
      {id: 'AC-01', verdict: 'met', gap: 'none', evidence: met},
      {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: `${loose.map(name => `${name}.ts`).join(', ')} call code that was not supplied: ${wanted.slice(1).map(({name, start, end}) => `${name}.ts:${start}-${end}`).join('; ')}`},
    ],
  }, before, ''))!;
  const lines = new Set(bundle.text.split('\n'));
  const absent = wanted.map(({name, start, end}) => raw(name).split('\n').slice(start - 1, end).filter((line, i) => !lines.has(`${start + i}: ${line}`)).length);
  return {before, bundle, usable, met, wanted, absent};
}

test('follow-up places requested lines and met proof before the path list and optional excerpts', async t => {
  const {before, bundle, usable, met, absent} = await crowdedFollowUp(t, 180);
  assert.deepEqual(absent, [0, 0, 0, 0]);
  assert.ok(!bundle.included.some(entry => entry.missingRanges));
  assert.ok(!bundle.omitted.some(item => item.missingRanges));
  assert.doesNotMatch(bundle.text, /Requested source not supplied/);
  assert.ok(retainsSourceSupport(before, bundle, met));
  assert.match(bundle.text, /WHOLE_PROOF/);
  assert.ok(usable);
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= 100_000);
  // The optional content did not all fit, so the order decided what was left out.
  assert.match(bundle.text, /other paths omitted from this prompt; inventory is incomplete/);
  assert.doesNotMatch(bundle.text, /^460: const loose/m);
});

test('follow-up still reports the missing spans when the required lines alone exceed the budget', async t => {
  const {before, bundle, usable, met, wanted, absent} = await crowdedFollowUp(t, 400);
  assert.ok(absent.every(count => count > 0 && count < 400));
  for (const [index, {name, start, end}] of wanted.entries()) {
    const path = `${name}.ts`; const entry = bundle.included.find(item => item.path === path)!;
    const missing = missingSourceRanges([{start, end}], entry.ranges);
    assert.equal(missing.reduce((sum, range) => sum + range.end - range.start + 1, 0), absent[index]);
    assert.deepEqual(entry.missingRanges, missing);
    assert.deepEqual(bundle.omitted.find(item => item.path === path && item.missingRanges)?.missingRanges, missing);
    for (const range of missing) assert.ok(bundle.text.includes(`\n${path}:${range.start}-${range.end}\n`));
  }
  assert.match(bundle.text, /Requested source not supplied \(4 spans/);
  assert.ok(retainsSourceSupport(before, bundle, met));
  assert.ok(usable);
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= 100_000);
});

const surfaceLines = Array.from({length: 1200}, (_, i) => `const filler${i + 1} = ${i + 1};`);
surfaceLines[899] = 'export function resolveSurface(kind: string) {';
surfaceLines[900] = "  if (kind === 'wall') return 'SURFACE_BRANCH';";
surfaceLines[901] = '}';
surfaceLines[1099] = "const chosen = resolveSurface('wall');";
const cited = [{start: 10, end: 40}];

/** A project whose large file was first supplied as lines 10-40 only. */
async function surfaceProject(t: {after(fn: () => Promise<void>): void}) {
  const root = await mkdtemp(join(tmpdir(), 'machina-symbols-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await writeFile(join(root, 'surface.ts'), surfaceLines.join('\n'));
  const seed = await sourceBundle(root, 100_000, ['surface.ts'], 'surface.ts:10-40', {followUp: true});
  return {root, before: {...seed, included: seed.included.map(entry => ({...entry, ranges: cited}))}};
}

test('follow-up supplies a symbol the reviewer names beside an already delivered range', async t => {
  const {root, before} = await surfaceProject(t);
  const {bundle, usable} = (await followUpSource(root, {
    status: 'revise', issues: [], criteria: [
      {id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'surface.ts:10-40 is supplied, but the resolveSurface branch is needed'},
    ],
  }, before, 'Change filler700'))!;
  assert.match(bundle.text, /^900: export function resolveSurface/m);
  assert.match(bundle.text, /^901: .*SURFACE_BRANCH/m);
  assert.match(bundle.text, /^1100: const chosen = resolveSurface/m);
  const entry = bundle.included.find(item => item.path === 'surface.ts')!;
  assert.deepEqual(missingSourceRanges(cited, entry.ranges), []);
  assert.doesNotMatch(bundle.text, /^700: /m, 'the original request does not name symbols');
  assert.ok(!bundle.omitted.some(item => item.missingSymbols));
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= 100_000);
  assert.ok(usable);
});

test('follow-up supplies a symbol named only in an issue without a line range', async t => {
  const {root, before} = await surfaceProject(t);
  const {bundle, usable} = (await followUpSource(root, {
    status: 'revise', issues: ['Need the resolveSurface branch in surface.ts'], criteria: [
      {id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'The branch was not supplied'},
    ],
  }, before, ''))!;
  assert.match(bundle.text, /900: export function resolveSurface/);
  assert.ok(usable);
});

test('cited lines win a tight budget and the undelivered symbol is recorded', async t => {
  const {root, before} = await surfaceProject(t);
  const request = 'surface.ts:10-40';
  const plain = await sourceBundle(root, 1200, ['surface.ts'], request, {followUp: true});
  const bundle = await sourceBundle(root, 1200, ['surface.ts'], request, {followUp: true, symbols: {names: ['resolveSurface', 'absentName'], paths: ['surface.ts']}});
  const entry = bundle.included.find(item => item.path === 'surface.ts')!;
  assert.deepEqual(missingSourceRanges(cited, entry.ranges), []);
  assert.deepEqual(entry, plain.included.find(item => item.path === 'surface.ts'));
  assert.doesNotMatch(bundle.text, /900: export function/);
  assert.deepEqual(bundle.omitted.filter(item => item.missingSymbols).map(item => [item.path, item.missingSymbols]), [['surface.ts', ['resolveSurface']]]);
  assert.match(bundle.text, /Requested symbols not supplied in full:\nsurface\.ts: resolveSurface/);
  assert.equal(bundle.used, bundle.text.length);
  assert.ok(bundle.used <= 1200);
  assert.equal(hasNewSourceEvidence(before, bundle, ['surface.ts'], request), false);
});

test('a new symbol excerpt is new evidence once, with or without a cited range', async t => {
  const {root, before} = await surfaceProject(t);
  const symbols = {names: ['resolveSurface'], paths: ['surface.ts']};
  const after = await sourceBundle(root, 100_000, ['surface.ts'], 'surface.ts:10-40', {followUp: true, symbols});
  for (const request of ['surface.ts:10-40', 'resolveSurface in surface.ts']) {
    assert.equal(hasNewSourceEvidence(before, after, ['surface.ts'], request), true);
    assert.equal(hasNewSourceEvidence(after, after, ['surface.ts'], request), false);
  }
  const unnamed = await sourceBundle(root, 100_000, ['surface.ts'], 'surface.ts:10-40', {followUp: true});
  assert.equal(hasNewSourceEvidence(before, unnamed, ['surface.ts'], 'surface.ts:10-40'), false);
});

test('requested symbols exclude file names, criterion IDs and prose, and their excerpts are bounded', async () => {
  // Loaded here so the regression above fails on its own assertion in code without these helpers.
  const {requestedSymbols, symbolWindows} = await import('../src/factory/source-context.js');
  assert.deepEqual(requestedSymbols('AC-02 needs src/CtaButton.tsx:1-9 and CtaButton.tsx: the resolveSurface branch, `render`, close(), MAX_SIZE and `const`. The JSON MUST stay.', ['src/CtaButton.tsx']).sort(),
    ['MAX_SIZE', 'close', 'render', 'resolveSurface']);
  const raw = Array.from({length: 2000}, (_, i) => i === 1500 ? 'function pick() {' : i % 50 === 0 ? 'pick();' : i % 50 === 25 ? 'pickOther();' : '').join('\n');
  const windows = symbolWindows(raw, 'pick');
  assert.equal(windows.length, 6);
  assert.deepEqual(windows.map(window => window.definition), [true, false, false, false, false, false]);
  assert.deepEqual(windows[0].range, {start: 1497, end: 1541});
  assert.ok(windows.every(({range}) => range.end - range.start <= 44));
  assert.deepEqual(symbolWindows(raw, 'Pick'), []);
});

const intro = 'This is an improvement to an existing app.\n\nExisting app source:\n';
const inventory = 'File inventory (4 files):\n  package.json\n  src/a.ts\n  src/big.ts\n  src/trap.ts\n';
// A complete file whose content contains a line in the exact header form.
const trap = 'export const note = `\n----- src/a.ts (12 chars, complete file) -----\nnot a section`;\n';
const big = Array.from({length: 400}, (_, i) => i === 200 ? 'export const target = 1;' : `const filler${i} = ${i};`).join('\n');
const sections = [
  sourceSection('package.json', '{"name":"x"}\n', 10_000, [])!.text,
  sourceSection('src/a.ts', 'export const a = 1;\n', 10_000, [])!.text,
  sourceSection('src/trap.ts', trap, 10_000, [])!.text,
  sourceSection('src/big.ts', big, 1_500, ['target'])!.text,
];
const base = intro + inventory + sections.join('') + '\n\nBundle omissions:\nNo source files were omitted.';

test('contextFor keeps the inventory and the named sections, in the order given', () => {
  assert.match(sections[3], /\(excerpts; 400 total lines/);
  const result = contextFor(base, ['src/big.ts', 'src/a.ts']);
  // The preamble stays: without it the agent is not told it is changing an existing app.
  assert.ok(result.startsWith(intro + inventory.trimEnd()));
  assert.doesNotMatch(result, /Bundle omissions|package\.json \(/);
  assert.ok(result.indexOf('----- src/big.ts (excerpts; 400 total lines; omitted lines were not reviewed) -----') < result.indexOf('----- src/a.ts (20 chars, complete file) -----'));
  assert.match(result, /201: export const target = 1;/);
  assert.ok(result.includes(sections[1]));
});

test('contextFor reports a path with no section and is not fooled by header-like file content', () => {
  const result = contextFor(base, ['src/trap.ts', 'src/missing.ts']);
  assert.ok(result.includes(sections[2]), 'the complete file is kept whole');
  assert.match(result, /\n\nsrc\/missing\.ts: not in the initial context$/);
  // The header-like line inside trap.ts did not create a section for src/a.ts.
  assert.equal(contextFor(base, ['src/a.ts']).match(/----- src\/a\.ts/g)?.length, 1);
  assert.ok(contextFor(base, ['src/a.ts']).includes('export const a = 1;'));
  assert.equal(contextFor('', ['src/a.ts']), '');
});

test('requested ranges exceed 200 lines when they fit, and omissions are exact when they do not', () => {
  const raw = Array.from({length: 900}, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
  const wanted = [{start: 100, end: 650}];
  const fullRequest = sourceSection('big.ts', raw, 20_000, [], wanted, [], true)!;
  assert.deepEqual(missingSourceRanges(wanted, fullRequest.ranges), []);
  assert.match(fullRequest.text, /650: const line650/);
  const limited = sourceSection('big.ts', raw, 2000, [], wanted, [], true)!;
  assert.ok(limited.text.length <= 2000);
  const missing = missingSourceRanges(wanted, limited.ranges);
  assert.ok(missing.length > 0); assert.equal(missing.at(-1)!.end, 650);
  assert.equal(missing[0].start, limited.ranges!.find(range => range.start === 100)!.end + 1);
});

test('multi-span citations retain every range without borrowing another file or sentence', () => {
  const prose = 'pages/page.tsx:584-609 and 623-637 render content. components/Button.tsx:135-158 and 545-563 render a link. '
    + 'pages/page.tsx:10-20, 30–40, and 50-60 supply helpers. Another observation has 90-100 pixels.';
  assert.deepEqual(requestedSourceRanges('pages/page.tsx', prose), [
    {start:584,end:609},{start:623,end:637},{start:10,end:20},{start:30,end:40},{start:50,end:60},
  ]);
  assert.deepEqual(requestedSourceRanges('components/Button.tsx', prose), [{start:135,end:158},{start:545,end:563}]);
  assert.deepEqual(requestedSourceRanges('page.tsx', 'not-page.tsx:1-9'), []);
  assert.deepEqual(requestedSourceRanges('page.tsx', '`page.tsx:10-20` and `30-40` supply the style.'), [{start:10,end:20},{start:30,end:40}]);
  assert.deepEqual(requestedSourceRanges('page.tsx', 'page.tsx:10-20, 16 copies of text.'), [{start:10,end:20}]);
});

test('source follow-up keeps cited mount, CTA and route proof while adding a missing branch', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-retained-context-')));
  const project = join(root, 'project'); const records = join(root, 'records');
  try {
    await mkdir(project);
    const large = (name: string) => Array.from({length: 2200}, (_, i) => `const ${name}${i + 1} = 'legacy line ${i + 1}';`).join('\n');
    await writeFile(join(project, 'wall.tsx'), large('wall').replace("const wall623 = 'legacy line 623';", "const wall623 = 'banner appearance';"));
    await writeFile(join(project, 'hero.tsx'), large('hero'));
    await writeFile(join(project, 'cta.tsx'), 'export const cta = "KEYBOARD_CTA";');
    await writeFile(join(project, 'index.tsx'), 'export {default} from "./wall"; // ROUTE_PROOF');
    const spec = {
      overview: {title: 'Banner', summary: 'Add a banner', stack: ['web'], reuses_existing_assets: true, assets_note: 'Keep source'},
      criteria: [1,2].map(n => ({id: `AC-0${n}`, description: n === 1 ? 'Mount the banner and preserve the CTA' : 'Keep the branch', verification: 'source', scope: 'change'})), assumptions: [],
      change_plan: {summary: 'Banner', steps: ['Edit wall'], changes: [{module: 'page', paths: ['wall.tsx','hero.tsx','cta.tsx','index.tsx'], action: 'modify', description: 'Add banner'}], preserved: [], validation: ['Review source'], risks: []},
    };
    let reviews = 0;
    const report = await createApp('Add a banner', settings, new AbortController().signal, () => {}, {externalProject: project, runsDirectory: records,
      agent: async request => {
        if (request.role === 'builder') return ok({status: 'ready_for_review', summary: 'Done', changed_files: ['wall.tsx','hero.tsx'], commands: [], outcomes: [], gaps: [], question: '', reason: ''});
        if (!request.prompt.includes('Current source bundle:')) return ok(spec);
        if (++reviews === 1) {
          assert.match(request.prompt, /KEYBOARD_CTA/); assert.match(request.prompt, /ROUTE_PROOF/); assert.match(request.prompt, /637: const wall637/);
          return ok({status:'revise', criteria:[{id:'AC-01', verdict:'met', gap:'none', evidence:'wall.tsx:1-11 and 623-637, cta.tsx and index.tsx establish mount and CTA'},
            {id:'AC-02', verdict:'uncertain', gap:'source', evidence:'Need wall.tsx:1800-1850 for the active branch'}], issues:[]});
        }
        const current = request.prompt.split('Current source bundle:')[1].split('Pre-edit context')[0];
        assert.match(current, /KEYBOARD_CTA/); assert.match(current, /ROUTE_PROOF/);
        assert.match(current, /1: const wall1/); assert.match(current, /637: const wall637/); assert.match(current, /1850: const wall1850/);
        assert.match(request.prompt, /Prior review \(historical conclusions/);
        return ok({status:'accepted', criteria:[1,2].map(n=>({id:`AC-0${n}`,verdict:'met',gap:'none',evidence:'Current requested and retained code supplied'})),issues:[]});
      }});
    assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(reviews, 2);
    const first = await sourceBundle(project, 2000, ['wall.tsx'], 'wall');
    const same = await sourceBundle(project, 2000, ['wall.tsx'], 'wall');
    assert.equal(hasNewSourceEvidence(first, same, ['wall.tsx'], 'wall.tsx:1800-1850'), false);
    assert.equal(retainsSourceSupport(first, {...same, included: []}, 'wall.tsx'), false);
    assert.equal(retainsSourceSupport(first, {...same, included: same.included.map(entry => ({...entry, sha256: 'changed'}))}, 'wall.tsx'), true);
    const more = await sourceBundle(project, 5000, ['wall.tsx'], 'wall.tsx:1800-1850', {followUp: true});
    assert.equal(hasNewSourceEvidence(first, more, ['wall.tsx'], 'wall.tsx:1800-1850'), true);
    assert.match((await sourceBundle(project, 2000, ['wall.tsx'], 'wall.tsx:1-2200', {followUp:true})).text, /Requested source not supplied/);
  } finally {await rm(root, {recursive:true, force:true});}
});

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 60, allowance_usd: 5, minimum_call_usd: .25}});
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .01, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01});

test('the Builder and reviews get the planned and changed sections; the contract and clarifications get everything', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-context-')));
  const project = join(root, 'project'); const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = join(root, 'records');
  try {
    await mkdir(project);
    await writeFile(join(project, 'value.py'), 'value = 1\n');
    await writeFile(join(project, 'theme.py'), 'theme = "dark"  # value colours\n');
    await writeFile(join(project, 'unrelated.py'), '# change log\nUNRELATED_MARKER = True\n');
    const contract = {
      overview: {title: 'Value', summary: 'Change the value.', stack: ['Python'], reuses_existing_assets: true, assets_note: 'Keep the code'},
      criteria: [{id: 'AC-01', description: 'The value becomes two', scope: 'change', verification: 'source'}], assumptions: [],
      change_plan: {summary: 'Update value.py', steps: ['Update value.py'], changes: [{module: 'App', paths: ['value.py'], action: 'modify', description: 'Update the value'}], preserved: ['Other files'], validation: ['Review the source'], risks: []},
    };
    const prompts: Record<string, string> = {}; let builderCalls = 0;
    const agent: AgentFn = async request => {
      if (request.role === 'builder') {
        if (++builderCalls === 1) {prompts.builder = request.prompt; return ok({status: 'question', summary: '', changed_files: [], commands: [], outcomes: [], gaps: [], question: 'Keep the theme?', reason: ''});}
        await writeFile(join(project, 'value.py'), 'value = 2\n'); await writeFile(join(project, 'theme.py'), 'theme = "light"\n');
        return ok({status: 'ready_for_review', summary: 'Done', changed_files: ['value.py', 'theme.py'], commands: [], outcomes: [], gaps: [], question: '', reason: ''});
      }
      if (request.prompt.includes('value = 2')) {prompts.review = request.prompt; return ok({status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'value.py sets two'}], issues: []});}
      if (request.prompt.includes('Keep the theme?')) {prompts.clarification = request.prompt; return ok({status: 'answered', answer: 'Yes', criteria: ['AC-01'], reason: ''});}
      prompts.contract = request.prompt; return ok(contract);
    };
    const report = await createApp('Change the value to two', settings, new AbortController().signal, () => {}, {externalProject: project, agent, confirm: async () => true});
    assert.equal(report.status, 'agent_reviewed', report.reason);
    const full = await readFile(join(report.runDirectory, 'base-context.txt'), 'utf8');
    assert.match(full, /----- value\.py \(/);
    for (const name of ['contract', 'clarification']) assert.ok(prompts[name].includes(full), `${name} keeps the full context`);
    assert.match(prompts.builder, /Initial context for the planned files \(pre-edit\); read other files from the workspace:\nThis is an improvement to an existing app\.[^\n]*\n\nExisting app source:\nFile inventory \(3 files\)/);
    assert.match(prompts.builder, /----- value\.py \(10 chars, complete file\) -----\nvalue = 1/);
    assert.doesNotMatch(prompts.builder, /----- (theme|unrelated)\.py \(/);
    assert.match(prompts.builder, /  unrelated\.py/); // still listed in the inventory
    const preEdit = prompts.review.slice(prompts.review.indexOf('Pre-edit context for the files under review:'));
    assert.match(preEdit, /----- value\.py \(10 chars, complete file\) -----\nvalue = 1/);
    assert.match(preEdit, /----- theme\.py \([^)]*\) -----\ntheme = "dark"/);
    assert.doesNotMatch(preEdit.slice(0, preEdit.indexOf('Factory-observed browser evidence')), /----- unrelated\.py \(/);
  } finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(root, {recursive: true, force: true});
  }
});

test('focused browser context keeps imported configuration without filling spare space with unrelated source', async()=>{
  const root=await mkdtemp(join(tmpdir(),'machina-planning-context-'));
  try{
    await writeFile(join(root,'view.tsx'),'import {ink} from "./ink"; export const view = ink;');
    await writeFile(join(root,'ink.ts'),'export const ink = "RELEVANT_COLOR";');
    await writeFile(join(root,'unrelated.ts'),'UNRELATED_ARCHIVE '.repeat(2000));
    const bundle=await sourceBundle(root,100_000,['view.tsx'],'Change the ink',{followUp:true,related:true});
    assert.match(bundle.text,/RELEVANT_COLOR/);assert.doesNotMatch(bundle.text,/UNRELATED_ARCHIVE/);
    assert.ok(bundle.used<5000);
  }finally{await rm(root,{recursive:true,force:true});}
});
