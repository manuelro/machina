import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp, type FactoryEvent, type RunReport, type AgentFn, type CheckFn, type ContractPreview} from '../src/factory/controller.js';
import {loadSavedRun} from '../src/factory/saved-run.js';
import {Settings} from '../src/factory/settings.js';
import type {RuntimeResult, AgentRequest} from '../src/runtime/bridge.js';

const base = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 600, run_seconds: 2700, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25}});
const limits = (over: Partial<typeof base.limits>, runtime: 'claude' | 'codex' = 'claude') => Settings.parse({runtime, limits: {...base.limits, ...over}});

function ok(reply: unknown, cost: number | null = 0.01): RuntimeResult {
  return {version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: cost, usage: {}, reason: null, artifacts: '', elapsed_seconds: 0.1};
}
const spec = ok({overview: {summary: 'A static client-side habit tracker.', stack: ['TypeScript', 'Vite'], reuses_existing_assets: false, assets_note: 'greenfield build'}, criteria: [{id: 'AC-01', description: 'adds habits'}, {id: 'AC-02', description: 'rejects empty names'}], assumptions: ['today is local date']});
const improvementPlan = {summary: 'Update the page title and retain branding.', steps: ['Update the existing title', 'Build and check branding'],
  changes: [{title: 'Updates the page title', module: 'Page', paths: ['index.html'], action: 'modify' as const, description: 'Update the page title'},
    {title: '', module: 'Branding', paths: ['public/brand.svg'], action: 'reuse' as const, description: 'Retain the current brand asset'}],
  preserved: ['Keep branding and existing page behavior'], validation: ['Run npm run build', 'Check the emitted title and branding asset'], risks: []};
