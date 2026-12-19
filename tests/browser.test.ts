import {applyReadinessDiagnosis} from '../src/factory/browser-readiness.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, writeFile, rm, realpath, readFile, chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {BrowserPlan, validateBrowserPlan, wireSchema, browserPlanSchema, requiredBrowserWidths, BrowserReadinessDiagnosis} from '../src/factory/messages.js';
import {compareObserved, localAppUrl, openBrowserSession, mergeBrowserEvidence, hasNewBrowserChecks, NO_WEBGL} from '../src/factory/browser.js';
import {browserEvidenceSummary, browserImageEvidence} from '../src/factory/evidence.js';
import {parse} from 'yaml';
import {developmentCommand, discoverProjectServer, projectCandidates} from '../src/factory/project-server.js';
import {createApp, resumeApp, type AgentFn} from '../src/factory/controller.js';
import {Settings} from '../src/factory/settings.js';
import {loadSavedRun} from '../src/factory/saved-run.js';
import {resultPresentation} from '../src/cli/ui/result.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';
import type {BrowserObservation} from '../src/factory/evidence.js';

const assertion = {purpose: 'acceptance' as const, criterion_ids: ['AC-01'], selector: '#wordmark', kind: 'style' as const, property: 'color', expected: 'rgb(255, 255, 255)', comparison: 'equals' as const};
const plan = BrowserPlan.parse({pages: [{path: '/', width: 1280, height: 800, reduced_motion: false, actions: [], assertions: [assertion]}]});
const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 60, allowance_usd: 5, minimum_call_usd: .25}});
const contract = {
  overview: {title: 'Wordmark contrast', summary: 'Use light ink on the actual dark layer', stack: ['web'], reuses_existing_assets: true, assets_note: 'Keep existing page'},
  criteria: [{id: 'AC-01', description: 'The wordmark uses white ink on the dark homepage layer', scope: 'change', verification: 'browser'}], assumptions: [],
  change_plan: {summary: 'Correct ink', steps: ['Change the color'], changes: [{module: 'page', paths: ['index.html'], action: 'modify', description: 'Correct ink'}], preserved: [], validation: ['Inspect rendered wordmark'], risks: []},
};
const submission = {status: 'ready_for_review', summary: 'Changed ink', changed_files: ['index.html'], commands: [], outcomes: [], gaps: [], question: '', reason: ''};
const review = {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'The actual current rendered color matches the required white ink'}], issues: []};
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .01, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01});
async function fixture(run: (root: string) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-browser-')));
  const previous = process.env.FACTORY_RUNS_DIR;
  process.env.FACTORY_RUNS_DIR = join(base, 'records');
  const root = join(base, 'project'); await mkdir(root);
  await writeFile(join(root, 'index.html'), '<div id="wordmark">Voyage</div>');
  try {await run(root);} finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
}
function observation(round: number, stage: 'before' | 'after', outcome: BrowserObservation['outcome']): BrowserObservation {
  return {id: `test-${round}-${stage}`, criterionIds: ['AC-01'], round, stage, timestamp: new Date().toISOString(), url: 'http://127.0.0.1:3017/',
    server: {pid: 123, project: '/project', owned: false}, viewport: {width: 1280, height: 800}, reducedMotion: false,
    action: 'style #wordmark color', expected: assertion.expected, actual: outcome === 'passed' ? assertion.expected : 'rgb(0, 0, 0)', outcome};
}

test('browser plans enforce criterion coverage, routes, budgets and no arbitrary code', () => {
  validateBrowserPlan(plan, ['AC-01']);
  assert.throws(() => validateBrowserPlan(plan, ['AC-02']), /Unknown/);
  assert.throws(() => validateBrowserPlan(BrowserPlan.parse({pages: [{...plan.pages[0], assertions: [{...assertion, kind: 'inspect'}]}]}), ['AC-01']), /executable assertion/);
  assert.throws(() => BrowserPlan.parse({pages: [{...plan.pages[0], path: '//elsewhere.test'}]}));
  assert.throws(() => BrowserPlan.parse({pages: [{...plan.pages[0], actions: [{kind: 'evaluate', selector: '', value: 'danger()', amount: 0}]}]}));
  assert.throws(() => validateBrowserPlan(BrowserPlan.parse({pages: [1,2,3,4].map(n => ({...plan.pages[0], path: `/${n}`}))}), ['AC-01']), /limits/);
  assert.ok(wireSchema(BrowserPlan).properties);
});
test('local navigation and value assertions do not manufacture passes', () => {
  assert.equal(localAppUrl('http://127.0.0.1:3017', '/wall'), 'http://127.0.0.1:3017/wall');
  assert.throws(() => localAppUrl('http://127.0.0.1:3017', 'https://example.com'), /origin/);
  assert.throws(() => localAppUrl('http://127.0.0.1:3017', '//localhost:3000'), /origin/);
  assert.equal(compareObserved('rgb(0, 0, 0)', assertion.expected, 'equals'), false);
  assert.equal(compareObserved('0', '1', 'less'), true);
  assert.equal(compareObserved('', '0', 'less'), false);
  assert.equal(compareObserved('NaN', '0', 'greater'), false);
});
test('server discovery reuses only a responding server associated with this project', async () => fixture(async root => {
  const listeners = [
    {pid: 1, cwd: '/other-project', command: 'next-server', port: 3000},
    {pid: 2, cwd: root, command: 'storybook dev', port: 6006},
    {pid: 3, cwd: root, command: 'next-server', port: 3017},
    {pid: 4, cwd: root + '-unrelated', command: 'next-server', port: 3001},
  ];
  assert.deepEqual(projectCandidates(root, listeners).map(item => item.port), [3017]);
  const probes: string[] = [];
  const server = await discoverProjectServer(root, {signal: new AbortController().signal, seconds: 10, listeners: async () => listeners, ready: async url => {probes.push(url); return true;}});
  assert.equal(server.url, 'http://127.0.0.1:3017'); assert.equal(server.owned, false);
  await server.close(); assert.deepEqual(probes, ['http://127.0.0.1:3017']);
}));
test('ambiguous app servers block instead of selecting an arbitrary port', async () => fixture(async root => {
  await assert.rejects(discoverProjectServer(root, {signal: new AbortController().signal, seconds: 10,
    listeners: async () => [3001,3002].map(port => ({pid: port, cwd: root, command: 'next-server', port})), ready: async () => true}), /ambiguous/);
}));
test('development startup rejects hooks and unsupported scripts without executing them', async () => fixture(async root => {
  await writeFile(join(root, 'package.json'), JSON.stringify({scripts: {dev: 'next dev', predev: 'node scripts/kill-stale-dev-servers.js'}}));
  await assert.rejects(developmentCommand(root), /lifecycle hooks/);
  await writeFile(join(root, 'package.json'), JSON.stringify({scripts: {dev: 'next dev; touch unwanted'}}));
  await assert.rejects(developmentCommand(root), /supports direct/);
  await writeFile(join(root, 'package.json'), JSON.stringify({scripts: {dev: 'next dev'}}));
  await assert.rejects(developmentCommand(root), /not installed/);
}));
test('supported dev commands preserve chosen ports and bind owned servers to loopback', async () => fixture(async root => {
  await mkdir(join(root, 'node_modules', '.bin'), {recursive: true});
  await writeFile(join(root, 'node_modules', '.bin', 'next'), 'fixture executable');
  await writeFile(join(root, 'package.json'), JSON.stringify({scripts: {dev: 'next dev --port 3021'}}));
  const resolved = await developmentCommand(root);
  assert.equal(resolved.command, join(root, 'node_modules', '.bin', 'next'));
  assert.deepEqual(resolved.args, ['dev', '--port', '3021', '--hostname', '127.0.0.1']);
}));

