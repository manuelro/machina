import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openChat} from '../src/factory/chat.js';
import type {AgentFn} from '../src/factory/controller.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {render, renderToString} from 'ink';
import {stripVTControlCharacters} from 'node:util';
import {FactoryApp, OperatorSession, type Services} from '../src/cli/ui/app.js';
import {Choices} from '../src/cli/ui/choices.js';
import {terminalText} from '../src/cli/ui/terminal_text.js';
import {nodeSupported} from '../src/cli/readiness.js';
import {Settings} from '../src/factory/settings.js';
import type {Readiness} from '../src/cli/readiness.js';
import type {RunReport} from '../src/factory/controller.js';
import type {RunEstimate} from '../src/factory/estimate.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles:3, questions:2, agent_seconds:600, run_seconds:2700, check_seconds:300, allowance_usd:5, minimum_call_usd:.25}});
const ready: Readiness = {ready:true, settings, runtime:'claude', checks:[{name:'Runtime',state:'ready',detail:'local login'}]};
const estimate: RunEstimate = {low:90, typical:140, high:420, samples:0, basis:'seeded defaults (no comparable prior runs yet)'};
const preview = {overview:{summary:'A static client-side app.',stack:['TypeScript','Vite'],reuses_existing_assets:false,assets_note:'greenfield build'},criteria:[{id:'AC-01',description:'add'},{id:'AC-02',description:'reject empty'}],assumptions:['local date']};
const report: RunReport = {status:'agent_reviewed',reason:'Accepted agent review with all criteria met and a passing build',runDirectory:'/runs/one',transcript:'/runs/one/transcript.md',report:'/runs/one/report.yml',build:'/runs/one/check-1/dist',reviewedSource:'/runs/one/source-1',latestWorkspace:'/runs/one/workspace',review:{status:'accepted',criteria:[{id:'AC-01',verdict:'met',evidence:'present'}],issues:[]},selfReported:null,buildPassed:true,cost_usd:.02,known_cost_usd:.02,unknown_cost_calls:0,agent_calls:3,agent_call_limit:11,cycles_used:1,cycles_limit:3,questions_used:0,questions_limit:2,elapsed_seconds:1,gaps:['Functional behavior unverified']};
const pause = (ms = 80) => new Promise(done => setTimeout(done, ms));
class Input extends PassThrough {
  isTTY = true; isRaw = false;
  setRawMode(raw: boolean) {this.isRaw=raw; return this;}
  ref() {return this;} unref() {return this;}
}
async function mounted(backend: Partial<Services>, run: (ui: {write: (input: string) => Promise<void>; choose: (label: string) => Promise<void>; output: () => string; clear: () => void; exits: number[]; session: OperatorSession}) => Promise<void>, initialReport?: RunReport) {
  const full: Services = {readiness: async () => ready, create: async () => report, estimate: async () => estimate, ...backend};
  const input = new Input(); const output = new PassThrough();
  Object.assign(output, {isTTY:true, columns:100, rows:35});
  let text = ''; output.on('data', data => {text += data.toString();});
  const exits: number[] = []; const session = new OperatorSession();
  const app = render(<FactoryApp session={session} backend={full} initialReport={initialReport} noColor onExit={code => {exits.push(code);}}/>,
    {stdin:input as unknown as NodeJS.ReadStream,stdout:output as unknown as NodeJS.WriteStream,stderr:output as unknown as NodeJS.WriteStream,exitOnCtrlC:false,patchConsole:false});
  try {
    await pause();
    const choose = async (label: string) => {
      for (let i = 0; i < 20; i++) {
        const frame = stripVTControlCharacters(text).split('Software Factory · Machina').at(-1)!;
        const selected = [...frame.matchAll(/^\s*❯ ([^\r\n]+)/gm)].at(-1)?.[1].trim();
        if (selected === label) {input.write('\r'); await pause(); return;}
        input.write('\x1b[B'); await pause();
      }
      assert.fail(`Choice not found: ${label}`);
    };
    await run({choose, write:async value => {input.write(value); await pause();},output:()=>stripVTControlCharacters(text),clear:()=>{text='';},exits,session});
  } finally {await session.close(); app.unmount(); app.cleanup(); input.destroy(); output.destroy();}
}