const builderReady = (summary = 'implemented') => ok({status: 'ready_for_review', summary, changed_files: ['index.html'], commands: ['npm run build'], outcomes: ['built'], gaps: [], question: '', reason: ''});
const builderQuestion = (q: string) => ok({status: 'question', summary: '', changed_files: [], commands: [], outcomes: [], gaps: [], question: q, reason: ''});
const builderBlocked = (reason: string) => ok({status: 'blocked', summary: '', changed_files: [], commands: [], outcomes: [], gaps: [], question: '', reason});
const clarifyAnswered = ok({status: 'answered', answer: 'use ISO dates', criteria: ['AC-01'], reason: ''});
const clarifyBlocked = ok({status: 'blocked', answer: '', criteria: [], reason: 'that needs a new feature'});
const reviewAccepted = ok({status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', evidence: 'add present'}, {id: 'AC-02', verdict: 'met', evidence: 'validation present'}], issues: []});
const reviewRevise = ok({status: 'revise', criteria: [{id: 'AC-01', verdict: 'met', evidence: 'ok'}, {id: 'AC-02', verdict: 'unmet', evidence: 'no validation'}], issues: ['AC-02: reject empty names']});

type Canned = RuntimeResult | ((req: AgentRequest) => Promise<RuntimeResult> | RuntimeResult);
function scripted(items: Canned[]) {
  let i = 0; const seen: {role: string; prompt: string; workspace: string}[] = [];
  const fn: AgentFn = async req => {
    seen.push({role: req.role, prompt: req.prompt, workspace: req.workspace});
    const item = items[i++]; if (item === undefined) throw new Error(`no scripted reply for call ${i} (role ${req.role})`);
    return typeof item === 'function' ? item(req) : item;
  };
  return Object.assign(fn, {seen});
}
function makeCheck(passed: boolean): CheckFn {
  return (async (_workspace: string, run: string, _seconds: number, _signal: AbortSignal, cycle = 1) => {
    const snapshot = join(run, `source-${cycle}`); await mkdir(snapshot, {recursive: true});
    await writeFile(join(snapshot, 'package.json'), JSON.stringify({name: 'app', scripts: {build: 'vite build'}}));
    await writeFile(join(snapshot, 'index.html'), '<html><body>habit</body></html>');
    return {passed, reason: passed ? 'Factory-observed install and build passed' : 'App install/build command failed',
      snapshot, directory: join(run, `check-${cycle}`), dist: passed ? join(run, `check-${cycle}`, 'dist') : null,
      commands: [{command: ['npm', 'ci'], exit_code: passed ? 0 : 1, timed_out: false, log: join(run, 'x.log')}]};
  }) as unknown as CheckFn;
}

let runs: string;
test.before(async () => {runs = await mkdtemp(join(tmpdir(), 'machina-ctrl-')); process.env.FACTORY_RUNS_DIR = runs;});
test.after(async () => {await rm(runs, {recursive: true, force: true}); delete process.env.FACTORY_RUNS_DIR;});

async function drive(settings: typeof base, items: Canned[], check: CheckFn = makeCheck(true), signal = new AbortController().signal,
    confirm?: (preview: ContractPreview) => Promise<boolean>) {
  const events: string[] = [];
  const agent = scripted(items);
  const report = await createApp('Build a habit tracker', settings, signal, e => events.push(e.message), {agent, check, confirm});
  return {report, events, agent};
}

test('accepted review with all criteria met yields agent_reviewed (both runtime formats)', async () => {
  for (const runtime of ['claude', 'codex'] as const) {
    const {report, agent} = await drive(limits({}, runtime), [spec, builderReady(), reviewAccepted]);
    assert.equal(report.status, 'agent_reviewed');
    assert.equal(report.cycles_used, 1);
    assert.equal(report.questions_used, 0);
    assert.equal(report.buildPassed, true);
    assert.ok(report.build && report.reviewedSource);
    assert.equal(report.review?.status, 'accepted');
    assert.deepEqual(agent.seen.map(s => s.role), ['specifier', 'builder', 'specifier']);
    assert.equal(report.cost_usd, 0.03); // three known-cost calls at 0.01
  }
});

test('builder question routes to specifier, appends an addendum and continues a fresh builder', async () => {
  const {report, events, agent} = await drive(base, [spec, builderQuestion('Which date format for AC-01?'), clarifyAnswered, builderReady('revised after answer'), reviewAccepted]);
  assert.equal(report.status, 'agent_reviewed');
  assert.equal(report.questions_used, 1);
  assert.deepEqual(agent.seen.map(s => s.role), ['specifier', 'builder', 'specifier', 'builder', 'specifier']);
  // The continuation builder call must carry the append-only clarification addendum.
  const continuation = agent.seen[3].prompt;
  assert.match(continuation, /Clarification addendum/);
  assert.match(continuation, /use ISO dates/);
  const addendum = await readFile(join(report.runDirectory, 'addendum.md'), 'utf8');
  assert.match(addendum, /Clarification 1/);
  assert.ok(events.some(m => /clarification answered/i.test(m)));
});

test('scope-changing clarification blocks without operator mediation', async () => {
  const {report} = await drive(base, [spec, builderQuestion('Can we add reminders?'), clarifyBlocked]);
  assert.equal(report.status, 'blocked');
  assert.match(report.reason, /scope-changing/i);
});

test('revise then fix then accept consumes two cycles and carries diagnostics', async () => {
  const {report, agent} = await drive(base, [spec, builderReady('v1'), reviewRevise, builderReady('v2'), reviewAccepted]);
  assert.equal(report.status, 'agent_reviewed');
  assert.equal(report.cycles_used, 2);
  // The revision builder call must include the prior review issues and verdicts.
  const revision = agent.seen[3].prompt;
  assert.match(revision, /Prior review/);
  assert.match(revision, /AC-02: reject empty names/);
  assert.match(revision, /AC-02: unmet/);
});

test('builder blocked stops as blocked', async () => {
  const {report} = await drive(base, [spec, builderBlocked('cannot resolve without a backend')]);
  assert.equal(report.status, 'blocked');
  assert.match(report.reason, /cannot resolve without a backend/);
});

test('cycle limit is reached when revisions never get accepted', async () => {
  const {report} = await drive(limits({cycles: 2}), [spec, builderReady(), reviewRevise, builderReady(), reviewRevise]);
  assert.equal(report.status, 'limit_reached');
  assert.equal(report.cycles_used, 2);
  assert.match(report.reason, /Cycle limit of 2/);
});

test('clarification limit is reached without inventing an answer', async () => {
  const {report} = await drive(limits({questions: 1}), [spec, builderQuestion('q1'), clarifyAnswered, builderQuestion('q2')]);
  assert.equal(report.status, 'limit_reached');
  assert.equal(report.questions_used, 1);
  assert.match(report.reason, /Clarification limit of 1/);
});

test('known reported-cost allowance is enforced before the next call', async () => {
  // allowance 0.5 − first reply 0.3 leaves 0.2 < 0.25 minimum, so the builder call never starts.
  const expensiveSpec = ok(spec.reply, 0.3);
  const {report, agent} = await drive(limits({allowance_usd: 0.5}), [expensiveSpec, builderReady(), reviewAccepted]);
  assert.equal(report.status, 'limit_reached');
  assert.match(report.reason, /allowance is exhausted/);
  assert.deepEqual(agent.seen.map(s => s.role), ['specifier']); // builder never called
});

test('unknown subscription cost does not block the bounded run', async () => {
  const unknownSpec = ok(spec.reply, null);
  const {report, events} = await drive(base, [unknownSpec, builderReady(), reviewAccepted]);
  assert.equal(report.status, 'agent_reviewed');
  assert.equal(report.cost_usd, null);
  assert.ok(report.unknown_cost_calls >= 1);
  assert.ok(events.some(m => /Accounting: /.test(m)));
});

test('a per-call timeout reply ends the bounded run as limit_reached', async () => {
  const timedOut: RuntimeResult = {...ok(null), status: 'timeout', reply: null, success_terminator: null, reason: 'Runtime call timed out'};
  const {report} = await drive(base, [spec, timedOut]);
  assert.equal(report.status, 'limit_reached');
  assert.match(report.reason, /timed out/);
});

test('overall run-time exhaustion stops before the next call', async () => {
  const slowSpec: Canned = async () => {await new Promise(r => setTimeout(r, 60)); return spec;};
  const {report, agent} = await drive(limits({run_seconds: 0.05}), [slowSpec, builderReady(), reviewAccepted]);
  assert.equal(report.status, 'limit_reached');
  assert.match(report.reason, /time or known reported-cost allowance is exhausted/);
  assert.deepEqual(agent.seen.map(s => s.role), ['specifier']); // builder never starts
});

test('malformed builder output stops as error without acceptance', async () => {
  const {report} = await drive(base, [spec, ok({status: 'ready_for_review'})]); // missing required fields
  assert.equal(report.status, 'error');
  assert.notEqual(report.status, 'agent_reviewed');
});

test('malformed review output stops as error', async () => {
  const {report} = await drive(base, [spec, builderReady(), ok({status: 'accepted'})]);
  assert.equal(report.status, 'error');
});

test('a runtime-reported interrupted reply ends the run as interrupted', async () => {
  const interrupted: RuntimeResult = {...ok(null), status: 'interrupted', reply: null, success_terminator: null, reason: 'Runtime call cancelled'};
  const {report} = await drive(base, [spec, interrupted]);
  assert.equal(report.status, 'interrupted');
});

test('operator cancellation during a call ends as interrupted', async () => {
  const ac = new AbortController();
  const items: Canned[] = [spec, () => {ac.abort(); throw new DOMException('aborted', 'AbortError');}];
  const {report} = await drive(base, items, makeCheck(true), ac.signal);
  assert.equal(report.status, 'interrupted');
});

test('a failing build stops before agent_reviewed and reports it honestly', async () => {
  // Build fails: the controller still reviews, but acceptance requires a passing build.
  const {report} = await drive(limits({cycles: 1}), [spec, builderReady(), reviewAccepted], makeCheck(false));
  assert.equal(report.buildPassed, false);
  assert.notEqual(report.status, 'agent_reviewed');
  assert.equal(report.status, 'limit_reached');
});

test('a mutation of protected artifacts during a call is detected as an error', async () => {
  const tamper: Canned = async (req: AgentRequest) => {
    await writeFile(join(dirname(req.artifacts), 'request.yml'), 'tampered');
    return builderReady();
  };
  const {report} = await drive(base, [spec, tamper]);
  assert.equal(report.status, 'error');
  assert.match(report.reason, /Protected contract\/prompt artifacts changed/);
});

test('the confirm gate cancels after the contract, recording interrupted with only the contract call', async () => {
  let preview: ContractPreview | undefined;
  const {report, agent} = await drive(base, [spec, builderReady(), reviewAccepted], makeCheck(true), undefined,
    async p => {preview = p; return false;});
  assert.equal(report.status, 'interrupted');
  assert.match(report.reason, /cancelled before building/);
  assert.equal(report.agent_calls, 1); // only the paid contract call ran
  assert.deepEqual(agent.seen.map(s => s.role), ['specifier']);
  assert.deepEqual(preview?.criteria.map(c => c.id), ['AC-01', 'AC-02']); // the gate sees the real contract scope
  assert.match(preview!.overview.summary, /habit tracker/); // and the anticipated overview
});

test('the confirm gate proceeding runs the full conversation to agent_reviewed', async () => {
  const {report} = await drive(base, [spec, builderReady(), reviewAccepted], makeCheck(true), undefined, async () => true);
  assert.equal(report.status, 'agent_reviewed');
  assert.equal(report.cycles_used, 1);
});

test('delivered prompts and context are saved and match the handoffs', async () => {
  const {report} = await drive(base, [spec, builderReady(), reviewAccepted]);
  const lines = (await readFile(join(report.runDirectory, 'messages.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const outgoing = lines.filter(m => m.sender === 'controller');
  assert.deepEqual(outgoing.map(m => m.purpose), ['contract', 'implementation', 'review']);
  for (const message of outgoing) {
    const saved = await readFile(message.prompt, 'utf8');
    assert.ok(saved.length > 0);
    // Every listed context artifact exists on disk (delivered inputs, not placeholders).
    for (const ctx of message.context) assert.ok((await readFile(ctx.artifact, 'utf8')).length >= 0);
  }
  // The builder prompt actually carried the contract criteria.
  const builderPrompt = await readFile(outgoing[1].prompt, 'utf8');
  assert.match(builderPrompt, /AC-01/);
  assert.match(builderPrompt, /AC-02/);
  const transcript = await readFile(report.transcript, 'utf8');
  assert.match(transcript, /\[Exact prompt\]\(message-1-prompt\.txt\)/);
  assert.ok(!transcript.includes(builderPrompt), 'the transcript links to prompts instead of repeating them');
  const reloaded = await loadSavedRun(report.report);
  assert.deepEqual(Object.keys(reloaded.prompts ?? {}).sort(), ['builder', 'execution-contract', 'policy', 'specifier-contract', 'specifier-review']);
  assert.match(transcript, /Controller → specifier \(review\)/);
  const files = await readdir(report.runDirectory);
  assert.ok(files.includes('spec.yml') && files.includes('review-1.yml') && files.includes('bundle-1.yml'));
});

test('improvements reuse existing source and assets through the same contract/build/review pipeline', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'machina-existing-'));
  try {
    await mkdir(join(parent, 'public'));
    await mkdir(join(parent, 'node_modules'));
    await writeFile(join(parent, 'node_modules', 'discard'), 'dependency');
    await writeFile(join(parent, '.env'), 'omitted fixture');
    await writeFile(join(parent, 'public', 'brand.svg'), '<svg>existing brand</svg>');
    await writeFile(join(parent, 'index.html'), '<title>Existing app</title>');
    await writeFile(join(parent, 'package.json'), JSON.stringify({name: 'existing', version: '1.0.0', scripts: {build: 'node build.cjs'}}));
    await writeFile(join(parent, 'package-lock.json'), JSON.stringify({name: 'existing', version: '1.0.0', lockfileVersion: 3, packages: {'': {name: 'existing', version: '1.0.0'}}}));
    await writeFile(join(parent, 'build.cjs'), "const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.copyFileSync('index.html','dist/index.html');fs.cpSync('public','dist/public',{recursive:true});");
    const inherited = {runDirectory: dirname(parent), source: parent};
    const agent = scripted([
      req => {assert.match(req.prompt, /Existing app/); assert.match(req.prompt, /public\/brand.svg/); assert.doesNotMatch(req.prompt, /workspace starts empty/);
        return ok({...spec.reply as object, change_plan: improvementPlan, overview: {summary: 'Improve the existing app.', stack: ['HTML'], reuses_existing_assets: true, assets_note: 'Reuse brand.svg'}});},
      async req => {
        assert.equal(await readFile(join(req.workspace, 'index.html'), 'utf8'), '<title>Existing app</title>');
        assert.match(await readFile(join(req.workspace, 'public', 'brand.svg'), 'utf8'), /existing brand/);
        assert.equal((await readdir(req.workspace)).includes('node_modules'), false);
        assert.equal((await readdir(req.workspace)).includes('.env'), false);
        await writeFile(join(req.workspace, 'index.html'), '<title>Improved existing app</title>');
        return builderReady('Improved existing app, reused brand');
      },
      req => {assert.match(req.prompt, /Improved existing app/); assert.match(req.prompt, /Existing app source/); return reviewAccepted;},
    ]);
    let confirmations = 0;
    const result = await createApp('Improve the title and retain branding', base, new AbortController().signal, () => {}, {
      baseApp: inherited, agent, confirm: async preview => {confirmations++; assert.equal(preview.overview.reuses_existing_assets, true); assert.deepEqual(preview.changePlan, improvementPlan);
        assert.equal(await readFile(join(parent, 'index.html'), 'utf8'), '<title>Existing app</title>'); return true;},
    });
    assert.equal(result.status, 'agent_reviewed'); assert.equal(result.buildPassed, true);
    assert.equal(confirmations, 1); assert.deepEqual(result.baseApp, inherited);
    assert.deepEqual(result.changePlan, improvementPlan);
    assert.deepEqual((await loadSavedRun(result.runDirectory)).changePlan, improvementPlan);
    assert.match(await readFile(join(result.runDirectory, 'change-plan.yml'), 'utf8'), /Update the page title/);
    assert.equal(await readFile(join(result.build!, 'index.html'), 'utf8'), '<title>Improved existing app</title>');
    assert.match(await readFile(join(result.build!, 'public', 'brand.svg'), 'utf8'), /existing brand/);
    assert.equal(await readFile(join(parent, 'index.html'), 'utf8'), '<title>Existing app</title>');
    assert.match(await readFile(join(result.runDirectory, 'base-context.txt'), 'utf8'), /existing brand/);
    assert.match(await readFile(join(result.runDirectory, 'base-app.yml'), 'utf8'), /snapshot:/);
  } finally {await rm(parent, {recursive: true, force: true});}
});

test('a missing existing source produces a saved error before any agent call', async () => {
  let calls = 0;
  const result = await createApp('Improve existing app', base, new AbortController().signal, () => {}, {
    baseApp: {runDirectory: '/missing', source: join(runs, 'missing-source')},
    agent: async () => {calls++; return spec;},
  });
  assert.equal(calls, 0); assert.equal(result.status, 'error');
  assert.match(await readFile(result.report, 'utf8'), /status: error/);
});


test('existing app plans must identify real source paths before the implementation gate', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'machina-plan-'));
  try {
    await writeFile(join(parent, 'index.html'), '<title>Existing</title>');
    for (const changePlan of [undefined, {...improvementPlan, changes: [{module: 'Invented module', paths: ['src/missing.tsx'], action: 'modify', description: 'Modify a nonexistent file'}]}]) {
      let calls = 0; let gates = 0;
      const result = await createApp('Improve existing app', base, new AbortController().signal, () => {}, {
        baseApp: {runDirectory: parent, source: parent},
        agent: async () => {calls++; return ok({...spec.reply as object, ...(changePlan ? {change_plan: changePlan} : {})});},
        confirm: async () => {gates++; return true;},
      });
      assert.equal(result.status, 'error'); assert.equal(calls, 1); assert.equal(gates, 0);
      assert.match(result.reason, /change plan|unknown existing path/i);
    }
  } finally {await rm(parent, {recursive: true, force: true});}
});