test('observed browser failures override positive claims, trigger repair and accept only the verified round', async () => fixture(async root => {
  let builders = 0; let reviews = 0; let closed = 0; let serverClosed = 0; let approved = false;
  const agent: AgentFn = async request => {
    if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
    if (request.role === 'builder') {
      assert.equal(approved, true); builders++;
      if (builders === 2) assert.match(request.prompt, /Factory acceptance check style #wordmark color/);
      return ok(submission);
    }
    if (request.prompt.includes('Factory-observed browser evidence (')) {reviews++; return ok(review);}
    return ok(contract);
  };
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root, agent, confirm: async () => {approved = true; return true;},
    check: async () => {throw new Error('No blanket build for external project');},
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: true, pid: 123, close: async () => {serverClosed++;}}),
    browser: async () => ({close: async () => {closed++;}, run: async (_plan, round, stage) => [observation(round, stage, round < 2 ? 'failed' : 'passed')]}),
  });
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(builders, 2); assert.equal(reviews, 1);
  assert.equal(report.buildPassed, null); assert.equal(closed, 1); assert.equal(serverClosed, 1);
  assert.equal(resultPresentation(report, true).accepted, true);
  const saved = await loadSavedRun(report.report); assert.deepEqual(saved.browserEvidence, report.browserEvidence);
  assert.match(await readFile(join(report.runDirectory, 'verification-1.yml'), 'utf8'), /unmet/);
}));
test('missing browser observations get one automatic follow-up and cannot pass without evidence', async () => fixture(async root => {
  let plans = 0; let runs = 0;
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root, agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) {plans++; return ok(plan);}
      if (request.role === 'builder') return ok(submission);
      return ok(request.prompt.includes('Factory-observed browser evidence (') ? review : contract);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: false, pid: 123, close: async () => {}}),
    browser: async () => ({close: async () => {}, run: async (_plan, round, stage) => {runs++; return [observation(round, stage, 'blocked')];}}),
  });
  assert.equal(report.status, 'verification_needed', report.reason); assert.equal(plans, 1); assert.equal(runs, 3);
  assert.equal(resultPresentation(report, true).accepted, false);
}));
test('browser setup failure remains a concrete blocker rather than accepting source or claims', async () => fixture(async root => {
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root, agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
      if (request.role === 'builder') return ok(submission);
      return ok(request.prompt.includes('Factory-observed browser evidence (') ? review : contract);
    }, server: async () => {throw new Error('Chromium setup is missing');},
  });
  assert.equal(report.status, 'verification_needed', report.reason); assert.match(report.browserBlocker!, /setup is missing/);
  assert.equal(resultPresentation(report, true).accepted, false);
}));

test('a successful browser follow-up supplies evidence without another implementation round', async () => fixture(async root => {
  let after = 0; let builders = 0;
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root, agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
      if (request.role === 'builder') {builders++; return ok(submission);}
      return ok(request.prompt.includes('Factory-observed browser evidence (') ? review : contract);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: false, pid: 123, close: async () => {}}),
    browser: async () => ({close: async () => {}, run: async (_plan, round, stage) => {
      if (stage === 'after') after++;
      return [observation(round, stage, stage === 'after' && after === 1 ? 'blocked' : 'passed')];
    }}),
  });
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(builders, 1); assert.equal(after, 2);
  assert.equal(report.browserEvidence?.some(record => record.stage === 'after' && record.outcome === 'blocked'), false);
}));
test('cancellation during verification closes the browser and owned server', async () => fixture(async root => {
  const cancel = new AbortController(); let browserClosed = false; let serverClosed = false;
  const report = await createApp('Fix wordmark ink', settings, cancel.signal, () => {}, {
    externalProject: root, agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
      if (request.role === 'builder') return ok(submission);
      return ok(contract);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: true, pid: 123, close: async () => {serverClosed = true;}}),
    browser: async () => ({close: async () => {browserClosed = true;}, run: async (_plan, round, stage, signal) => {
      if (stage === 'after') {cancel.abort(); signal.throwIfAborted();}
      return [observation(round, stage, 'passed')];
    }}),
  });
  assert.equal(report.status, 'interrupted', report.reason); assert.equal(browserClosed, true); assert.equal(serverClosed, true);
}));
test('explicit IPv6 loopback listeners retain their actual address', async () => fixture(async root => {
  const probes: string[] = [];
  const server = await discoverProjectServer(root, {signal: new AbortController().signal, seconds: 5,
    listeners: async () => [{pid: 9, cwd: root, command: 'next-server', port: 3018, host: '[::1]'}],
    ready: async url => {probes.push(url); return true;},
  });
  assert.equal(server.url, 'http://[::1]:3018'); assert.deepEqual(probes, ['http://[::1]:3018']); await server.close();
}));