test('copied terminal text and bounded choices preserve safe content', () => {
  assert.equal(terminalText('\x1b[31mHello\x1b[0m\x00\nworld'), 'Hello\nworld');
  const choices = Array.from({length:20},(_,i)=>({id:String(i),label:`app-${i}`}));
  const text = stripVTControlCharacters(renderToString(<Choices choices={choices} selected={15} noColor/>,{columns:80}));
  assert.match(text,/❯ app-15/); assert.match(text,/↑ \d+ more/); assert.match(text,/↓ \d+ more/); assert.doesNotMatch(text,/app-0\b/);
  assert.equal(nodeSupported('24.24.0'),true); assert.equal(nodeSupported('20.18.0'),false); assert.equal(nodeSupported('25.0.0'),false);
});

test('blocked readiness keeps Recheck available and makes no create call', async () => {
  let checks=0; let calls=0;
  const backend: Partial<Services> = {readiness:async () => ++checks === 1 ? {ready:false,checks:[{name:'runtime',state:'blocked',detail:'login needed'}]} : ready,
    create:async () => {calls++; return report;}};
  await mounted(backend, async ui => {
    assert.match(ui.output(),/New app \(unavailable\)/);
    await ui.write('\r'); // default selection: Recheck readiness
    assert.match(ui.output(),/Ready/); assert.equal(checks,2); assert.equal(calls,0);
  });
});

test('empty request and Escape never create a run; Ctrl-C requests 130', async () => {
  let calls=0;
  await mounted({readiness:async()=>ready,create:async()=>{calls++;return report;}}, async ui => {
    await ui.write('\r'); assert.match(ui.output(),/Describe the app/);
    await ui.write('\r'); assert.match(ui.output(),/Describe an app before submitting/);
    await ui.write('\x1b'); assert.match(ui.output(),/Recheck readiness/); assert.equal(calls,0);
    await ui.write('\x03'); assert.deepEqual(ui.exits,[130]);
  });
});

test('the contract gate previews an estimate, then Proceed builds and a second app starts fresh', async () => {
  const requests: string[]=[]; let built=0; let finish: (()=>void)|undefined;
  // The run makes the contract call, then pauses at the gate for the operator.
  const backend: Partial<Services> = {readiness:async()=>ready,create:async(request,_settings,signal,emit,deps)=>{
    requests.push(request);
    const go = await deps!.confirm!(preview);
    if (!go) return {...report,status:'interrupted',runDirectory:`/runs/${requests.length}`};
    built++; emit({message:'Builder: implementing — cycle 1/3'});
    // Also released on abort, so a failed assertion cannot hang the suite.
    await new Promise<void>(done=>{finish=done; signal.addEventListener('abort',()=>done());}); return {...report,runDirectory:`/runs/${requests.length}`};
  }};
  await mounted(backend, async ui => {
    await ui.write('\r'); await ui.write('first app'); await ui.write('\r');
    // Gate: contract call happened, estimate shown, builder not yet run.
    assert.match(ui.output(),/Ready to build: is this what you meant\?/); assert.match(ui.output(),/no past runs to go by; roughly 2 min, up to 7 min\s+Limits\s+\$5\.00 in total · 3 rounds · Claude/);
    assert.deepEqual(requests,['first app']); assert.equal(built,0);
    await ui.write('\r'); // Proceed
    assert.match(ui.output(),/Ctrl\+C cancels · press again to force exit/); assert.equal(built,1);
    finish!(); await pause(); assert.match(ui.output(),/App creation complete/); assert.doesNotMatch(ui.output().split('Software Factory · Machina').at(-1)!, /Transcript:/);
    await ui.choose('New app'); ui.clear(); await ui.write('second app'); await ui.write('\r');
    assert.match(ui.output(),/Ready to build: is this what you meant\?/); await ui.write('\r'); // Proceed second app
    assert.deepEqual(requests,['first app','second app']); finish!(); await pause();
  });
});

