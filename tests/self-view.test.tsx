import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {render} from 'ink';
import type {OperatorSession} from '../src/cli/ui/app.js';
import {MachinaView, type SelfServices} from '../src/cli/ui/self.js';
import {costFirst, introspectionOutcome, limitRows, pagesOf, resultSections, scopeRows} from '../src/cli/ui/self-text.js';
import type {SelfSession} from '../src/factory/self.js';
import {SelfLimits, Settings} from '../src/factory/settings.js';
import {demoIntrospection} from '../src/demo/introspection.js';

const limits = SelfLimits.parse({});
const finding = (over = {}) => ({title: 'Source is fetched twice', basis: 'hypothesis' as const, evidence: [{id: 'E1', start: 3, end: 9}], current_cause: 'unknown' as const, confidence: 'medium' as const, alternatives: ['The budget is too small'], disproved_by: 'A run with one fetch',
  recommendation: {action: 'collect_evidence' as const, description: 'Record the second request.'}, experiment: {change: 'Merge them', expected_benefit: 'Fewer calls', quality_constraints: 'Same verdicts', cheapest_proof: 'A replay', comparison: 'Two runs', accept: 'One call', reject: 'Two calls'}, ...over});
const session = (over: object = {}) => ({status: 'completed', created: '2026-12-19T02:00:00.000Z', cutoff: '2026-12-19T02:00:00.000Z', runtime: 'claude', assessment: null, limits, allowanceUsd: .5, knownCostUsd: .12, unknownCostCalls: 0, elapsedSeconds: 72,
  gaps: ['Recent window only.'], error: null, sourceFresh: true, selection: [{id: 'run-one', reason: 'Recent saved failure'}], rejected: [], calls: [{status: 'ok', costUsd: .12, seconds: 60, model: 'm', tokens: null}],
  budgets: {reads: 4, historyBytes: 11247, retrievalMs: 1, sourceReads: 4, sourceBytes: 102449, sourceMs: 1, promptCharacters: 9000, historyCharacters: 5000, calls: 1}, ...over}) as unknown as SelfSession;
const assessment = (outcome: string, findings: object[] = [], open_questions: string[] = []) => ({outcome, message: 'The short answer.', points: [] as object[], findings, open_questions});
const text = (sections: Parameters<typeof pagesOf>[0], columns = 80, height = 20) => pagesOf(sections, columns, height).map(page => page.lines.map(line => `${line.label} ${line.text}`.trim()).join('\n'));

test('every way an introspection can end has its own words, and an opinion is never called proof', () => {
  const ended = (over: object) => introspectionOutcome(session(over)); const titles = new Set<string>();
  for (const status of ['interrupted', 'limit_reached', 'stale', 'invalid', 'error', 'gathering']) titles.add(ended({status}).title);
  for (const outcome of ['no_change', 'more_evidence', 'findings']) {const found = ended({assessment: assessment(outcome, [finding()])}); titles.add(found.title); assert.match(found.note!, /opinion, not proven$/);}
  assert.equal(titles.size, 9); assert.equal(ended({assessment: assessment('findings', [finding()])}).title, '1 finding');
  assert.match(text(resultSections(session({status: 'partial', assessment: assessment('no_change')}), [])[0].sections)[0], /Some evidence was missing\. Evidence says what/);
  assert.equal(ended({status: 'limit_reached', error: 'prompts/builder.md uses unknown input {{model_limit}}. Available: request'}).title, 'Stopped by an error'); // saved with the wrong status
});

test('a result leads with the answer, gives each finding a page, and keeps details out of it', () => {
  const [main, evidence, cost] = resultSections(session({assessment: assessment('findings', [finding(), finding({title: 'Second', confidence: 'high', basis: 'observed', alternatives: [], experiment: null})], ['How often?'])}), [{name: 'Excerpt E1', rows: [{text: 'const  kept', raw: true}]}]);
  const pages = text(main.sections); assert.equal(main.name, 'Result'); assert.equal(pages.length, 5);
  assert.match(pages[0], /^The short answer\.\n\nDo next Collect more evidence first\.[\s\S]*Findings 1 {1,2}Source/); assert.match(pages[1], /^1\/2 {1,2}Source is fetched twice[\s\S]*Certainty Medium confidence · a hypothesis · cause not confirmed[\s\S]*Suggested Collect more evidence first\. Record[\s\S]*Wrong if A run/); assert.doesNotMatch(pages[1], /experiment|budget is too small/);
  assert.match(pages[2], /Or else The budget is too small[\s\S]*Draft experiment, not run[\s\S]*Reject if Two calls/); assert.match(pages[3], /^2\/2 {1,2}Second/); assert.match(pages[4], /^Still unclear\n\n1 How often\?/);
  assert.match(text(evidence.sections).join('\n'), /Runs run-one[\s\S]*Cited E1, lines 3-9[\s\S]*Not covered Recent window only[\s\S]*const {2}kept/); assert.match(text(cost.sections).join('\n'), /Cost \$0\.12 · limit \$0\.50[\s\S]*tokens not reported[\s\S]*Code read 100 KB/);
});