test('budget exhaustion during evidence recovery retains the completed review and browser counts', async () => fixture(async root => {
  let plans = 0;
  const pending = {...review, status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'browser', evidence: 'Need resolved gradient stop colors'}]};
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root, agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) {
        if (++plans === 1) return ok(plan);
        return {...ok(null), status: 'limit_reached', reply: null, success_terminator: null, reason: 'Claude reached the remaining run budget'};
      }
      if (request.role === 'builder') return ok(submission);
      return ok(request.prompt.includes('Factory-observed browser evidence (') ? pending : contract);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: false, pid: 123, close: async () => {}}),
    browser: async () => ({close: async () => {}, run: async (_plan, round, stage) => [observation(round, stage, 'passed')]}),
  });
  assert.equal(report.status, 'limit_reached', report.reason); assert.equal(report.cycles_used, 1);
  assert.equal(report.review?.criteria[0].gap, 'browser');
  assert.match(await readFile(join(report.runDirectory, 'review-1.yml'), 'utf8'), /resolved gradient/);
  const result = resultPresentation(report, true);
  assert.equal(result.title, 'Update incomplete'); assert.equal(result.accepted, false);
  assert.match(result.signals.find(signal => signal.label === 'Browser')!.value, /1 assertions passed/);
}));

test('responsive coverage supports all three contracted breakpoints and retains complementary observations', () => {
  assert.deepEqual(requiredBrowserWidths([{verification: 'browser', description: 'Full CTA height at mobile, md and lg widths'}]), [390,800,1440]);
  validateBrowserPlan(BrowserPlan.parse({pages: [390,800,1440].map(width => ({...plan.pages[0], width}))}), ['AC-01']);
  const desktop = {...observation(1, 'after', 'passed'), id: 'desktop', viewport: {width: 1440, height: 900}};
  const mobile = {...observation(1, 'after', 'passed'), id: 'mobile', viewport: {width: 390, height: 844}};
  const missing = {...desktop, id: 'bad-card', action: 'inspect main .missing-card', outcome: 'blocked' as const};
  const tablet = {...desktop, id: 'tablet', viewport: {width: 800, height: 900}};
  assert.equal(mergeBrowserEvidence([missing], [tablet], ['bad-card'])[0].superseded, undefined);
  const retained = mergeBrowserEvidence([desktop,mobile,missing], [tablet]);
  assert.deepEqual(retained.filter(record => record.outcome === 'passed').map(record => record.viewport.width), [1440,390,800]);
  const found = {...desktop, id: 'found-card', action: 'inspect observed card selector', outcome: 'observed' as const};
  const fixed = mergeBrowserEvidence(retained, [found], ['bad-card']);
  assert.equal(fixed.find(record => record.id === 'bad-card')?.superseded, true);
  assert.equal(fixed.filter(record => !record.superseded && record.outcome === 'blocked').length, 0);
  const defect = {...desktop, id: 'real-defect', outcome: 'failed' as const};
  assert.equal(mergeBrowserEvidence([defect], [found], ['real-defect']).find(record => record.id === 'real-defect')?.outcome, 'failed');
});

test('browser exploration screenshots reach planning, implementation and review as image attachments', async () => fixture(async root => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6N8AAAAASUVORK5CYII=', 'base64');
  let calls = 0; let captures = 0; let explored = false;
  const report = await createApp('Fix wordmark ink', settings, new AbortController().signal, () => {}, {
    externalProject: root,
    agent: async request => {
      calls++;
      if (calls === 1) {assert.equal(request.images, undefined); return ok(contract);}
      assert.equal(explored, true); assert.ok(request.images?.length); assert.match(request.prompt, /Attached browser screenshots/);
      for (const path of request.images!) assert.deepEqual(await readFile(path), png);
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) return ok(plan);
      if (request.role === 'builder') return ok(submission);
      assert.ok(request.images!.every(path => path.includes('after'))); return ok(review);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: false, pid: 123, close: async () => {}}),
    browser: async (_server, artifacts) => {
      await mkdir(artifacts, {recursive: true});
      return {close: async () => {}, run: async (_plan, round, stage) => {
        explored = true; const file = `view-${stage}-${round}-${++captures}.png`; await writeFile(join(artifacts,file), png);
        return [{...observation(round,stage,'passed'), id: `capture-${captures}`, artifact: `browser/${file}`}];
      }};
    },
  });
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(calls, 4); assert.equal(captures, 3);
}));

test('contracted tablet coverage is corrected after implementation and unchanged follow-ups stop', async () => fixture(async root => {
  const responsive = {...contract, criteria: [{...contract.criteria[0], description: 'The wordmark is readable at mobile, md and lg widths'}]};
  let plans = 0; let reviews = 0; let builders = 0;
  const complete = BrowserPlan.parse({pages: [390,800,1440].map(width => ({...plan.pages[0], width, height: 900}))});
  const partial = {...complete, pages: complete.pages.filter(page => page.width !== 800)};
  const pending = {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'browser', evidence: 'Find the actual card outside main and compare its visible canvas layer'}], issues: ['Reveal the real card reference before comparing it']};
  const report = await createApp('Check responsive wordmark', settings, new AbortController().signal, () => {}, {
    externalProject: root,
    agent: async request => {
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'states' in request.schema.properties) return ok({states: [], supersedes: []});
      if (request.schema.properties && typeof request.schema.properties === 'object' && 'pages' in request.schema.properties) {
        plans++;
        if (plans === 1) return ok(partial);
        if (plans === 2) assert.match(request.prompt, /contracted viewport widths: 800/);
        if (plans === 3) {assert.match(request.prompt, /Reviewer feedback to resolve/); assert.match(request.prompt, /actual card outside main/);}
        return ok(complete);
      }
      if (request.role === 'builder') {builders++; assert.equal(plans, 0); return ok(submission);}
      if (request.prompt.includes('Factory-observed browser evidence (')) return ok(++reviews === 1 ? pending : review);
      return ok(responsive);
    },
    server: async () => ({url: 'http://127.0.0.1:3017', project: root, owned: false, pid: 123, close: async () => {}}),
    browser: async () => ({close: async () => {}, run: async (requested, round, stage) => requested.pages.map(page => ({...observation(round,stage,'passed'), id: `${round}-${stage}-${page.width}`, viewport: {width:page.width,height:page.height}}))}),
  });
  assert.equal(report.status, 'verification_needed', report.reason); assert.equal(plans, 3); assert.equal(builders, 1); assert.equal(reviews, 1);
  assert.deepEqual([...new Set(report.browserEvidence?.filter(record => record.stage === 'after').map(record => record.viewport.width))].sort((a,b) => a-b), [390,800,1440]);
}));