test('Esc at the gate edits the request, and an unchanged request keeps the same contract', async () => {
  let built=0; const contracts: string[]=[]; const replaced: (string|undefined)[]=[];
  const backend: Partial<Services> = {readiness:async()=>ready,create:async(request,_settings,_signal,emit,deps)=>{
    contracts.push(request); replaced.push(deps!.previousContract);
    const go = await deps!.confirm!(preview);
    if (!go) return {...report,status:'interrupted'};
    built++; emit({message:'building'}); return report;
  }};
  await mounted(backend, async ui => {
    await ui.write('\r'); await ui.write('keep editing'); await ui.write('\r');
    assert.match(ui.output(),/Ready to build: is this what you meant\?/);
    await ui.write('\x1b[B'); assert.match(ui.output(),/❯ Talk it through/); await ui.write('\x1b'); // Esc edits the text
    await pause(); assert.match(ui.output(),/Describe the app/); assert.match(lastFrame(ui.output()),/keep editing[\s\S]*Your contract is kept/); assert.equal(built,0);
    await ui.write('\r'); assert.match(lastFrame(ui.output()),/Ready to build/); assert.deepEqual(contracts,['keep editing']);
    await ui.write('\x1b'); await ui.write(' more'); await ui.write('\r'); await pause();
    assert.deepEqual(contracts,['keep editing','keep editing more']); assert.equal(replaced[0],undefined); assert.match(replaced[1]!,/reject empty/); assert.match(lastFrame(ui.output()),/Ready to build/);
  });
});

test('Ctrl-C cancels an active run to the result, then backs out menu-by-menu and exits at the top', async () => {
  const backend: Partial<Services> = {readiness:async()=>ready,create:async(_r,_s,signal,emit)=>{
    emit({message:'Builder: implementing — cycle 1/3'});
    await new Promise<void>(res=>signal.addEventListener('abort',()=>res()));
    return {...report,status:'interrupted',reason:'Runtime call cancelled'};
  }};
  await mounted(backend, async ui => {
    await ui.write('\r'); await ui.write('cancel me'); await ui.write('\r');
    assert.match(ui.output(),/Ctrl\+C cancels · press again to force exit/);
    await ui.write('\x03'); await pause(); // cancel the run, stay in the session
    assert.match(ui.output(),/App creation cancelled/); assert.deepEqual(ui.exits,[]);
    await ui.write('\x03'); assert.match(ui.output(),/Ready/); assert.deepEqual(ui.exits,[]); // result → menu
    await ui.write('\x03'); assert.deepEqual(ui.exits,[130]); // top menu → exit
  });
});

test('a second Ctrl-C force-exits when a cancel is already in progress', async () => {
  // A slow-to-cancel run: still in-flight when the second Ctrl-C arrives, but it
  // does eventually release on abort so session teardown stays clean.
  const backend: Partial<Services> = {readiness:async()=>ready,create:async(_r,_s,signal,emit)=>{
    emit({message:'Builder: implementing — cycle 1/3'});
    await new Promise<void>(res=>signal.addEventListener('abort',()=>setTimeout(res,500)));
    return {...report,status:'interrupted'};
  }};
  await mounted(backend, async ui => {
    await ui.write('\r'); await ui.write('stuck app'); await ui.write('\r');
    assert.match(ui.output(),/Ctrl\+C cancels · press again to force exit/);
    await ui.write('\x03'); assert.deepEqual(ui.exits,[]); // first press requests cancel
    await ui.write('\x03'); assert.deepEqual(ui.exits,[130]); // second press force-exits
  });
});

test('changed prerequisite preserves the submitted draft and prevents a paid run', async () => {
  let checks=0; let calls=0;
  await mounted({readiness:async()=>++checks===1?ready:{ready:false,checks:[]},create:async()=>{calls++;return report;}},async ui=>{
    await ui.write('\r'); await ui.write('keep this draft'); await ui.write('\r');
    assert.match(ui.output(),/draft is preserved/); assert.match(ui.output(),/keep this draft/); assert.equal(calls,0);
  });
});