const reviewUncertain = ok({status: 'revise', criteria: [
  {id: 'AC-01', verdict: 'met', evidence: 'Implementation present'},
  {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: 'Browser verification was unavailable'},
], issues: ['Verify AC-02 behavior in a browser']});

test('a passing build with verification-only gaps stops after one cycle without another Builder call', async () => {
  const {report, agent, events} = await drive(base, [spec, builderReady(), reviewUncertain]);
  assert.equal(report.status, 'verification_needed'); assert.equal(report.cycles_used, 1);
  assert.equal(report.agent_calls, 3); assert.equal(agent.seen.length, 3);
  assert.deepEqual(report.verificationNeeded, [{id: 'AC-02', description: 'rejects empty names', evidence: 'Browser verification was unavailable'}]);
  assert.ok(events.some(message => message.includes('code revision loop stopped')));
  assert.deepEqual((await loadSavedRun(report.runDirectory)).verificationNeeded, report.verificationNeeded);
});

test('known implementation defects continue to revision even when other criteria are uncertain', async () => {
  const mixed = ok({status: 'revise', criteria: [
    {id: 'AC-01', verdict: 'unmet', evidence: 'Missing add handler'},
    {id: 'AC-02', verdict: 'uncertain', gap: 'source', evidence: 'Browser check needed'},
  ], issues: ['Implement AC-01, then check AC-02']});
  const {report, agent} = await drive(base, [spec, builderReady(), mixed, builderReady(), reviewAccepted]);
  assert.equal(report.status, 'agent_reviewed'); assert.equal(report.cycles_used, 2); assert.equal(agent.seen.length, 5);
});