test('an invisible reference is diagnosed once, then implementation and source review continue and the criterion ends unverified', async () => fixture(async root => {
  const readyPlan = BrowserPlan.parse({pages:[{...plan.pages[0], assertions:[
    {...assertion,purpose:'readiness',selector:'#reference',kind:'visible',property:'',expected:'true'}, assertion,
  ]}]});
  let builders=0;let reviews=0;let plans=0;let diagnoses=0;
  const deps = {
    externalProject:root, confirm:async()=>true,
    agent:(async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;return ok({states:[],supersedes:[]});}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok(readyPlan);}
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence (')){reviews++;return ok(review);}
      return ok(contract);
    }) as AgentFn,
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested:BrowserPlan,round:number,stage:'before'|'after')=>requested.pages.flatMap(page=>page.assertions.map((item,index)=>({...observation(round,stage,item.kind==='inspect'?'observed':'blocked'),id:`${round}-${stage}-${index}`,purpose:item.purpose,checkKey:`${item.kind} ${item.selector}`,action:`${item.kind} ${item.selector} ${item.property}`,actual:item.purpose==='readiness'?'Reference stayed at opacity 0':'Prerequisite not ready'})))}),
  };
  const report = await createApp('Match a visible reference',settings,new AbortController().signal,()=>{}, deps);
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(builders,1);assert.equal(reviews,1);assert.equal(plans,1);assert.equal(diagnoses,1);
  assert.notEqual(report.review,null);assert.match(report.verificationNeeded![0].evidence,/opacity 0/);assert.match(report.reason,/Not confirmed in the browser: AC-01/);
  // Resuming the same blocked checks does not pay for the same diagnosis again.
  diagnoses=0;builders=0;
  const resumed = await resumeApp(report.report,settings,new AbortController().signal,()=>{},deps);
  assert.equal(resumed.status,'verification_needed',resumed.reason);assert.equal(diagnoses,0);assert.equal(builders,0);
}));

test('missing WebGL skips the paid diagnosis because no locator or wait can make a canvas paint', async () => fixture(async root => {
  const readyPlan = BrowserPlan.parse({pages:[{...plan.pages[0],assertions:[{...assertion,purpose:'readiness',selector:'#reference',kind:'visible',property:'',expected:'true'},assertion]}]});
  let diagnoses=0;let builders=0;
  const report=await createApp('Match a canvas reference',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;return ok({states:[],supersedes:[]});}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties)return ok(readyPlan);
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence ('))return ok(review);
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({webgl:false,close:async()=>{},run:async(requested,round,stage)=>requested.pages.flatMap(page=>page.assertions.map((item,index)=>({...observation(round,stage,item.kind==='inspect'?'observed':'blocked'),id:`${round}-${stage}-${index}`,purpose:item.purpose,action:`${item.kind} ${item.selector} ${item.property}`,actual:item.purpose==='readiness'?`Browser prerequisite not ready. ${NO_WEBGL}`:'Prerequisite not ready'})))}),
  });
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(diagnoses,0);assert.equal(builders,1);
  assert.match(report.verificationNeeded![0].evidence,/no WebGL/);
}));

test('a post-edit reference readiness problem never becomes an implementation failure and ends unverified after source review', async () => fixture(async root => {
  const readyPlan = BrowserPlan.parse({pages:[{...plan.pages[0],assertions:[{...assertion,purpose:'readiness',selector:'#reference',kind:'visible',property:'',expected:'true'},assertion]}]});
  let builders=0;let reviews=0;
  const report=await createApp('Fix target',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties)return ok({states:[],supersedes:[]});
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties)return ok(readyPlan);
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence (')){reviews++;return ok(review);}
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested,round,stage)=>requested.pages.flatMap(page=>page.assertions.map((item,index)=>({...observation(round,stage,item.purpose==='readiness'&&stage==='after'?'blocked':'passed'),id:`${round}-${stage}-${index}`,purpose:item.purpose,action:`${item.kind} ${item.selector} ${item.property}`,actual:stage==='after'?'Reference is not ready':'true'})))}),
  });
  // One source review; the blocked prerequisite was already diagnosed, so no paid browser follow-up review.
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(builders,1);assert.equal(reviews,1);assert.notEqual(report.review,null);
}));

test('unchanged external source and repeated acceptance failures stop before a third Builder call',async()=>fixture(async root=>{
  let builders=0;let reviews=0;
  const report=await createApp('Fix target',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties)return ok({states:[],supersedes:[]});
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties)return ok(plan);
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence (')){reviews++;return ok(review);}
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(_plan,round,stage)=>[observation(round,stage,'failed')]}),
  });
  assert.equal(report.status,'blocked',report.reason);assert.match(report.reason,/No progress/);assert.equal(builders,2);assert.equal(reviews,0);
}));