test('operator selects a runtime in the menu, which re-probes and runs that provider', async () => {
  const selections: (string | undefined)[] = []; let used: string | undefined;
  const backend: Partial<Services> = {
    readiness: async (_s, _c, selected) => {selections.push(selected); return {...ready, runtime: selected ?? 'claude'};},
    create: async (_r, settings, _sig, _e, deps) => {used = settings.runtime; await deps!.confirm!(preview); return report;},
  };
  await mounted(backend, async ui => {
    assert.match(ui.output(), /Switch runtime \(→ codex\)/); // default runtime is claude
    await ui.write('\x1b[B\x1b[B'); assert.match(ui.output(), /❯ Switch runtime \(→ codex\)/);
    await ui.write('\r'); // switch to codex, re-probing
    assert.match(ui.output(), /Switch runtime \(→ claude\)/); // now codex is active
    assert.equal(selections[0], undefined); assert.equal(selections[1], 'codex');
    await ui.write('\r'); await ui.write('a habit tracker'); await ui.write('\r'); await ui.write('\r'); // New app → describe → gate → Proceed
    assert.equal(used, 'codex'); // the run uses the selected provider, not settings.yml's default
  });
});

test('operator session waits for cancellation cleanup before closing', async () => {
  const session=new OperatorSession(); let cleaned=false;
  const work=session.perform(signal=>new Promise<void>(done=>signal.addEventListener('abort',()=>{setTimeout(()=>{cleaned=true;done();},30);})));
  await session.close(); await work; assert.equal(cleaned,true);
  await assert.rejects(session.perform(async()=>undefined),/closing/);
});

test('cleanup failure stays visible after a handled operation error', async () => {
  const session = new OperatorSession();
  await assert.rejects(session.perform(async () => {throw new Error('Cleanup failed: tracked child remains alive');}), /Cleanup failed/);
  await assert.rejects(session.perform(async () => undefined), /Cleanup failed/);
  await assert.rejects(session.close(), /Cleanup failed/);
});


test('saved result opens without readiness, previews its build, and stops the preview on Back', async () => {
  let checks = 0; let creates = 0; let closed = 0; const opened: string[] = [];
  await mounted({readiness: async () => {checks++; return ready;}, create: async () => {creates++; return report;},
    preview: async dist => {assert.equal(dist, report.build); return {url: 'http://127.0.0.1:45678', close: async () => {closed++;}};},
    open: url => {opened.push(url);}}, async ui => {
    assert.match(ui.output(), /App creation complete/); assert.doesNotMatch(ui.output(), /Reviewed source:/);
    assert.equal(checks, 0); assert.equal(creates, 0);
    await ui.write('\r'); // preview is selected for an inspected run
    assert.match(ui.output(), /Local app: http:\/\/127.0.0.1:45678/);
    assert.equal(opened.length, 1);
    await ui.write('\r'); assert.equal(opened.length, 2); // reopen, reuse server
    await ui.choose('Back to menu');
    assert.equal(closed, 1); assert.equal(checks, 1); assert.equal(creates, 0);
  }, report);
});

test('leaving while a preview starts closes the late server; session exit awaits preview cleanup', async () => {
  let finish: ((preview: {url: string; close: () => Promise<void>}) => void) | undefined;
  let closed = 0;
  await mounted({preview: () => new Promise(resolve => {finish = resolve;}), open: () => {assert.fail('late preview opened');}}, async ui => {
    await ui.write('\r'); await ui.write('\x03');
    finish!({url: 'http://127.0.0.1:45678', close: async () => {closed++;}});
    await pause(); assert.equal(closed, 1); assert.doesNotMatch(ui.output(), /Local app:/);
  }, report);
  await mounted({preview: async () => ({url: 'http://127.0.0.1:45678', close: async () => {await pause(); closed++;}}), open: () => {}}, async ui => {
    await ui.write('\r'); await ui.session.close(); assert.equal(closed, 2);
  }, report);
});

test('preview errors keep the saved result available for retry', async () => {
  await mounted({preview: async () => {throw new Error('Saved build is missing');}}, async ui => {
    await ui.write('\r'); assert.match(ui.output(), /Preview error: Saved build is missing/);
    assert.match(ui.output(), /App creation complete/); assert.match(ui.output(), /Preview app in browser/);
  }, report);
});