test('unchanged source and unresolved implementation verdicts stop before a third Builder cycle', async () => {
  const {report, agent} = await drive(base, [spec, builderReady(), reviewRevise, builderReady(), reviewRevise]);
  assert.equal(report.status, 'blocked'); assert.equal(report.cycles_used, 2); assert.equal(agent.seen.length, 5);
  assert.match(report.reason, /source and criterion verdicts are unchanged/);
});

test('verification routing requires a complete and unambiguous review', async () => {
  const malformed = ok({status: 'revise', criteria: [
    {id: 'AC-01', verdict: 'met', evidence: 'present'}, {id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'duplicate'},
  ], issues: []});
  const {report, agent} = await drive(base, [spec, builderReady(), malformed]);
  assert.equal(report.status, 'error'); assert.match(report.reason, /every contract criterion exactly once/); assert.equal(agent.seen.length, 3);
});

test('a contradictory revise result with every criterion met does not start another implementation', async () => {
  const contradictory = ok({...reviewAccepted.reply as object, status: 'revise', issues: ['Please revise despite all criteria marked met']});
  const {report, agent} = await drive(base, [spec, builderReady(), contradictory]);
  assert.equal(report.status, 'blocked'); assert.equal(agent.seen.length, 3);
  assert.match(report.reason, /contradictory review/);
});