test('source-only external runs also stop when source and review findings make no progress', async()=>fixture(async root=>{
  let builders=0;let reviews=0;
  const sourceContract={...contract,criteria:[{...contract.criteria[0],verification:'source'}]};
  const report=await createApp('Fix the existing value',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence (')){reviews++;return ok({status:'revise',criteria:[{id:'AC-01',verdict:'unmet',gap:'none',evidence:'The same source defect remains'}],issues:['Correct the existing defect']});}
      return ok(sourceContract);
    },
  });
  assert.equal(report.status,'blocked',report.reason);assert.match(report.reason,/No progress/);assert.equal(builders,2);assert.equal(reviews,2);
}));

test('large reported changed files disable the scoped no-progress inference rather than claiming unchanged source',async()=>fixture(async root=>{
  await writeFile(join(root,'large.ts'),'x'.repeat(2_000_001)); let builders=0;
  const report=await createApp('Fix target',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties)return ok({states:[],supersedes:[]});
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties)return ok(plan);
      if(request.role==='builder'){builders++;return ok({...submission,changed_files:['large.ts']});}
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(_plan,round,stage)=>[observation(round,stage,'failed')]}),
  });
  assert.equal(report.status,'limit_reached',report.reason);assert.equal(builders,3);assert.doesNotMatch(report.reason,/No progress/);
}));

test('readiness-only updates preserve all acceptance requirements and cannot express replacement product checks', () => {
  const base=BrowserPlan.parse({supersedes:[],pages:[{...plan.pages[0],assertions:[
    {...assertion,purpose:'readiness',selector:'#old-card',kind:'visible',property:'',expected:'true'},
    {...assertion,selector:'#banner',kind:'style_match',property:'background-image',expected:'#old-card'},
    {...assertion,kind:'rect',property:'height',expected:'55.5',comparison:'greater'},
  ]}]});
  const original=structuredClone(base);
  const update=BrowserReadinessDiagnosis.parse({supersedes:['missing-card'],states:[{page:0,selectors:[{from:'#old-card',to:'#observed-card'}],actions:[{kind:'reveal',selector:'#observed-card',value:'',amount:0}],checks:[]}]});
  const revised=applyReadinessDiagnosis(base,update,['AC-01']);
  assert.deepEqual(base,original);
  assert.deepEqual(revised.pages[0].assertions.filter(check=>check.purpose==='acceptance'), original.pages[0].assertions.filter(check=>check.purpose==='acceptance').map(check=>check.kind==='style_match'?{...check,expected:'#observed-card'}:check));
  assert.equal(revised.pages[0].width,base.pages[0].width);assert.equal(revised.pages[0].height,base.pages[0].height);
  assert.equal(BrowserReadinessDiagnosis.safeParse({...update,acceptance:[]}).success,false);
  assert.equal(BrowserReadinessDiagnosis.safeParse({...update,states:[{...update.states[0],width:800}]}).success,false);
  assert.throws(()=>applyReadinessDiagnosis(base,{...update,states:[{...update.states[0],selectors:[{from:'#invented',to:'#other'}]}]},['AC-01']),/existing locator/);
});

test('an invalid diagnosis ends as verification-needed without another paid planning or diagnosis call',async()=>fixture(async root=>{
  const baseline=BrowserPlan.parse({pages:[{...plan.pages[0],assertions:[{...assertion,purpose:'readiness',selector:'#reference',kind:'visible',property:'',expected:'true'},assertion]}]});
  let plans=0;let diagnoses=0;let builders=0;
  const report=await createApp('Fix target',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;return ok({...baseline,states:[],supersedes:[]});}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok(baseline);}
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.prompt.includes('Factory-observed browser evidence ('))return ok(review);
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested,round,stage)=>requested.pages.flatMap(page=>page.assertions.map((item,index)=>({...observation(round,stage,item.kind==='inspect'?'observed':'blocked'),purpose:item.purpose,id:`${round}-${stage}-${index}`,action:`${item.kind} ${item.selector} ${item.property}`,actual:'Reference is not ready'})))}),
  });
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(plans,1);assert.equal(diagnoses,1);assert.equal(builders,1);
  assert.match(report.verificationNeeded![0].evidence,/not ready/);assert.doesNotMatch(report.reason,/acceptance obligations fixed/);
}));

// Run explicitly from an unrestricted local terminal: npm run test:browser
// Default tests keep real process/browser prerequisites separate from controller tests.
test('real Chromium inspects nested painted layers, verifies repair, and observes reduced motion', {skip: !process.env.MACHINA_BROWSER_TEST}, async () => fixture(async root => {
  let ink = 'black';
  const http = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<style>body{background:white}.layer{background:rgb(12,12,12)}#wordmark{color:${ink};animation:move 1s infinite}@keyframes move{to{transform:translateX(10px)}}@media(prefers-reduced-motion:reduce){#wordmark{animation:none}}</style><div class="layer"><span id="wordmark">Voyage</span></div><article id="reference" style="background:linear-gradient(90deg,red,blue)">Reference card</article><main></main><div style="opacity:0"><span id="unready-reference">Hidden reference</span></div><div id="banner" style="background:linear-gradient(90deg,red,blue)">Banner</div>`);
  });
  await new Promise<void>((resolve, reject) => {http.once('error', reject); http.listen(0, '127.0.0.1', resolve);});
  const address = http.address(); assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  let browser;
  try {
    browser = await openBrowserSession({url, pid: process.pid, project: root, owned: false, close: async () => {}}, join(root, 'artifacts'));
    const inspect = BrowserPlan.parse({pages: [{...plan.pages[0], assertions: [{...assertion, kind: 'inspect'}, assertion]}]});
    const before = await browser.run(inspect, 0, 'before', new AbortController().signal, 30);
    assert.match(before.find(record => record.action.startsWith('inspect #wordmark'))!.actual, /rgb\(12, 12, 12\)/); assert.ok(before.some(record => record.outcome === 'failed'));
    ink = 'white';
    const after = await browser.run(plan, 1, 'after', new AbortController().signal, 30); assert.ok(after.some(record => record.action.startsWith('style #wordmark') && record.outcome === 'passed'));
    const reduced = BrowserPlan.parse({pages: [{...plan.pages[0], reduced_motion: true, assertions: [{...assertion, property: 'animation-name', expected: 'none'}]}]});
    assert.ok((await browser.run(reduced, 1, 'after', new AbortController().signal, 30)).some(record => record.action.includes('animation-name') && record.outcome === 'passed'));
    const comparison = BrowserPlan.parse({pages:[{...plan.pages[0],actions:[{kind:'reveal',selector:'#reference',value:'',amount:0}],assertions:[
      {...assertion,selector:'main #reference',kind:'inspect'},
      {...assertion,selector:'#reference',kind:'visible',purpose:'readiness',property:'',expected:'true'},
      {...assertion,selector:'#banner',kind:'style_match',property:'background-image',expected:'#reference'},
    ]}]});
    const compared = await browser.run(comparison, 1, 'after', new AbortController().signal, 30);
    assert.ok(compared.some(record => record.outcome === 'blocked' && record.actual.includes('matched 0 elements')));
    assert.ok(compared.some(record => record.action.startsWith('style_match') && record.outcome === 'passed'));
    const map = JSON.parse(compared.find(record => record.action.startsWith('inspect page structure'))!.actual);
    assert.ok(map.targets.some((node: {selector:string}) => node.selector === '#reference'));
    const independent=BrowserPlan.parse({pages:[{...plan.pages[0],assertions:[
      {...assertion,purpose:'readiness',kind:'visible',selector:'#unready-reference',property:'',expected:'true'},
      {...assertion,kind:'visible',selector:'#wordmark',property:'',expected:'true'},
      {...assertion,criterion_ids:['AC-02'],selector:'#wordmark'},
    ]}]});
    const scoped=await browser.run(independent,2,'after',new AbortController().signal,30);
    assert.ok(scoped.some(record=>record.purpose==='readiness'&&record.outcome==='blocked'));
    assert.ok(scoped.some(record=>record.criterionIds.includes('AC-02')&&record.outcome==='passed'));


  } finally {await browser?.close(); http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve()));}
}));