test('Improve this app rechecks readiness and passes existing source through the same confirmation gate', async () => {
  const bases: unknown[] = []; let confirmations = 0;
  await mounted({create: async (_request, _settings, _signal, _emit, deps) => {
    bases.push(deps?.baseApp); await deps!.confirm!({...preview, overview: {...preview.overview, reuses_existing_assets: true, assets_note: 'reuse existing assets'}});
    confirmations++; return {...report, baseApp: deps?.baseApp};
  }}, async ui => {
    await ui.write('\x1b[B\r'); // Preview -> Improve this app
    assert.match(ui.output(), /Describe the improvements/); assert.match(ui.output(), /Existing source and assets: \/runs\/one\/source-1/);
    await ui.write('Improve layout'); await ui.write('\r'); assert.match(ui.output(), /Ready to change .+: is this what you meant\?/);
    await ui.write('\r'); assert.equal(confirmations, 1);
    assert.deepEqual(bases, [{runDirectory: report.runDirectory, source: report.reviewedSource}]);
    assert.match(ui.output(), /Update complete/);
    assert.doesNotMatch(ui.output().split('Software Factory · Machina').at(-1)!, /New app/);
    await ui.choose('Back to menu');
    await ui.write('\r'); // New app resets existing-app context
    await ui.write('A fresh app'); await ui.write('\r'); await ui.write('\r');
    assert.equal(bases[1], undefined);
  }, report);
});


test('npm start menu opens saved apps and their result without requiring inspect arguments', async () => {
  let creates = 0;
  await mounted({listRuns: async () => [{file: '/runs/one/report.yml', modified: 1, name: 'Login Popup', projectDirectory: '/runs/one', versions: 1}], loadRun: async file => {assert.equal(file, '/runs/one/report.yml'); return report;},
    create: async () => {creates++; return report;}}, async ui => {
    assert.match(ui.output(), /Saved apps/); assert.match(ui.output(), /Preview servers/);
    await ui.write('\x1b[B\x1b[B\x1b[B\x1b[B\r');
    assert.match(ui.output(), /❯ Login Popup/); await ui.write('\r');
    assert.match(ui.output(), /App creation complete/); assert.match(ui.output(), /Improve this app/); assert.equal(creates, 0);
  });
});

test('preview server menu stops a selected server and all remaining servers', async () => {
  let servers = [45678, 45679]; const stopped: (number | 'all')[] = [];
  await mounted({listPreviews: async () => servers.map(port => ({id: String(port), port, root: '/runs/one/check-1/dist', pid: 1,
    started: '2026-12-16', url: `http://127.0.0.1:${port}`, reachable: true})),
    stopPreviews: async target => {stopped.push(target); const ports = servers.filter(port => target === 'all' || target === port);
      servers = servers.filter(port => !ports.includes(port)); return {stopped: ports, errors: []};}}, async ui => {
    await ui.write('\x1b[A\r'); // wrap from New app to Preview servers
    assert.match(ui.output(), /Stop preview at port 45678/); await ui.write('\r');
    assert.deepEqual(stopped, [45678]); assert.match(ui.output(), /Stopped 1 preview server/);
    await ui.write('\x1b[B\r'); // Stop all remaining
    assert.deepEqual(stopped, [45678, 'all']); assert.match(ui.output(), /No running preview servers/);
  });
});

test('an externally stopped preview updates its owning result screen', async () => {
  let closed!: () => void;
  const closure = new Promise<void>(resolve => {closed = resolve;});
  await mounted({preview: async () => ({url: 'http://127.0.0.1:45678', close: async () => {}, closed: closure}), open: () => {}}, async ui => {
    await ui.write('\r'); assert.match(ui.output(), /Local app:/);
    ui.clear(); closed(); await pause();
    assert.doesNotMatch(ui.output(), /Local app:/); assert.match(ui.output(), /Preview app in browser/);
  }, report);
});