test('contracts and reviews use the same declared evidence methods and do not expand preservation into browser audits', async () => {
  const focused = ok({...spec.reply as object, criteria: [
    {id: 'AC-01', description: 'reject blank input', scope: 'change', verification: 'test'},
    {id: 'AC-02', description: 'retain existing styling', scope: 'preservation', verification: 'source'},
  ]});
  const seen: string[] = [];
  const agent: AgentFn = async request => {
    seen.push(request.prompt);
    if (seen.length === 1) {
      const schema = request.schema as {properties: {criteria: {items: {required: string[]}}}};
      assert.ok(schema.properties.criteria.items.required.includes('verification'));
      assert.match(request.prompt, /Do not turn preserving existing styling/);
      return focused;
    }
    if (seen.length === 2) {assert.match(request.prompt, /test:factory/); return builderReady();}
    assert.match(request.prompt, /do not raise the evidence bar/);
    assert.match(request.prompt, /test:factory passed/); return reviewAccepted;
  };
  const check: CheckFn = async (workspace, run, seconds, signal, cycle, required) => {
    assert.deepEqual(required, ['test']);
    const result = await makeCheck(true)(workspace, run, seconds, signal, cycle);
    return {...result, buildPassed: true, checks: [{kind: 'test', passed: true, command: ['npm', 'run', 'test:factory'], log: null, reason: 'test:factory passed'}]};
  };
  const report = await createApp('Add validators and preserve styling', base, new AbortController().signal, () => {}, {agent, check});
  assert.equal(report.status, 'agent_reviewed'); assert.equal(report.agent_calls, 3);
  assert.equal(report.criteria?.[1].scope, 'preservation');
});