test('real process discovery starts a dev fixture at its emitted port and cleans up only its own server', {skip: !process.env.MACHINA_BROWSER_TEST}, async () => fixture(async root => {
  await mkdir(join(root, 'node_modules', '.bin'), {recursive: true});
  const executable = join(root, 'node_modules', '.bin', 'vite');
  await writeFile(executable, `#!/usr/bin/env node
const http = require('node:http'); const server = http.createServer((req,res) => res.end('Machina fixture')); server.listen(0,'127.0.0.1',() => console.log('Local: http://127.0.0.1:' + server.address().port));
`);
  await chmod(executable, 0o755);
  await writeFile(join(root, 'package.json'), JSON.stringify({scripts: {dev: 'vite'}}));
  const server = await discoverProjectServer(root, {signal: new AbortController().signal, seconds: 15});
  try {
    assert.equal(server.owned, true); assert.notEqual(new URL(server.url).port, '3000');
    const reused = await discoverProjectServer(root, {signal: new AbortController().signal, seconds: 10});
    assert.equal(reused.owned, false); assert.equal(reused.url, server.url); await reused.close();
    assert.equal((await fetch(server.url)).status, 200);
  } finally {await server.close();}
  await assert.rejects(fetch(server.url));
}));

test('review summaries keep executable results across viewports ahead of 255 verbose inspections', () => {
  const results: BrowserObservation[] = Array.from({length:40}, (_, i) => ({...observation(1,'after','passed'),
    id:`check-${i}`, state:`state-${i%4}`, viewport:{width:i%2?390:1440,height:900}, reducedMotion:i%4>1,
    purpose:'acceptance', artifact:`browser/state-${i%4}.png`}));
  const inspections: BrowserObservation[] = Array.from({length:255}, (_, i) => ({...results[i%40],id:`inspect-${i}`,
    action:'inspect page structure',outcome:'observed',actual:'large CSS payload '.repeat(2000)}));
  const summary = JSON.parse(browserEvidenceSummary([...results,...inspections,observation(0,'before','failed')],1,'after'));
  assert.ok(JSON.stringify(summary).length <= 32_000);
  assert.equal(summary.observations.filter((r:BrowserObservation)=>r.outcome==='passed').length,40);
  assert.equal(summary.observations.some((r:BrowserObservation)=>r.stage==='before'),false);
  assert.deepEqual(new Set(browserImageEvidence([...results,...inspections]).slice(0,4).map(r=>`${r.viewport.width}/${r.reducedMotion}`)),
    new Set(['390/true','1440/true','390/false','1440/false']));
});

test('planning schema constrains eligible IDs and duplicate or wait-only plans add no evidence', () => {
  const schema = browserPlanSchema(['AC-01']) as any;
  assert.deepEqual(schema.properties.pages.items.properties.assertions.items.properties.criterion_ids.items.enum,['AC-01']);
  const waits = {...plan,pages:[{...plan.pages[0],actions:[{kind:'wait' as const,selector:'',value:'',amount:2000}],assertions:[assertion,assertion]}]};
  assert.equal(hasNewBrowserChecks(plan,waits),false);
  assert.equal(hasNewBrowserChecks(plan,{pages:[{...plan.pages[0],assertions:[{...assertion,kind:'attribute',property:'aria-label',expected:'Wordmark'}]}]}),true);
});