test('existing-app plan pages show affected modules and preservation before Proceed starts implementation', async () => {
  const changePlan = {summary: 'Improve the login layout.', steps: ['Adjust form layout', 'Check keyboard navigation'],
    changes: [{title: '', module: 'Login form', paths: ['src/LoginDialog.tsx'], action: 'modify' as const, description: 'Group the existing fields'},
      {title: 'Adjusts spacing', module: 'Styling', paths: ['src/styles.css'], action: 'modify' as const, description: 'Update responsive spacing'}],
    preserved: ['Keep existing validation and branding'], validation: ['Run npm run build', 'Check narrow-screen layout'], risks: ['Verify focus order after regrouping fields']};
  let built = 0;
  await mounted({create: async (_request, _settings, _signal, _events, deps) => {
    const proceed = await deps!.confirm!({...preview, changePlan});
    if (proceed) built++;
    return report;
  }}, async ui => {
    await ui.write('\x1b[B\r'); await ui.write('Improve login layout'); await ui.write('\r');
    assert.match(ui.output(), /Ready to change .+: is this what you meant\?/); assert.match(ui.output(), /It must keep[\s\S]*•\s+Keep existing validation and branding/);
    assert.equal(built, 0);
    assert.match(ui.output(), /Worth knowing\s+!\s+Verify focus order/);
    await ui.write('\x1b[C'); assert.match(ui.output(), /\[ Change plan \]/); assert.match(ui.output(), /0 new · 2 changed · 0 removed/);
    assert.match(ui.output(), /~ src\/LoginDialog.tsx\s+Group the existing fields/); assert.match(ui.output(), /~ src\/styles.css\s+Adjusts spacing/);
    assert.match(ui.output(), /Won't change\s+•\s+Keep existing validation and branding/); assert.equal(built, 0);
    await ui.write('\x1b'); assert.match(ui.output(), /Describe the improvements/); assert.equal(built, 0);
    await ui.write('\r'); assert.match(ui.output(), /Ready to change .+: is this what you meant\?/); await ui.write('\r'); assert.equal(built, 1);
  }, report);
});

test('opening a saved app shows its overview, current parts and historical plan before artifacts', async () => {
  const plan = {summary: 'Prior layout work.', steps: ['Update layout'],
    changes: [{title: '', module: 'Login form', paths: ['src/LoginDialog.tsx'], action: 'modify' as const, description: 'Adjust spacing'}],
    preserved: ['Validation'], validation: ['Run npm run build'], risks: []};
  await mounted({listRuns: async () => [{file: report.report, modified: 1, name: 'Login Popup', projectDirectory: report.runDirectory, versions: 1}], loadRun: async () => report,
    project: async () => ({summary: 'A login app.', stack: ['React', 'Vite'], modules: ['src/LoginDialog.tsx', 'src/styles.css'],
      source: report.reviewedSource!, note: '', plan})}, async ui => {
    await ui.write('\x1b[B\x1b[B\x1b[B\x1b[B\r'); await ui.write('\r');
    assert.match(ui.output(), /Project overview/); assert.match(ui.output(), /A login app/);
    assert.doesNotMatch(ui.output().split('Project overview').at(-1)!, /New app/);
    assert.match(ui.output(), /Current source areas/); assert.match(ui.output(), /src\/LoginDialog.tsx/);
    assert.match(ui.output(), /Last planned changes/);
    assert.match(ui.output(), /review a new plan before implementation/);
    assert.match(ui.output(), /~ src\/LoginDialog.tsx\s+Adjust spacing/);
    // Preview selected at index 2; two down arrows select View details.
    await ui.choose('View details'); assert.match(ui.output(), /\[ What happened \]/);
  });
});

test('blocked updates show the checked snapshot clearly and keep preview alive while browsing details', async () => {
  const blocked: RunReport = {...report, status: 'blocked', workspaceMatchesBuild: false,
    reason: 'Builder blocked: Browser checks could not run under the available execution permissions.',
    baseApp: {runDirectory: '/runs/original', source: '/runs/original/workspace'}, review: {...report.review!, status: 'revise'}};
  let closed = 0;
  await mounted({preview: async () => ({url: 'http://127.0.0.1:45678', close: async () => {closed++;}}), open: () => {}}, async ui => {
    assert.match(ui.output(), /Update incomplete/); assert.match(ui.output(), /Preview last checked build/);
    assert.doesNotMatch(ui.output(), /New app|Transcript:|Cost:/);
    await ui.choose('Preview last checked build'); assert.match(ui.output(), /Local app:/);
    await ui.choose('View details'); assert.match(ui.output(), /\[ What happened \]/);
    await ui.write('\x1b[D'); assert.match(ui.output(), /\[ Files \]/); assert.match(ui.output(), /transcript\.md/);
    await ui.write('\x1b'); assert.equal(closed, 0); assert.match(ui.output().split('Software Factory · Machina').at(-1)!, /Update incomplete/);
    await ui.choose('Stop preview server'); assert.equal(closed, 1);
  }, blocked);
});

test('verification-needed results lead to pending checks without starting another implementation', async () => {
  const pending: RunReport = {...report, status: 'verification_needed', workspaceMatchesBuild: true,
    reason: 'Build passed; browser evidence needed', baseApp: {runDirectory: '/runs/original', source: '/runs/original/workspace'},
    review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', evidence: 'Browser check unavailable'}], issues: []},
    verificationNeeded: [{id: 'AC-01', description: 'Verify inline error focus in the browser', evidence: 'Browser check unavailable'}]};
  let created = 0;
  await mounted({create: async () => {created++; return pending;}}, async ui => {
    assert.match(ui.output(), /Build ready · verification pending/);
    await ui.choose('View pending checks');
    assert.match(ui.output(), /\[ Criteria \]/); assert.match(ui.output(), /Verify inline error focus/);
    assert.equal(created, 0);
  }, pending);
});

const briefReply = (message: string, build = 'Habit tracker') => ({message, brief: {build, must: [{number: 1, text: 'Weekly goals'}], keep: [], leave_out: ['Reminders'], open: []}});
const chatWith = (agent: AgentFn): Services['chat'] => options => openChat({...options, agent});
const agentReply = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .02, usage: {}, reason: null, artifacts: '', elapsed_seconds: 1});
const inRuns = async (run: () => Promise<void>) => {
  const runs = await mkdtemp(join(tmpdir(), 'machina-chat-ui-')); process.env.FACTORY_RUNS_DIR = runs;
  try {await run();} finally {delete process.env.FACTORY_RUNS_DIR; await rm(runs, {recursive: true, force: true});}
};
const lastFrame = (output: string) => output.split('Software Factory · Machina').at(-1)!;