test('failed factory tests override a positive agent review and drive a targeted revision', async () => {
  const focused = ok({...spec.reply as object, criteria: [
    {id: 'AC-01', description: 'reject blank input', scope: 'change', verification: 'test'},
    {id: 'AC-02', description: 'retain styling', scope: 'preservation', verification: 'source'},
  ]});
  const agent = scripted([focused, builderReady(), reviewAccepted, builderReady(), reviewAccepted]);
  let checks = 0;
  const check: CheckFn = async (workspace, run, seconds, signal, cycle, required) => {
    const observed = await makeCheck(true)(workspace, run, seconds, signal, cycle, required); checks++;
    return {...observed, passed: checks > 1, buildPassed: true, checks: [{kind: 'test', passed: checks > 1, command: ['npm', 'run', 'test:factory'], log: null, reason: checks > 1 ? 'test passed' : 'AC-01 blank input assertion failed'}]};
  };
  const report = await createApp('Fix input validation', base, new AbortController().signal, () => {}, {agent, check});
  assert.equal(report.status, 'agent_reviewed'); assert.equal(report.cycles_used, 2);
  const firstReview = await readFile(join(report.runDirectory, 'review-1.yml'), 'utf8');
  assert.match(firstReview, /unmet/); assert.match(firstReview, /assertion failed/);
  assert.match(agent.seen[3].prompt, /Factory test check failed/);
});