test('a new component is implemented before planning, and diagnosis reruns only two of eight states', async()=>fixture(async root=>{
  await writeFile(join(root,'unrelated.ts'),'UNRELATED_DIAGNOSTIC_SOURCE');
  const matrix=BrowserPlan.parse({pages:Array.from({length:8},(_,i)=>({...plan.pages[0],width:i%2?390:1440,reduced_motion:i%4>1,
    actions:[{kind:'scroll',selector:'',value:'',amount:i*100}], assertions:[{...assertion,purpose:'readiness',kind:'visible',selector:'#reference',property:'',expected:'true'},assertion]}))});
  let builders=0,plans=0,diagnoses=0,before=0,after=0;const selections:(number[]|undefined)[]=[];
  const report=await createApp('Create the new wordmark',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.role==='builder'){builders++;assert.equal(plans,0);assert.equal(before,1);return ok(submission);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;assert.equal(builders,1);return ok(matrix);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){
        diagnoses++;assert.doesNotMatch(request.prompt,/----- unrelated.ts /);assert.match(request.prompt,/index: 2/);assert.match(request.prompt,/index: 6/);
        assert.doesNotMatch(request.prompt,/index: 0/);
        return ok({supersedes:[],states:[2,6].map(page=>({page,selectors:[{from:'#reference',to:'#ready'}],actions:[],checks:[]}))});
      }
      return ok(request.prompt.includes('Current source bundle:')?review:contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested,round,stage,_signal,_seconds,selected)=>{
      if(stage==='before')before++;else after++;
      const discovery=requested.pages[0].assertions[0].kind==='inspect';
      if(!discovery){selections.push(selected);assert.equal(builders,1);}
      return requested.pages.flatMap((page,index)=>selected&&!selected.includes(index)?[]:page.assertions.map((item,n)=>({
        ...observation(round,stage,discovery?'observed':!selected&&[2,6].includes(index)?'blocked':'passed'),
        id:`${stage}-${after}-${index}-${n}`,purpose:item.purpose,viewport:{width:page.width,height:page.height},reducedMotion:page.reduced_motion,
        state:JSON.stringify([page.path,page.width,page.height,page.reduced_motion,page.actions]),
        checkKey:JSON.stringify(item),action:`${item.kind} ${item.selector} ${item.property}`,actual:'true',
      })));
    }}),
  });
  assert.equal(report.status,'agent_reviewed',report.reason);assert.equal(plans,1);assert.equal(diagnoses,1);
  assert.deepEqual(selections,[undefined,[2,6]]);
  assert.equal(report.browserEvidence?.filter(r=>r.stage==='after'&&!r.superseded&&r.outcome==='blocked').length,0);
  const capture=parse(await readFile(join(report.runDirectory,'browser-capture-4.yml'),'utf8'));
  assert.deepEqual(capture.selectedPages,[2,6]);assert.equal(capture.plan.pages.length,8);assert.equal(capture.records.length,4);
  assert.ok(report.usage?.calls.some(call=>call.purpose==='browser_diagnosis'));
}));

test('real Chromium retries original page indexes and waits once for repeated missing selectors', {skip: !process.env.MACHINA_BROWSER_TEST}, async()=>fixture(async root=>{
  const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<main><h1 id="wordmark">Fixture</h1></main>');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address() as {port:number};
  const session=await openBrowserSession({url:`http://127.0.0.1:${address.port}`,project:root,pid:process.pid,owned:false,close:async()=>{}},join(root,'captures'));
  try{
    const missing=Array.from({length:6},(_,i)=>({...assertion,selector:'#absent',kind:'rect',property:i%2?'width':'y',expected:'0'}));
    const requested=BrowserPlan.parse({pages:[390,1440].map(width=>({...plan.pages[0],width,assertions:missing}))});
    // Six waits would exhaust this deadline. One shared wait permits all six exact missing-target observations.
    const records=await session.run(requested,1,'after',new AbortController().signal,8,[1]);
    assert.equal(records.filter(r=>r.outcome==='blocked'&&r.actual.startsWith('Locator matched 0')).length,6);
    assert.ok(records.every(r=>r.viewport.width===1440));
    assert.ok(records.every(r=>r.artifact?.includes('-page-2-')));
  }finally{await session.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}));

test('invalid browser plans preserve the submission and end with a specific gap after one correction', async()=>fixture(async root=>{
  let builders=0,plans=0;
  const report=await createApp('Create a wordmark',settings,new AbortController().signal,()=>{}, {
    externalProject:root,agent:async request=>{
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok({pages:[{...plan.pages[0],assertions:[{...assertion,criterion_ids:['AC-99']}]}]});}
      return ok(request.prompt.includes('Current source bundle:')?review:contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested,round,stage)=>{
      assert.equal(requested.pages[0].assertions[0].kind,'inspect','invalid acceptance is never executed');
      return [{...observation(round,stage,'observed'),action:'inspect body'}];
    }}),
  });
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(builders,1);assert.equal(plans,2);
  assert.equal(report.selfReported?.status,'ready_for_review');assert.match(report.browserBlocker!,/Unknown browser criterion: AC-99/);
}));

test('post-edit hydration errors go directly to repair before paid planning or formal review', async()=>fixture(async root=>{
  let builders=0,plans=0,diagnoses=0,reviews=0;
  const report=await createApp('Create a healthy wordmark',settings,new AbortController().signal,()=>{}, {
    externalProject:root,
    agent:async request=>{
      if(request.role==='builder'){
        builders++;if(builders===2){assert.match(request.prompt,/Text content does not match server-rendered HTML/);assert.equal(plans,0);assert.equal(reviews,0);}
        await writeFile(join(root,'index.html'),builders===1?'broken hydration':'healthy wordmark');return ok(submission);
      }
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok(plan);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;throw new Error('An application error is not readiness diagnosis');}
      if(request.prompt.includes('Current source bundle:')){reviews++;return ok(review);}
      return ok(contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(requested,round,stage)=>{
      if(stage==='after'&&builders===1)return [{...observation(round,stage,'failed'),purpose:'acceptance',failureKind:'application',errorSignature:'hydration',action:'inspect application runtime',actual:'Text content does not match server-rendered HTML'}];
      const discovery=requested.pages[0].assertions[0].kind==='inspect';
      return [{...observation(round,stage,discovery?'observed':'passed'),action:discovery?'inspect page structure':'style #wordmark color'}];
    }}),
  });
  assert.equal(report.status,'agent_reviewed',report.reason);assert.equal(builders,2);assert.equal(plans,1);assert.equal(diagnoses,0);assert.equal(reviews,1);
  assert.equal(report.cycles_used,2);
  assert.match(await readFile(join(report.runDirectory,'verification-1.yml'),'utf8'),/Text content does not match server-rendered HTML/);
}));