test('the answer reads as one sentence and labelled points; a long one is shortened, and never lost', () => {
  const of = (over: object, height = 20) => text(resultSections(session({assessment: {...assessment('more_evidence'), ...over}}), [])[0].sections, 80, height);
  const points = [{about: 'unknown', text: 'Whether it holds.'}, {about: 'seen', text: 'It came back.'}, {about: 'next', text: 'Wait for a run.'}];
  const [short, ...others] = of({points}); assert.equal(short, 'The short answer.\n\nDo next Wait for a run.\n\nSeen It came back.\n\nNot known Whether it holds.'); assert.deepEqual(others, []);
  assert.equal(of({points}, 5)[0], 'The short answer.\n\nDo next Wait for a run.\nSeen It came back.\nNot known Whether it holds.'); // spacing goes before a page is added
  const long = 'The main signal is a repair that did not hold. ' + 'The reported cost was $5.44 in total. '.repeat(12) + '\n\nA last paragraph closes it.';
  const pages = of({message: long, findings: [finding()]}, 12); assert.ok(pages[0].length < 420); assert.match(pages[0], /^The main signal is a repair that did not hold\.[\s\S]*Do next Collect more evidence first\.[\s\S]*Finding Source is fetched twice/);
  const full = pages.slice(pages.findIndex(page => page.startsWith('Full explanation'))).join('\n'); assert.equal(full.match(/\$5\.44/g)!.length, 12); assert.match(full, /· A last paragraph closes it\./);
  const wordy = resultSections(session({assessment: assessment('findings', [finding({recommendation: {action: 'collect_evidence', description: 'Compare both. ' + 'Then look at every other range. '.repeat(10)}})])}), [])[0].sections;
  assert.match(text(wordy)[1], /Compare both\.[\s\S]* …\n/); assert.match(text(wordy)[2], /^Source is fetched twice\n\nSuggested\n· Compare both\./); assert.equal(text(wordy)[2].match(/Then look at every other range/g)!.length, 10);
});

test('the demo previews every ending from sample runs, without paying or touching saved data', async () => {
  const api = demoIntrospection(Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 30, run_seconds: 60, check_seconds: 30, allowance_usd: 5, minimum_call_usd: .25}}), 0); const store = api.store!;
  const state = await store.read(); assert.deepEqual(state.suggestions.map(item => [item.rule, item.count]), [['recurring_failure', 3]]);
  const saved = await api.list!(store); const endings = saved.map(item => introspectionOutcome(item).title);
  assert.deepEqual(endings, ['2 findings', 'More evidence needed', 'More evidence needed', 'Stopped by an error', 'The reply could not be used', 'You stopped it', 'No change recommended']);
  assert.ok(store.directory.includes('machina-demo-self-')); const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 30, run_seconds: 60, check_seconds: 30, allowance_usd: 5, minimum_call_usd: .25}});
  for (const title of ['More evidence needed', '2 findings', 'No change recommended']) {const made = await api.run!(settings, new AbortController().signal, {store}); assert.equal(introspectionOutcome(made).title, title, made.error ?? made.rejected.join()); assert.ok(made.assessment!.points.length); for (const item of made.assessment!.findings) assert.ok(item.evidence.length);}
  assert.match(text([{rows: scopeRows({runs: 6, limits, runtime: 'claude', allowance: .5, demo: true})}])[0], /scripted replies[\s\S]*nothing here/);
});

test('an item is not split between pages when it can stay whole', () => {
  const rows = ['one', 'two', 'three'].map((word, index) => ({label: `${index + 1}`, text: `${word} `.repeat(30).trim()})); const pages = pagesOf([{rows}], 60, 5);
  assert.ok(pages.length > 1); for (const page of pages) assert.ok(!page.lines[0].continues);
});

test('a finding says when its failure is already repaired, or names no run to repair', () => {
  const heal = finding({recommendation: {action: 'self_heal', description: 'Repair it.'}}); const page = (cited?: Parameters<typeof resultSections>[2]) => text(resultSections(session({assessment: assessment('findings', [heal])}), [], cited)[0].sections)[1];
  assert.match(page([{run: 'run-one', repaired: {t: '2026-12-19T02:21:35.878Z', test: 'x'}}]), /Already fixed A repair of this failure was recorded on Dec 1\d, 2026/);
  assert.match(page([undefined]), /cites no failed run/); for (const quiet of [page(), page([{run: 'run-one'}])]) assert.doesNotMatch(quiet, /Already fixed|cites no failed run/);
});