test('explicit browser requirements stay external even when a Builder claims success', async () => {
  const external = ok({...spec.reply as object, criteria: [
    {id: 'AC-01', description: 'observe in a real browser', scope: 'change', verification: 'browser'},
    {id: 'AC-02', description: 'produce a static build', scope: 'change', verification: 'build'},
  ]});
  const {report} = await drive(base, [external, builderReady(), reviewAccepted]);
  assert.equal(report.status, 'verification_needed'); assert.equal(report.agent_calls, 3);
  assert.deepEqual(report.verificationNeeded?.map(check => check.id), ['AC-01']);
});

test('an out-of-scope browser demand is corrected by the reviewer without another Builder or build', async () => {
  const drift = ok({status: 'revise', criteria: [
    {id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'Present'},
    {id: 'AC-02', verdict: 'uncertain', gap: 'browser', evidence: 'A native browser was not exercised'},
  ], issues: ['Run an unrequested browser audit']});
  const {report, agent} = await drive(base, [spec, builderReady(), drift, reviewAccepted]);
  assert.equal(report.status, 'agent_reviewed'); assert.equal(report.cycles_used, 1); assert.equal(report.agent_calls, 4);
  assert.deepEqual(agent.seen.map(call => call.role), ['specifier', 'builder', 'specifier', 'specifier']);
  assert.match(agent.seen[3].prompt, /violated the approved evidence contract/);
});

test('a repeatedly out-of-scope reviewer cannot consume more implementation cycles', async () => {
  const drift = ok({status: 'revise', criteria: [
    {id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'Present'},
    {id: 'AC-02', verdict: 'uncertain', gap: 'browser', evidence: 'Browser missing'},
  ], issues: ['Run browser audit']});
  const {report, agent} = await drive(base, [spec, builderReady(), drift, drift]);
  assert.equal(report.status, 'blocked'); assert.equal(agent.seen.length, 4);
  assert.match(report.reason, /approved verification contract/);
});