test('Tab turns a request into a chat, and Write the contract turns the agreed brief into the contract request', () => inRuns(async () => {
  const requests: string[] = []; let record: unknown; const said: string[] = [];
  await mounted({chat: chatWith(async request => {said.push(request.prompt); return agentReply(briefReply(`Reply ${said.length}`));}),
    create: async (request, _settings, _signal, _emit, deps) => {requests.push(request); record = deps?.chat; return report;}}, async ui => {
    await ui.write('\r'); assert.match(ui.output(), /Press Tab to talk it through first/);
    await ui.write('habits'); await ui.write('\t');
    assert.match(ui.output(), /You\s+habits\s+Machina\s+Reply 1/); assert.match(ui.output(), /Leave out[\s\S]*Reminders/); assert.match(ui.output(), /1 of 10 messages · \$0\.02/);
    await ui.write('weekly too'); await ui.write('\x1b[B'); assert.match(ui.output(), /❯ Write the contract/); await ui.write('\r'); assert.match(ui.output(), /Send or clear your message first/); assert.deepEqual(requests, []);
    await ui.write('\r'); await ui.write('and more'); await ui.write('\r');
    assert.match(said[2], /Operator: weekly too/); assert.match(said[2], /Operator's new message:\nand more/);
    assert.match(ui.output(), /You\s+and more\s+Machina\s+Reply 3/);
    await ui.write('\r'); assert.deepEqual(requests, []); assert.doesNotMatch(lastFrame(ui.output()), /Error/); // an empty field only moves to the options
    await ui.write('\r'); await pause();
    assert.deepEqual(requests, ['Habit tracker\n\nIt must:\n- Weekly goals\n\nLeave out:\n- Reminders']);
    assert.equal((record as {exchanges: unknown[]}).exchanges.length, 3); assert.match(ui.output(), /App creation complete/);
  });
}));

test('cancelling or failing a message keeps the text and the conversation', () => inRuns(async () => {
  let calls = 0;
  await mounted({chat: chatWith(async (_request, options) => {
    if (++calls === 1) return new Promise((_, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
    if (calls === 2) return {...agentReply(null), status: 'error', reason: 'Runtime broke'};
    return agentReply(briefReply('Works now'));
  })}, async ui => {
    await ui.write('\r'); await ui.write('\t'); assert.match(ui.output(), /A rough idea is enough/);
    assert.doesNotMatch(lastFrame(ui.output()), /Write the contract/);
    await ui.write('my idea'); await ui.write('\r'); assert.match(ui.output(), /thinking…/);
    await ui.write('\x03'); assert.match(ui.output(), /Message cancelled/); assert.match(lastFrame(ui.output()), /my idea/); assert.deepEqual(ui.exits, []);
    await ui.write('\r'); assert.match(ui.output(), /Error: Runtime broke/); assert.match(lastFrame(ui.output()), /cost|my idea/);
    await ui.write('\r'); assert.match(ui.output(), /Works now/);
    await ui.write('\x1b'); assert.match(lastFrame(ui.output()), /Describe the app you want to build/);
    await ui.write('\t'); assert.match(lastFrame(ui.output()), /Works now/); // leaving does not lose it
  });
}));

test('talking about a contract keeps it, and only a changed brief replaces it', () => inRuns(async () => {
  const start = {build: 'A static client-side app.', must: [{number: 1, text: 'add'}, {number: 2, text: 'reject empty'}], keep: [], leave_out: [], open: []};
  const replies = [{message: 'Nothing changes', brief: start}, {message: 'Removed it', brief: {...start, must: start.must.slice(0, 1)}}];
  const calls = () => 2 - replies.length; const requests: string[] = []; const replaced: (string | undefined)[] = []; const approvals: unknown[] = [];
  await mounted({chat: chatWith(async () => agentReply(replies.shift())),
    create: async (request, _settings, _signal, _emit, deps) => {requests.push(request); replaced.push(deps!.previousContract); const go = await deps!.confirm!({...preview, spent: {known_usd: .1, unknown_calls: 0}}); approvals.push(go); return go ? report : {...report, status: 'interrupted'};}}, async ui => {
    await ui.write('\r'); await ui.write('an app'); await ui.write('\r'); await ui.choose('Talk it through');
    assert.match(lastFrame(ui.output()), /same as the contract/); assert.match(lastFrame(ui.output()), /1\s+add\s+2\s+reject empty/); assert.equal(calls(), 0);
    await ui.write('is it fine?'); await ui.write('\r'); assert.match(lastFrame(ui.output()), /nothing changed, no cost/); assert.doesNotMatch(lastFrame(ui.output()), /Update the contract/);
    await ui.write('\r'); await ui.write('\r'); await pause(); // empty Enter, then Back to the contract
    assert.match(lastFrame(ui.output()), /Ready to build/); assert.match(lastFrame(ui.output()), /\$0\.12 to talk and write/); assert.deepEqual(requests, ['an app']); assert.deepEqual(approvals, []);
    await ui.choose('Talk it through'); await ui.write('drop 2'); await ui.write('\r'); assert.match(lastFrame(ui.output()), /1 change since the contract/); assert.match(lastFrame(ui.output()), /- +2\s+reject empty/);
    await ui.write('\r'); await ui.write('\r'); await pause();
    assert.equal(requests.length, 2); assert.match(requests[1], /It must:\n- add$/); assert.match(replaced[1]!, /reject empty/); assert.deepEqual(approvals, [false]);
    await ui.write('\r'); await pause(); assert.deepEqual(approvals, [false, true]); assert.match(ui.output(), /App creation complete/);
  });
}));

test('approving the original contract after a chat hands the conversation and its cost to the run', () => inRuns(async () => {
  let approved: unknown;
  await mounted({chat: chatWith(async () => agentReply(briefReply('Changed'))), create: async (_request, _settings, _signal, _emit, deps) => {approved = await deps!.confirm!(preview); return report;}}, async ui => {
    await ui.write('\r'); await ui.write('an app'); await ui.write('\r'); await ui.choose('Talk it through'); await ui.write('change it'); await ui.write('\r');
    await ui.write('\x1b'); assert.match(lastFrame(ui.output()), /Ready to build/); await ui.write('\r'); await pause();
    assert.equal((approved as {chat: {calls: unknown[]}}).chat.calls.length, 1);
  });
}));