test('a suggestion about a repaired failure is not raised, and the repair link opens the cited run', async () => {
  const run = (id: string, failure: string) => ({id, time: '2026-12-18T10:00:00.000Z', failure}); const summaries = [run('first-read', 'aaa'), run('cited', 'bbb')];
  const suggested = (issue: string, id: string) => ({key: issue, rule: 'recurring_failure', issue, count: 3, runs: [id], code: 'c', disposition: 'pending', references: []});
  const saved = session({id: 's', assessment: assessment('findings', [finding({recommendation: {action: 'self_heal', description: 'Repair it.'}, evidence: [{id: 'E2', start: null, end: null}]})]), selection: summaries.map(({id}) => ({id, reason: 'Recent saved failure'}))});
  const input = Object.assign(new PassThrough(), {isTTY: true, setRawMode() {return this;}, ref() {return this;}, unref() {return this;}}); const output = Object.assign(new PassThrough(), {isTTY: true, columns: 100, rows: 40});
  let shown = ''; output.on('data', data => {shown += data;}); const opened: string[] = []; const fixes = new Map([['aaa', [{t: '2026-12-18T12:00:00.000Z', test: 'x'}]]]);
  const api = {store: {read: async () => ({summaries, suggestions: [suggested('aaa', 'first-read'), suggested('bbb', 'cited')], coverageComplete: true})}, list: async () => [saved], load: async () => saved, index: async () => ({fixes}),
    packet: async () => summaries.map(({id}, index) => ({id: `E${index + 1}`, kind: 'summary', run: id, path: 'recent.json', text: '{}', truncated: false}))} as unknown as SelfServices;
  const app = render(<MachinaView session={{} as OperatorSession} onBack={() => {}} onRepair={id => opened.push(id)} noColor api={api}/>, {stdin: input as never, stdout: output as never, exitOnCtrlC: false, patchConsole: false});
  const until = async (match: RegExp) => {const end = Date.now() + 5000; while (!match.test(shown)) {assert.ok(Date.now() < end, `${match} in ${shown.slice(-600)}`); await new Promise(done => setTimeout(done, 20));} await new Promise(done => setTimeout(done, 60));};
  const press = async (key: string, match: RegExp) => {shown = ''; input.write(key); await until(match);};
  try {
    await until(/Suggestions · 1 waiting/); await press('\x1b[B', /❯ New introspection/); await press('\x1b[B', /❯ Past introspections/); await press('\r', /❯ ✔ 1 finding/);
    await press('\r', /❯ Machina repair options +for the failed run it cites/); input.write('\r'); await new Promise(done => setTimeout(done, 100)); assert.deepEqual(opened, ['cited']);
  } finally {app.unmount();}
});

test('a stopped introspection says why and whether anything was paid', () => {
  const why = (over: object) => text(resultSections(session({status: 'error', error: 'It broke', ...over}), [])[0].sections).join('\n'); const none = {...session().budgets, calls: 0};
  assert.match(why({budgets: none, knownCostUsd: 0}), /Why It broke\nCost nothing; no model call was made/); assert.match(why({unknownCostCalls: 1, knownCostUsd: 0}), /Cost 1 call with no reported cost/); assert.match(why({error: null, rejected: ['E9 does not exist']}), /The reply broke the rules: E9/);
});

test('the paid question shows only what bears on it', () => {
  const ask = (over: object) => text([{rows: scopeRows({runs: 12, limits, runtime: 'claude', allowance: .5, ...over})}])[0];
  const plain = ask({}); assert.match(plain, /Reads 12 recent runs[\s\S]*it changes nothing[\s\S]*Claude · up to 3 minutes, 2 calls[\s\S]*up to \$0\.50, apart from your runs/); assert.doesNotMatch(plain, /!/);
  assert.match(ask({runtime: 'codex'}), /Codex · up to 3 minutes, 1 call$/m); assert.match(ask({runtime: 'codex'}), /! Codex doesn't report cost, so the \$0\.50 limit can't stop it/); assert.match(ask({runs: 1}), /Reads 1 recent run and[\s\S]*! Only 1 run recorded/); assert.match(ask({runs: undefined}), /counting recent runs…$/m); assert.doesNotMatch(ask({runs: undefined}), /recorded/);
  assert.match(ask({about: 'The same failure keeps coming back'}), /look into this: The same failure/); assert.equal(limitRows(limits).length, Object.keys(limits).length);
});

test('pages fit the window at any width, and labels move above their text when it is narrow', () => {
  const sections = resultSections(session({assessment: assessment('findings', [finding({disproved_by: 'word '.repeat(200)})])}), [])[0].sections;
  for (const columns of [20, 40, 80, 200]) for (const page of pagesOf(sections, columns, 7)) {
    assert.ok(page.lines.length <= 7); assert.ok(page.lines[0].text || page.lines[0].label); assert.ok(!page.lines.at(-1)!.heads); for (const line of page.lines) assert.ok(line.labelWidth + line.text.length <= Math.max(12, Math.min(columns - 4, 100)), `${columns}: ${line.text}`);
  }
  const [asked] = pagesOf([{rows: costFirst(scopeRows({runs: 2, limits, runtime: 'codex', allowance: .5}))}], 44, 6); assert.match(asked.lines.map(line => line.text).join(' '), /Codex doesn't report cost/); // seen before paying, even here
  assert.ok(pagesOf(sections, 30, 50).every(page => page.lines.every(line => !line.labelWidth))); assert.deepEqual(pagesOf([], 80, 5), []);
});