test('an error already observed before implementation stays an explicit prerequisite rather than an attributed regression', async()=>fixture(async root=>{
  let builders=0,plans=0,diagnoses=0;
  const report=await createApp('Change the wordmark',settings,new AbortController().signal,()=>{}, {
    externalProject:root,agent:async request=>{
      if(request.role==='builder'){builders++;return ok(submission);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok(plan);}
      if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;return ok({states:[],supersedes:[]});}
      return ok(request.prompt.includes('Current source bundle:')?review:contract);
    },
    server:async()=>({url:'http://127.0.0.1:3017',project:root,owned:false,pid:123,close:async()=>{}}),
    browser:async()=>({close:async()=>{},run:async(_requested,round,stage)=>[{...observation(round,stage,stage==='after'?'failed':'observed'),failureKind:'application',errorSignature:'existing-error',action:'inspect application runtime',actual:'Existing unrelated runtime error'}]}),
  });
  assert.equal(report.status,'verification_needed',report.reason);assert.equal(builders,1);assert.equal(plans,0);assert.equal(diagnoses,0);
  assert.match(report.verificationNeeded![0].evidence,/also observed before implementation/);
}));

test('real Chromium distinguishes idle portals, hydration exceptions, error overlays and server failures', {skip:!process.env.MACHINA_BROWSER_TEST}, async()=>fixture(async root=>{
  let html='<main id="wordmark" style="color:white">Healthy</main><nextjs-portal></nextjs-portal><script>const p=document.querySelector("nextjs-portal");const root=p.attachShadow({mode:"open"});const hidden=document.createElement("div");hidden.setAttribute("data-nextjs-dialog-overlay","");hidden.style.display="none";hidden.textContent="Old hidden error";root.append(hidden);console.error("Nonfatal fixture diagnostic")</script>';let status=200;
  const server=createServer((_req,res)=>{res.statusCode=status;res.setHeader('Content-Type','text/html');res.end(html);});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address() as {port:number};const artifacts=join(root,'runtime-captures');
  const session=await openBrowserSession({url:`http://127.0.0.1:${address.port}`,project:root,pid:process.pid,owned:false,close:async()=>{}},artifacts);
  const requested=BrowserPlan.parse({pages:[390,1440].map(width=>({...plan.pages[0],width}))});
  try{
    const healthy=await session.run(requested,1,'after',new AbortController().signal,15);
    assert.equal(healthy.filter(r=>r.outcome==='passed').length,2);assert.equal(healthy.some(r=>r.failureKind==='application'),false);
    html='<main id="wordmark">Broken</main><script>setTimeout(()=>{throw new Error("Text content does not match server-rendered HTML: encoded style text")},10)</script>';
    const hydration=await session.run(requested,2,'after',new AbortController().signal,15);
    assert.equal(hydration.length,1,'one route defect replaces the entire cascade');assert.equal(hydration[0].outcome,'failed');
    assert.equal(hydration[0].failureKind,'application');assert.match(hydration[0].actual,/encoded style text/);assert.ok(hydration[0].errorSignature);
    assert.ok(hydration[0].artifact);assert.ok((await readFile(join(root,'runtime-captures',hydration[0].artifact!.split('/').at(-1)!))).length>0);
    html='<main id="wordmark">Broken</main><script>const p=document.createElement("nextjs-portal");document.body.append(p);p.attachShadow({mode:"open"}).innerHTML="<div data-nextjs-dialog-overlay style=\\"position:fixed;inset:0;display:block\\">Compilation failed: unknown component</div>"</script>';
    const overlay=await session.run(requested,3,'after',new AbortController().signal,15);
    assert.equal(overlay.length,1);assert.equal(overlay[0].failureKind,'application');assert.match(overlay[0].actual,/Compilation failed/);
    html='<main id="wordmark">Ready</main><button id="trigger">Trigger</button><script>document.getElementById("trigger").addEventListener("click",()=>{throw new Error("Action runtime defect")})</script>';
    const actionPlan=BrowserPlan.parse({pages:[{...plan.pages[0],actions:[{kind:'click',selector:'#trigger',value:'',amount:0}]}]});
    const actionError=await session.run(actionPlan,3,'after',new AbortController().signal,15);
    assert.equal(actionError.length,1);assert.equal(actionError[0].failureKind,'application');assert.match(actionError[0].actual,/Action runtime defect/);
    status=500;html='<h1>Compilation failed</h1>';
    const compilation=await session.run(requested,4,'after',new AbortController().signal,15);
    assert.equal(compilation.length,1);assert.equal(compilation[0].outcome,'failed');assert.match(compilation[0].actual,/HTTP 500/);
    status=200;html='<main id="wordmark" style="color:white">Healthy</main>';
    let builders=0,plans=0,diagnoses=0;
    const result=await createApp('Create the healthy wordmark',settings,new AbortController().signal,()=>{}, {
      externalProject:root,
      server:async()=>({url:`http://127.0.0.1:${address.port}`,project:root,pid:process.pid,owned:false,close:async()=>{}}),
      agent:async request=>{
        if(request.role==='builder'){
          builders++;
          if(builders===2){assert.equal(plans,0);assert.match(request.prompt,/Text content does not match server-rendered HTML/);assert.ok(request.images?.length);}
          html=builders===1?'<main id="wordmark">Broken</main><script>setTimeout(()=>{throw new Error("Text content does not match server-rendered HTML")},10)</script>':'<main id="wordmark" style="color:white">Healthy</main>';
          await writeFile(join(root,'index.html'),html);return ok(submission);
        }
        if(request.schema.properties&&typeof request.schema.properties==='object'&&'pages'in request.schema.properties){plans++;return ok(plan);}
        if(request.schema.properties&&typeof request.schema.properties==='object'&&'states'in request.schema.properties){diagnoses++;throw new Error('Hydration errors must bypass readiness diagnosis');}
        return ok(request.prompt.includes('Current source bundle:')?review:contract);
      },
    });
    assert.equal(result.status,'agent_reviewed',result.reason);assert.equal(builders,2);assert.equal(plans,1);assert.equal(diagnoses,0);
  }finally{await session.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}));