test('missing required assertion coverage is actionable implementation work, not an external verification gap', async () => {
  const focused = ok({...spec.reply as object, criteria: [
    {id: 'AC-01', description: 'adds habits', scope: 'change', verification: 'test'},
    {id: 'AC-02', description: 'rejects empty names', scope: 'change', verification: 'test'},
  ]});
  const missingCoverage = ok({status: 'revise', criteria: [
    {id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'add assertion present'},
    {id: 'AC-02', verdict: 'uncertain', gap: 'tests', evidence: 'No assertion covers empty input'},
  ], issues: []});
  const agent = scripted([focused, builderReady(), missingCoverage, builderReady(), reviewAccepted]);
  const check: CheckFn = async (workspace, run, seconds, signal, cycle) => ({...await makeCheck(true)(workspace, run, seconds, signal, cycle),
    buildPassed: true, checks: [{kind: 'test', passed: true, command: ['npm', 'run', 'test:factory'], log: null, reason: 'test:factory passed'}]});
  const report = await createApp('Add habit validation', base, new AbortController().signal, () => {}, {agent, check});
  assert.equal(report.status, 'agent_reviewed'); assert.equal(report.cycles_used, 2);
  assert.match(agent.seen[3].prompt, /add the missing focused assertions/);
});

test('approval time is recorded apart from work, and usage reaches the report and the screen', async () => {
  const events: FactoryEvent[] = []; const replies = [spec, builderReady(), reviewAccepted];
  let spent: unknown;
  // The limit is shorter than the operator's pause, so counting it would stop the run.
  const report = await createApp('x', limits({run_seconds: 1}), new AbortController().signal, event => events.push(event), {agent: async () => replies.shift()!, check: makeCheck(true),
      confirm: async preview => {spent = preview.spent; await new Promise(done => setTimeout(done, 1200)); return true;}});
  assert.equal(report.status, 'agent_reviewed', report.reason);
  assert.deepEqual(spent, {known_usd: .01, unknown_calls: 0}); assert.equal(report.waiting_seconds, 1);
  assert.deepEqual(report.usage!.calls.map(call => `${call.stage} ${call.round}`), ['contract 0', 'build 1', 'review 1']); assert.equal(report.usage!.checks.length, 1);
  assert.equal(events.filter(event => event.progress?.type === 'spent').length, 3);
  assert.deepEqual((await loadSavedRun(report.runDirectory)).usage, report.usage);
});

test('a chat that ends in approving the contract unchanged adds its cost and record, without another contract call', async () => {
  const agent = scripted([spec, builderReady(), reviewAccepted]);
  const directory = await mkdtemp(join(tmpdir(), 'machina-chat-')); await writeFile(join(directory, 'chat.yml'), 'exchanges: []');
  const chat = {directory, exchanges: [{you: 'Is this safe?', machina: 'Yes'}], brief: {build: 'x', must: [], keep: [], leave_out: [], open: []},
    calls: [{stage: 'chat' as const, round: 0, seconds: 1, cost_usd: .5, tokens: null, model: null}]};
  const report = await createApp('x', limits({}), new AbortController().signal, () => {}, {agent, check: makeCheck(true), confirm: async () => ({chat})});
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(report.agent_calls, 3);
  assert.deepEqual(report.usage!.calls.map(call => call.stage), ['contract', 'chat', 'build', 'review']); assert.ok(Math.abs(report.cost_usd! - .53) < 1e-9);
  assert.match(await readFile(report.transcript, 'utf8'), /Is this safe\?[\s\S]*approved the contract as it was/);
});

test('a replaced contract is given to the Specifier so that unchanged parts are copied', async () => {
  const agent = scripted([spec]);
  await createApp('x', limits({}), new AbortController().signal, () => {}, {agent, previousContract: 'criteria: old-contract', confirm: async () => false});
  assert.match(agent.seen[0].prompt, /Previous contract:\ncriteria: old-contract/);
});
