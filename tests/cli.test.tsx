import {Spec, Submission} from '../src/factory/messages.js';
import {sourceGap} from '../src/factory/review-source.js';
import {SelfStore} from '../src/factory/self-store.js';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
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
import {MirrorBusyError} from '../src/factory/mirror.js';
import type {Repair} from '../src/factory/repair.js';
import type {PastRun} from '../src/factory/past-runs.js';
import type {RunReport} from '../src/factory/controller.js';
import type {RunEstimate} from '../src/factory/estimate.js';
import type {ReplayOutcome} from '../src/factory/replay.js';
import {ReplayIndicator} from '../src/cli/ui/replay.js';
import {textStyle} from '../src/cli/ui/theme.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles:3, questions:2, agent_seconds:600, run_seconds:2700, check_seconds:300, allowance_usd:5, minimum_call_usd:.25}});
const ready: Readiness = {ready:true, settings, runtime:'claude', checks:[{name:'Runtime',state:'ready',detail:'local login'}]};
const estimate: RunEstimate = {low:90, typical:140, high:420, samples:0, basis:'seeded defaults (no comparable prior runs yet)'};
const preview = {overview:{summary:'A static client-side app.',stack:['TypeScript','Vite'],reuses_existing_assets:false,assets_note:'greenfield build'},criteria:[{id:'AC-01',description:'add'},{id:'AC-02',description:'reject empty'}],assumptions:['local date']};
const report: RunReport = {status:'agent_reviewed',reason:'Accepted agent review with all criteria met and a passing build',runDirectory:'/runs/one',transcript:'/runs/one/transcript.md',report:'/runs/one/report.yml',build:'/runs/one/check-1/dist',reviewedSource:'/runs/one/source-1',latestWorkspace:'/runs/one/workspace',review:{status:'accepted',criteria:[{id:'AC-01',verdict:'met',evidence:'present'}],issues:[]},selfReported:null,buildPassed:true,cost_usd:.02,known_cost_usd:.02,unknown_cost_calls:0,agent_calls:3,agent_call_limit:11,cycles_used:1,cycles_limit:3,questions_used:0,questions_limit:2,elapsed_seconds:1,gaps:['Functional behavior unverified']};
const pastRun = (over: Partial<PastRun> = {}): PastRun => ({directory: '/runs/one', title: 'A past run', request: 'A past run', project: 'Voyage', ended: Date.now(), state: 'failed', healOptions: 0, resumable: false, continued: false, cancelledAttempts: 0,
  pinned: false, hasReport: true, logged: true, demo: false, repair: false, ...over});
const pause = (ms = 80) => new Promise(done => setTimeout(done, ms));
class Input extends PassThrough {
  isTTY = true; isRaw = false;
  setRawMode(raw: boolean) {this.isRaw=raw; return this;}
  ref() {return this;} unref() {return this;}
}
async function mounted(backend: Partial<Services>, run: (ui: {write: (input: string) => Promise<void>; choose: (label: string) => Promise<void>; output: () => string; clear: () => void; exits: number[]; session: OperatorSession}) => Promise<void>, initialReport?: RunReport) {
  const selfRoot = await realpath(await mkdtemp(join(tmpdir(), 'machina-ui-observations-')));
  const full: Services = {readiness: async () => ready, create: async () => report, estimate: async () => estimate, ...backend,
    introspection: {store: new SelfStore(join(selfRoot, 'self')), ...backend.introspection}};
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
        // A row may start with a status mark and end with details after a gap.
        const selected = [...frame.matchAll(/^\s*❯ ([^\r\n]+)/gm)].at(-1)?.[1].trim().replace(/^[?✖✔■·] /, '').split(/\s{2,}/)[0];
        if (selected === label) {input.write('\r'); await pause(); return;}
        input.write('\x1b[B'); await pause();
      }
      assert.fail(`Choice not found: ${label}`);
    };
    await run({choose, write:async value => {input.write(value); await pause();},output:()=>stripVTControlCharacters(text),clear:()=>{text='';},exits,session});
  } finally {await session.close(); app.unmount(); app.cleanup(); input.destroy(); output.destroy(); await rm(selfRoot, {recursive: true, force: true});}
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
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    assert.match(frame(),/! Setup needs attention/); assert.match(frame(),/❯ New app/); assert.doesNotMatch(frame(),/login needed|unavailable/); // the menu itself does not change
    await ui.write('\r'); assert.match(frame(),/New app needs this fixed first/); assert.match(frame(),/✖ runtime\s+login needed/); assert.match(frame(),/❯ Recheck readiness/);
    await ui.write('\r'); await pause(); // it passes, so what was chosen continues
    assert.match(frame(),/Describe the app/); assert.match(frame(),/✔ Ready/); assert.equal(checks,2); assert.equal(calls,0);
  });
});

test('empty request and Escape never create a run; Ctrl-C requests 130', async () => {
  let calls=0;
  await mounted({readiness:async()=>ready,create:async()=>{calls++;return report;}}, async ui => {
    await ui.write('\r'); assert.match(ui.output(),/Describe the app/);
    await ui.write('\r'); assert.match(ui.output(),/Describe an app before submitting/);
    await ui.write('\x1b'); assert.match(ui.output().split('Software Factory · Machina').at(-1)!,/❯ New app/); assert.equal(calls,0);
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
    await ui.choose('Setup and tools'); await ui.choose('Switch to Codex'); // default runtime is claude; switching re-probes
    assert.match(ui.output(), /Switch to Claude/); // now codex is active
    await ui.choose('Back'); await ui.choose('New app'); await ui.write('\x1b');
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
    assert.match(ui.output(), /Saved apps/); assert.doesNotMatch(ui.output(), /Preview servers|Recheck|\d+ more/); // everything fits, and tools are a step away
    await ui.choose('Saved apps');
    assert.match(ui.output(), /❯ Login Popup/); await ui.write('\r');
    assert.match(ui.output(), /First version/); assert.match(ui.output(), /✔ Complete · 1 of 1 checks met/); assert.match(ui.output(), /Make another change/); assert.equal(creates, 0);
  });
});

test('preview server menu stops a selected server and all remaining servers', async () => {
  let servers = [45678, 45679]; const stopped: (number | 'all')[] = [];
  await mounted({listPreviews: async () => servers.map(port => ({id: String(port), port, root: '/runs/one/check-1/dist', pid: 1,
    started: '2026-12-16', url: `http://127.0.0.1:${port}`, reachable: true})),
    stopPreviews: async target => {stopped.push(target); const ports = servers.filter(port => target === 'all' || target === port);
      servers = servers.filter(port => !ports.includes(port)); return {stopped: ports, errors: []};}}, async ui => {
    await ui.choose('Setup and tools'); await ui.choose('Preview servers');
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

test('a saved app opens on where it stands now; the plan from before the work is a step away and labelled', async () => {
  const plan = {summary: 'Prior layout work.', steps: ['Update layout'],
    changes: [{title: '', module: 'Login form', paths: ['src/LoginDialog.tsx'], action: 'modify' as const, description: 'Adjust spacing'}],
    preserved: ['Validation'], validation: ['Run npm run build'], risks: ['The cause is not confirmed yet']};
  await mounted({listRuns: async () => [{file: report.report, modified: 1, name: 'Login Popup', projectDirectory: report.runDirectory, versions: 1}], loadRun: async () => report,
    project: async () => ({title: 'Login with a popup', summary: 'A login app.', stack: ['React', 'Vite'], source: report.reviewedSource!, note: '', plan})}, async ui => {
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    await ui.choose('Saved apps'); await ui.write('\r');
    assert.match(frame(), /Login Popup\s+React, Vite\s+First version\s+Login with a popup\s+✔ Complete/); assert.match(frame(), /❯ Preview app/);
    assert.doesNotMatch(frame(), /Still open|not confirmed|LoginDialog|New app|Exit|Pin this run/);
    await ui.choose('About this version'); assert.match(frame(), /\[ Plan \]\s+Result\s+Criteria/); assert.match(frame(), /As planned, before the work began/);
    assert.match(frame(), /~ src\/LoginDialog.tsx\s+Adjust spacing/); assert.match(frame(), /Meant to stay the same\s+•\s+Validation/); assert.match(frame(), /Risks noted at the time\s+!\s+The cause is not confirmed yet/);
    await ui.write('\x1b[C'); assert.match(frame(), /\[ Result \]/);
    await ui.write('\x1b'); assert.match(frame(), /❯ About this version/); // back where it was opened from
    await ui.choose('More'); assert.match(frame(), /❯ Back/); assert.doesNotMatch(frame(), /Make another change/);
    await ui.write('\x1b'); assert.match(frame(), /❯ More/);
    await ui.write('\x1b'); assert.match(frame(), /❯ Saved apps|❯ New app/);
  });
});

test('a saved project names its open check, offers it first, and drops it once the operator confirms it', async () => {
  const pending: RunReport = {...report, status: 'verification_needed', externalProject: '/work/shop', build: null, buildPassed: null, reviewedSource: null, baseApp: undefined,
    criteria: [{id: 'AC-01', title: 'Header stays', description: 'Header stays.', scope: 'change', verification: 'source'}, {id: 'AC-02', title: 'Color comes from the background', description: 'Color.', scope: 'change', verification: 'source'}],
    review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'met', evidence: 'x', gap: 'none'}, {id: 'AC-02', verdict: 'uncertain', evidence: 'not supplied', gap: 'source'}], issues: []},
    verificationNeeded: [{id: 'AC-02', description: 'Color.', evidence: 'not supplied'}]};
  await mounted({listRuns: async () => [{file: report.report, modified: 1, name: 'Shop', projectDirectory: report.runDirectory, versions: 1}], loadRun: async () => pending,
    records: {load: async () => undefined, confirm: async () => [{id: 'AC-02', t: '2026-12-18T10:00:00Z', note: ''}]} as never,
    project: async () => ({title: 'Fix the wordmark', summary: 'Fixes it.', stack: ['React'], source: '/work/shop', note: ''})}, async ui => {
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    await ui.choose('Saved apps'); await ui.write('\r');
    assert.match(frame(), /shop\s+\/work\/shop · React\s+Last change\s+Fix the wordmark\s+\? Saved in your project · 1 of 2 checks met/);
    assert.match(frame(), /Still open\s+Color comes from the background\s+No defect found; the reviewer lacked some of the source/);
    assert.match(frame(), /❯ Review the open check\s+confirm it yourself · free/); assert.doesNotMatch(frame(), /External project:/);
    await ui.write('\r'); await ui.write('\r'); await ui.choose('I checked this: it works'); await ui.write('\r');
    assert.match(frame(), /✔ Complete · confirmed by you · 1 of 2 checks met by the reviewer/); assert.doesNotMatch(frame(), /Still open|Review the open check/); assert.match(frame(), /❯ Make another change/);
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
    assert.match(ui.output(), /1 check needs you/); assert.match(ui.output(), /Verify inline error focus/);
    assert.equal(created, 0);
  }, pending);
});

test('the operator reads a check in full, then confirms it or says what is wrong', async () => {
  const pending: RunReport = {...report, status: 'verification_needed', workspaceMatchesBuild: true, baseApp: {runDirectory: '/runs/original', source: '/runs/original/workspace'},
    criteria: [{id: 'AC-01', title: 'Error focus', description: 'Focus moves to the first invalid field', scope: 'change', verification: 'source'}],
    review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'form.ts was not supplied'}], issues: []}};
  const saved: unknown[] = []; const said: string[] = []; let created = 0; const last = (text: string) => text.split('Software Factory · Machina').at(-1)!;
  const backend: Partial<Services> = {create: async () => {created++; return pending;}, records: {load: async () => undefined, feedback: async (_directory, text) => {said.push(text);},
    confirm: async (directory, id, note) => {saved.push([directory, id, note]); return note === undefined ? [] : [{id, t: '2026-12-18T12:00:00.000Z', ...(note ? {note} : {})}];}}};
  await mounted(backend, async ui => {
    await ui.choose('View pending checks'); await ui.write('\r');
    assert.match(last(ui.output()), /\[ Requirement \]/); assert.match(last(ui.output()), /Focus moves to the first invalid field/);
    await ui.write('\x1b[C'); assert.match(last(ui.output()), /\[ Reviewer's evidence \]/); assert.match(last(ui.output()), /form\.ts was not supplied/);
    await ui.choose('I checked this: it works'); await ui.write('\x1b'); assert.deepEqual(saved, []); // Esc saves nothing
    await ui.choose('I checked this: it works'); await ui.write('Tabbed through it'); await ui.write('\r');
    assert.deepEqual(saved, [['/runs/one', 'AC-01', 'Tabbed through it']]);
    assert.match(last(ui.output()), /Update complete · 1 check confirmed by you/); assert.match(last(ui.output()), /0\/1 met by the reviewer/);
    await ui.choose('View checks'); await ui.write('\r'); await ui.choose('Withdraw my confirmation'); assert.match(last(ui.output()), /1 check needs you/); assert.match(last(ui.output()), /AC-01 is open again/);
    await ui.write('\r'); await ui.choose('I checked this: it does not work'); await ui.write('\r'); assert.match(last(ui.output()), /Describe what you saw/);
    await ui.write('Focus stays on Submit'); await ui.write('\r'); await pause(200);
    assert.deepEqual(said, ['AC-01 (Error focus) does not work: Focus stays on Submit']);
    assert.match(last(ui.output()), /Describe the improvements to this app/); assert.match(last(ui.output()), /AC-01 \(Error focus\) does not work: Focus stays on Submit/);
    assert.equal(created, 0); // nothing is sent until the operator submits it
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


test('external project path opens the existing improvement flow and New app clears its context', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'machina-cli-external-'));
  const project = await realpath(folder); const roots: (string | undefined)[] = [];
  try {
    await mounted({create: async (_request, _settings, _signal, _emit, deps) => {
      roots.push(deps?.externalProject);
      const approved = await deps!.confirm!(preview);
      return {...report, status: approved ? 'agent_reviewed' : 'interrupted', ...(deps?.externalProject ? {externalProject: deps.externalProject, latestWorkspace: deps.externalProject} : {})};
    }}, async ui => {
      await ui.choose('Open external project');
      assert.match(ui.output(), /Absolute path to the existing project/); assert.equal(roots.length, 0);
      await ui.write(project); await ui.write('\r');
      assert.match(ui.output(), /Describe the improvements/); assert.match(ui.output(), /External project:/);
      await ui.write('Add a feature'); await ui.write('\r');
      assert.deepEqual(roots, [project]); assert.match(ui.output(), /Ready to change/);
      await ui.choose('Build it'); assert.match(ui.output(), /Update complete/);
      await ui.choose('Improve this app'); await ui.write('Another feature'); await ui.write('\r'); await ui.choose('Build it');
      assert.deepEqual(roots, [project, project]);
      await ui.choose('Back to menu'); await ui.choose('New app');
      await ui.write('New standalone app'); await ui.write('\r'); await ui.choose('Build it');
      assert.deepEqual(roots, [project, project, undefined]);
    });
  } finally {await rm(project, {recursive: true, force: true});}
});

test('invalid external paths and Escape do not call agents', async () => {
  let calls = 0;
  await mounted({create: async () => {calls++; return report;}}, async ui => {
    await ui.choose('Open external project'); await ui.write('relative/path'); await ui.write('\r');
    assert.match(ui.output(), /Enter an absolute project path/); assert.equal(calls, 0);
    await ui.write('\x1b'); ui.clear(); await ui.choose('New app');
    assert.match(ui.output(), /Describe the app you want to build/); assert.doesNotMatch(ui.output(), /External project:/);
  });
});


test('a past run is resumed only after explicit verification approval, without creating a contract', async () => {
  let creates = 0; let resumed = 0; let listed = 0;
  const file = '/runs/wordmark/report.yml';
  const sourceReport: RunReport = {...report, status: 'limit_reached', reason: 'Remaining budget exhausted', externalProject: '/legacy/abstract-voyage', buildPassed: null,
    build: null, reviewedSource: null, report: file, runDirectory: '/runs/wordmark'};
  const saved = {report: sourceReport, request: 'Fix wordmark contrast', source: '/legacy/abstract-voyage', initialContext: '', addendum: '',
    spec: Spec.parse({...preview, overview: {...preview.overview, title: 'Abstract Voyage'}, criteria: [{id: 'AC-01', description: 'Readable wordmark', verification: 'browser'}]}),
    submission: Submission.parse({status: 'ready_for_review', summary: 'Source saved', changed_files: ['logo.tsx'], commands: [], outcomes: [], gaps: [], question: '', reason: ''})};
  await mounted({
    create: async () => {creates++; return report;},
    past: async () => {listed++; return [pastRun({directory: '/runs/wordmark', title: saved.request, project: 'Abstract Voyage', resumable: true, state: 'failed'})];}, loadRun: async () => sourceReport,
    recover: async selected => {assert.equal(selected, '/runs/wordmark'); return saved;},
    resume: async (selected, limits, _signal, _event, deps) => {
      assert.equal(selected, '/runs/wordmark'); assert.equal(limits.limits.allowance_usd, 5);
      const approved = await deps?.confirm?.({...saved.spec, resuming: sourceReport.runDirectory, browserVerification: 'automatic'});
      if (!approved) return {...sourceReport, status: 'interrupted'};
      resumed++; return {...report, resumedFrom: sourceReport.runDirectory};
    },
  }, async ui => {
    await ui.choose('Past runs');
    assert.ok(listed >= 1); assert.equal(resumed, 0); assert.equal(creates, 0);
    assert.match(ui.output(), /can be resumed/);
    await ui.choose('Fix wordmark contrast'); await ui.choose('Resume verification');
    assert.match(ui.output(), /Ready to resume verification/); assert.match(ui.output(), /New limits/);
    assert.equal(resumed, 0); assert.equal(creates, 0);
    await ui.choose('Resume verification');
    assert.equal(resumed, 1); assert.equal(creates, 0); assert.match(ui.output(), /Update complete/);
  });
});

test('in a long list, the way back is one key from the top and a reload does not take the cursor off it', async () => {
  const runs = Array.from({length: 60}, (_, index) => pastRun({directory: `/runs/${index}`, title: `Run ${index}`})); const loads: ((runs: PastRun[]) => void)[] = [];
  await mounted({past: () => new Promise(resolve => {loads.push(resolve);})}, async ui => {
    const frame = () => lastFrame(ui.output()); loads[0](runs); await pause(); await ui.choose('Past runs'); assert.match(frame(), /❯ ✖ Run 0/); assert.match(frame(), /Back to menu {2}Esc, or ↑ from the first run/);
    await ui.write('\x1b[A'); assert.match(frame(), /❯ Back to menu/); loads.at(-1)!([pastRun({directory: '/runs/new', title: 'New run'}), ...runs]); await pause(100); assert.match(frame(), /All 61/); assert.match(frame(), /❯ Back to menu/);
    await ui.write('\r'); assert.match(frame(), /❯ Past runs/);
  });
});
test('a failed run says that Machina was repaired since, and keeps its own result', async () => {
  const failed: RunReport = {...report, status: 'error', reason: 'stopped', runDirectory: '/runs/failed', review: null}; const failure = {outcome: 'error', stage: 'review', cause: 'machina_bug', kind: 'TypeError', contributing: [], fingerprint: 'a', error: 'x', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: ''};
  await mounted({past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', since: 'repaired', cause: 'machina_bug'}), pastRun({directory: '/runs/repair', title: 'Machina repair', repair: true, since: 'applied'})], loadRun: async () => failed, project: async () => undefined,
    records: {load: async () => ({log: [], open: [], pinned: false, outcome: '', offerPostmortem: false, canReject: false, failure})}} as unknown as Partial<Services>, async ui => {
    const frame = () => lastFrame(ui.output()); await ui.choose('Past runs'); assert.match(frame(), /Broken banner\s+Failed · repaired since/); assert.match(frame(), /Machina repair\s+Failed · applied/); assert.match(frame(), /Machina has been repaired since; run the request again/);
    await ui.choose('Broken banner'); await pause(); assert.match(frame(), /✖ Failed/); assert.match(frame(), /Since\s+Machina has been repaired for this failure/); assert.match(frame(), /Next\s+Run the request again\. This run keeps the result/);
  });
});
test('an empty list of past runs says so and returns to the menu', async () => {
  await mounted({past: async () => []}, async ui => {
    await ui.choose('Past runs'); assert.match(ui.output(), /No past runs yet/);
    await ui.choose('Back to menu'); assert.match(ui.output().split('Software Factory · Machina').at(-1)!, /New app/);
  });
});

test('recovery readiness failures show the actual blocker and do not start paid work', async () => {
  let checks = 0; let paid = 0;
  await mounted({
    readiness: async () => ++checks === 1 ? ready : {ready: false, checks: [{name: 'Configuration', state: 'blocked', detail: 'Invalid allowance in settings.yml'}]},
    past: async () => [pastRun({title: 'Fix wordmark', resumable: true, state: 'stopped'})],
    recover: async () => ({report, spec: Spec.parse(preview), request: 'Fix wordmark', source: '/legacy', initialContext: '', addendum: '', submission: Submission.parse({status: 'ready_for_review', summary: 'Saved', changed_files: [], commands: [], outcomes: [], gaps: [], question: '', reason: ''})}),
    resume: async () => {paid++; return report;},
    create: async () => {paid++; return report;},
  }, async ui => {
    await ui.choose('Past runs'); await ui.write('r');
    assert.match(ui.output(), /Cannot resume verification/);
    assert.match(ui.output(), /Configuration: Invalid allowance in settings.yml/);
    assert.doesNotMatch(ui.output(), /your draft is preserved/); assert.equal(paid, 0);
  });
});

const replayable = {directory: '/runs/glow-zWExDm', name: 'glow-zWExDm', request: 'Remove the glow', status: 'verification_needed' as const, reason: 'Recorded reason', project: '/project', calls: 4, modified: Date.now()};
function replayOutcome(live: boolean): ReplayOutcome {
  return {source: replayable.directory, recorded: {status: 'verification_needed', reason: 'Recorded: criteria need evidence'},
    report: {...report, externalProject: '/project', runDirectory: '/replays/glow-abc', status: live ? 'agent_reviewed' : 'interrupted', reason: live ? 'Agent review accepted all 2 criteria' : 'Offline replay stopped at call 4 (review_context): cause not recorded', usage: {allowance_usd: 5, calls: [], checks: []}},
    rows: [{call: 1, role: 'specifier', purpose: 'contract', recordedChars: 108_100, currentChars: 108_100, status: 'same', tokens: null, cost_usd: .5},
      {call: 4, role: 'specifier', purpose: 'review_context', recordedChars: 209_800, currentChars: 185_100, status: live ? 'live' : 'differs', tokens: null, cost_usd: .25}],
    ...(live ? {liveFrom: 4} : {stop: {call: 4, purpose: 'review_context', cause: 'cause not recorded', line: 138, recordedLine: 'components/CtaButton.tsx', currentLine: 'components/MarqueeBanner.module.css',
      recordedPrompt: '/runs/glow-zWExDm/message-4-prompt.txt', currentPrompt: '/replays/glow-abc/replay-call-4-current.txt', currentChars: 185_100, liveAllowed: true}}),
    unused: [], summary: live ? 'Continued live from call 4' : 'Stopped at call 4 (review_context): cause not recorded'};
}

test('the offline replay toggle switches the menu and makes paid actions unavailable', async () => {
  let created = 0;
  await mounted({create: async () => {created++; return report;}}, async ui => {
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    assert.doesNotMatch(frame(), /OFFLINE REPLAY/);
    assert.match(frame(), /❯ New app/); // the cursor still starts on New app
    await ui.choose('Setup and tools'); await ui.choose('Offline replay: off');
    assert.match(frame(), /■ OFFLINE REPLAY · recorded replies · no model calls/);
    assert.match(frame(), /❯ Replay a saved run/);
    assert.match(frame(), /New app \(unavailable\)\s+turn off offline replay to make model calls/);
    assert.match(frame(), /Open external project \(unavailable\)/); assert.match(frame(), /Past runs(?! \(unavailable\))/);
    await ui.choose('Setup and tools'); await ui.choose('Offline replay: on');
    assert.doesNotMatch(frame(), /OFFLINE REPLAY|Replay a saved run/);
    assert.doesNotMatch(frame(), /New app \(unavailable\)/); assert.equal(created, 0);
  });
});

test('a replay shows its indicator on every screen, its summary, and the continue-live confirmation', async () => {
  const requests: boolean[] = []; let release = () => {};
  const replay: Services['replay'] = async (directory, options) => {
    assert.equal(directory, replayable.directory);
    const live = await options!.confirmLive!({call: 4, purpose: 'review_context', chars: 185_100, cause: 'cause not recorded', allowance_usd: 5, spent_usd: .5});
    requests.push(live);
    await new Promise<void>(done => {release = done;});
    return replayOutcome(live);
  };
  await mounted({listReplayable: async () => [replayable], replay, create: async () => {throw new Error('no runs while replaying');}}, async ui => {
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    await ui.choose('Setup and tools'); await ui.choose('Offline replay: off');
    await ui.choose('Replay a saved run');
    assert.match(frame(), /■ OFFLINE REPLAY/); assert.match(frame(), /glow-zWExDm · Remove the glow/); assert.match(frame(), /4 calls · verification_needed/);
    await ui.choose('glow-zWExDm · Remove the glow');
    assert.match(frame(), /■ OFFLINE REPLAY · recorded replies · no model calls/); assert.match(frame(), /Ctrl\+C cancels/);
    release(); await pause();
    assert.deepEqual(requests, [false]);
    assert.match(frame(), /■ OFFLINE REPLAY/);
    assert.match(frame(), /Stopped at call 4 \(review_context\): cause not recorded/);
    assert.match(frame(), /4\s+specifier\/review_context\s+209\.8k\s+185\.1k\s+differs/);
    assert.match(frame(), /recorded: components\/CtaButton\.tsx/); assert.match(frame(), /Current prompt: \/replays\/glow-abc\/replay-call-4-current\.txt/);
    assert.match(frame(), /Recorded: verification_needed/); assert.match(frame(), /Replay: interrupted/);
    await ui.choose('Continue live from call 4 (review_context) (Specifier only)');
    assert.match(frame(), /Continue live from call 4 \(review_context\)\?/); assert.match(frame(), /185\.1k characters/);
    assert.match(frame(), /Known-cost allowance: \$5\.00/); assert.match(frame(), /recorded spend before this call:\s+\$0\.50/);
    assert.match(frame(), /■ OFFLINE REPLAY/);
    await ui.choose('Continue live (paid Specifier calls)');
    assert.match(frame(), /■ REPLAY → LIVE from call 4 · model calls active/);
    release(); await pause();
    assert.deepEqual(requests, [false, true]);
    assert.match(frame(), /■ REPLAY → LIVE from call 4/); assert.match(frame(), /Continued live from call 4/); assert.match(frame(), /4\s+specifier\/review_context.+live/);
    assert.doesNotMatch(frame(), /Continue live from call/);
  });
});

test('replay needs no runtime readiness; only continuing live does', async () => {
  const blocked: Readiness = {ready: false, settings, runtime: 'claude', checks: [{name: 'Runtime', state: 'blocked', detail: 'login needed'}]};
  await mounted({readiness: async () => blocked, listReplayable: async () => [replayable], replay: async () => replayOutcome(false)}, async ui => {
    const frame = () => ui.output().split('Software Factory · Machina').at(-1)!;
    await ui.choose('Setup and tools'); await ui.choose('Offline replay: off');
    await ui.choose('Replay a saved run'); await ui.choose('glow-zWExDm · Remove the glow');
    assert.match(frame(), /Continue live from call 4 \(review_context\) \(Specifier only\) \(unavailable\)\s+Runtime: login needed/);
  });
});

test('replay indicators keep distinct colors, and bold markers without color', () => {
  assert.deepEqual(textStyle('replay'), {color: 'black', backgroundColor: 'magenta', bold: true});
  assert.deepEqual(textStyle('replayLive'), {color: 'black', backgroundColor: 'yellow', bold: true});
  assert.equal(textStyle('replay', true).bold, true); assert.equal(textStyle('replay', true).backgroundColor, undefined);
  assert.match(stripVTControlCharacters(renderToString(<ReplayIndicator noColor/>)), /■ OFFLINE REPLAY · recorded replies · no model calls/);
  assert.match(stripVTControlCharacters(renderToString(<ReplayIndicator liveFrom={3} noColor={false}/>)), /■ REPLAY → LIVE from call 3 · model calls active/);
});

test('the Logger is reachable from a result: cause, pin, rejection and an approved postmortem', async () => {
  const calls: string[] = []; const failed: RunReport = {...report, status: 'error', reason: 'stopped', runDirectory: '/runs/failed'};
  const failure = {outcome: 'error', stage: 'review', cause: 'unknown' as const, kind: 'x', contributing: [], fingerprint: 'abc', error: 'stopped', undelivered: [], evidence: ['events.jsonl#4'], cost_usd: 1, seen_before: 2, next_action: 'Read the cited evidence.'};
  const postmortem = {created: '', runtime: 'claude', model: null, cost_usd: 0.2, call: 'postmortem-call-1', rejected_citations: [], requested: 'A thing', delivered: 'Nothing', causal_chain: [{claim: 'The call ended.', basis: 'observed' as const, evidence: ['events.jsonl#4']}], contributing: [], prevention: [], open_questions: []};
  const log = Array.from({length: 60}, (_, index) => ({time: '12:00:00', step: 'review 1', text: `event number ${index + 1}`, failed: index === 59}));
  const open = [{id: 'AC-05', state: 'unproven' as const, description: 'The feed still works', reviewer: 'Lines were unavailable.'}];
  let pinned = false; let written = false; const opened: string[] = [];
  await mounted({past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})], open: url => {opened.push(url);}, records: {
    load: async directory => {if (directory !== '/runs/failed') return undefined; return {log, open, pinned, outcome: 'error', failure, offerPostmortem: !written, canReject: true, ...(written ? {postmortem} : {})};},
    pin: async (_directory, value) => {pinned = value; calls.push(`pin ${value}`);}, feedback: async (_directory, text) => {calls.push(`feedback ${text}`);},
    postmortem: async () => {written = true; calls.push('postmortem'); return postmortem;},
  }}, async ui => {
    await ui.write('\x03'); await pause(150); // leave the opened result; readiness runs, then the menu
    await ui.choose('Past runs'); assert.match(lastFrame(ui.output()), /Broken banner/);
    await ui.choose('Broken banner'); assert.match(lastFrame(ui.output()), /Machina stopped during this run/); assert.match(lastFrame(ui.output()), /Not established by the evidence · seen 2 times before/); assert.match(lastFrame(ui.output()), /Next\s+Read the cited evidence/);
    await ui.choose('Diagnosis and log'); assert.match(lastFrame(ui.output()), /AC-05 not proven: The feed still works/); assert.match(lastFrame(ui.output()), /Reviewer: Lines were unavailable/); assert.match(lastFrame(ui.output()), /Available\. Choose Create postmortem/); assert.match(lastFrame(ui.output()), /events\.jsonl#4 · the run log/);
    await ui.write('\x1b[C'); assert.match(lastFrame(ui.output()), /Run log 1\/\d/); assert.match(lastFrame(ui.output()), /event number 1\b/);
    await ui.write('\x1b[D\x1b[D'); assert.match(lastFrame(ui.output()), /✖ event number 60/); // every line can be reached
    await ui.choose('Open run folder'); assert.deepEqual(opened, ['file:///runs/failed']); await ui.choose('Back');
    await ui.choose('Pin this run'); await ui.choose('Unpin this run'); assert.deepEqual(calls, ['pin true', 'pin false']);
    await ui.choose('Create postmortem'); assert.match(lastFrame(ui.output()), /up to \$0\.50/); assert.ok(!calls.includes('postmortem')); // nothing is spent before the second choice
    await ui.choose('Create it (one paid call)'); assert.match(lastFrame(ui.output()), /The call ended\. \[observed: events\.jsonl#4\]/); assert.equal(calls.at(-1), 'postmortem');
    await ui.choose('Back'); await ui.choose("This isn't what I asked for"); await ui.write('wrong color'); await ui.write('\r'); assert.equal(calls.at(-1), 'feedback wrong color');
  }, failed);
});

test('self heal options check for an existing fix, ask before spending, and save the choice', async () => {
  const calls: string[] = []; const failed: RunReport = {...report, status: 'verification_needed', reason: 'stopped', runDirectory: '/runs/failed'}; let options = false; let fixed: string | undefined = 'the current code accepts the reply that stopped this run'; let decision: {t: string; choice: 'option' | 'own' | 'declined'; option?: number; text?: string} | undefined;
  const failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context' as const, kind: 'source_not_supplied', contributing: [], fingerprint: 'abc', error: 'missing', detail: 'app.js', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const one = (title: string) => ({kind: 'fix' as const, title, cause: {claim: `${title} claim`, basis: 'hypothesis' as const, evidence: []}, confidence: 'low' as const, disproved_by: 'x', change: 'do it', files: ['src/new.ts'], size: 'small' as const, risk: 'cost', test: {level: 'offline' as const, description: 'a test'}});
  const heal = {created: '', runtime: 'claude', model: null, cost_usd: .12, call: 'self-heal-call-1', rejected_citations: [], new_files: ['src/new.ts'], options: [one('First idea'), one('Second idea')], open_questions: []};
  const records = {load: async () => ({log: [], open: [], pinned: false, outcome: 'verification_needed', failure, offerPostmortem: false, canReject: false, heal: {...(options ? {options: heal} : {}), ...(decision ? {decision} : {})}}),
    alreadyFixed: async () => {calls.push('check'); return fixed;}, selfHeal: async () => {calls.push('call'); options = true; return heal;}, decideHeal: async (_directory: string, value: Omit<NonNullable<typeof decision>, 't'>) => {decision = {t: '', ...value}; calls.push(`${value.choice} ${value.option ?? value.text ?? ''}`.trim());}};
  const open = async (ui: {write: (input: string) => Promise<void>; choose: (label: string) => Promise<void>}) => {await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options'); await pause(50);};
  await mounted({records, past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})]}, async ui => {
    const frame = () => lastFrame(ui.output()); await open(ui); assert.match(frame(), /No repair needed/); assert.match(frame(), /Already fixed\s+the current code accepts/); assert.doesNotMatch(frame(), /Diagnose the problem/); assert.deepEqual(calls, ['check']);
  }, failed);
  fixed = undefined; calls.length = 0;
  await mounted({records, past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})]}, async ui => {
    const frame = () => lastFrame(ui.output()); await open(ui); assert.match(frame(), /up to \$1\.00/); assert.deepEqual(calls, ['check']);
    await ui.choose('Diagnose the problem'); await pause(50); assert.match(frame(), /Machina repair options 1\/2/); assert.match(frame(), /First idea claim/); assert.match(frame(), /no record shows it/); assert.match(frame(), /src\/new\.ts \(not in Machina today\)/); assert.match(frame(), /Nothing has been changed or tested/);
    await ui.write('\x1b[C'); assert.match(frame(), /Second idea claim/);
    await ui.choose('Choose option 2'); assert.match(frame(), /You chose option 2: Second idea/); assert.match(frame(), /self-heal-request\.md/);
    await ui.choose('Write my own change'); await ui.write('my idea'); await ui.write('\r'); assert.match(frame(), /You chose your own change/);
    await ui.choose('Decline'); await pause(50); assert.match(frame(), /Diagnosis and log/); assert.deepEqual(calls, ['check', 'call', 'option 2', 'own my idea', 'declined']);
  }, failed);
});

test('saved options can be assessed again, saying what is new, and earlier ones stay readable', async () => {
  let paid = 0; const failed: RunReport = {...report, status: 'verification_needed', reason: 'stopped', runDirectory: '/runs/failed'};
  const failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context' as const, kind: 'source_not_supplied', contributing: [], fingerprint: 'abc', error: 'missing', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const option = (title: string) => ({kind: 'fix' as const, title, cause: {claim: `${title} claim`, basis: 'hypothesis' as const, evidence: []}, confidence: 'high' as const, disproved_by: 'd', change: 'e', files: ['src/a.ts'], size: 'small' as const, risk: 'r', test: {level: 'offline' as const, description: 't'}});
  const options = (...titles: string[]) => ({created: '', runtime: 'claude', model: null, cost_usd: .1, call: 'self-heal-call-1', rejected_citations: [], new_files: [], options: titles.map(option), open_questions: []});
  let heal: object = {options: options('Old one', 'Old two'), decision: {t: '', choice: 'option', option: 1}, news: ['a postmortem', 'a repair you discarded'], repair: {t: '', run: '/r', outcome: 'agent_reviewed', discarded: 'x'}};
  const records = {load: async () => ({log: [], open: [], pinned: false, outcome: 'verification_needed', failure, offerPostmortem: false, canReject: false, heal}), alreadyFixed: async () => undefined,
    selfHeal: async () => {paid++; heal = {options: options('New one'), news: [], attempts: [{options: options('Old one', 'Old two'), decision: {t: '', choice: 'option', option: 1}, repair: {state: 'discarded', outcome: 'agent_reviewed', verdict: 'test_only'}}]};}} as unknown as import('../src/factory/run-records.js').RunRecordActions;
  await mounted({records, past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})]}, async ui => {
    const frame = () => lastFrame(ui.output()); await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options'); await pause(50);
    assert.match(frame(), /New since these options: a postmortem; a repair you discarded/); assert.match(frame(), /uses what's new · up to \$1\.00/); assert.equal(paid, 0);
    await ui.choose('Diagnose again (one paid call)'); await pause(50); assert.equal(paid, 1); assert.match(frame(), /New one claim/); assert.doesNotMatch(frame(), /New since/); assert.match(frame(), /nothing is new, so expect a similar answer/);
    await ui.choose('Earlier options'); assert.match(frame(), /Earlier diagnosis 1, option 1\/2/); assert.match(frame(), /Old one claim/); assert.match(frame(), /You chose option 1: Old one\. Its repair passed its tests, then you discarded it/); assert.doesNotMatch(frame(), /Choose option|Diagnose again/);
    await ui.write('\x1b[C'); assert.match(frame(), /Old two claim/); await ui.write('\x1b'); await pause(150); assert.match(frame(), /New one claim/);
  }, failed);
  // While a repair is open, it has to be settled first.
  heal = {options: options('Old one'), decision: {t: '', choice: 'option', option: 1}, news: [], repair: {t: '', run: '/r', outcome: 'agent_reviewed'}};
  await mounted({records, past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})]}, async ui => {
    await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options'); await pause(50); assert.match(lastFrame(ui.output()), /Old one claim/); assert.doesNotMatch(lastFrame(ui.output()), /Diagnose again/);
  }, failed);
});

test('offline replay never leaves a self heal choice without a way forward', async () => {
  const decided: unknown[] = []; const failed: RunReport = {...report, status: 'error', reason: 'stopped', runDirectory: '/runs/failed'};
  const failure = {outcome: 'error', stage: 'review', cause: 'machina_bug' as const, kind: 'TypeError', contributing: [], fingerprint: 'abc', error: 'missing', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const option = (title: string) => ({kind: 'fix' as const, title, cause: {claim: 'c', basis: 'hypothesis' as const, evidence: []}, confidence: 'high' as const, disproved_by: 'd', change: 'e', files: ['src/a.ts'], size: 'small' as const, risk: 'r', test: {level: 'offline' as const, description: 't'}});
  const options = {created: '', runtime: 'claude', model: null, cost_usd: null, call: 'self-heal-call-1', rejected_citations: [], new_files: [], options: [option('First'), option('Second')], open_questions: []};
  let chosen: number | undefined;
  await mounted({past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})], records: {
    load: async () => ({log: [], open: [], pinned: false, outcome: 'error', failure, offerPostmortem: false, canReject: false, heal: {options, ...(chosen ? {decision: {t: '', choice: 'option' as const, option: chosen}} : {})}}),
    decideHeal: async (_directory, decision) => {decided.push(decision.option); chosen = decision.option;},
    startRepair: async () => {throw new Error('must not start');},
  }}, async ui => {
    const frame = () => lastFrame(ui.output()); await ui.write('\x03'); await pause(150); await ui.choose('Setup and tools'); await ui.choose('Offline replay: off'); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options');
    await ui.choose('Choose option 1'); await pause(50); assert.match(frame(), /You chose option 1/); assert.match(frame(), /✔ Choose a fix/); assert.match(frame(), /❯ Turn off offline replay/); assert.doesNotMatch(frame(), /Choose option 1/); assert.match(frame(), /Choose option 2/); assert.doesNotMatch(frame(), /unavailable/);
    await ui.write('\r'); assert.doesNotMatch(frame(), /OFFLINE REPLAY/); assert.match(frame(), /❯ Repair Mirror with this change \(paid run\)/); assert.deepEqual(decided, [1]);
  }, failed);
});

test('a repair is approved, proven, applied and undone from the terminal', async () => {
  const calls: string[] = []; const failed: RunReport = {...report, status: 'error', reason: 'stopped', runDirectory: '/runs/failed'}; let repair: Repair | undefined;
  const failure = {outcome: 'error', stage: 'review', cause: 'machina_bug' as const, kind: 'TypeError', contributing: [], fingerprint: 'abc', error: 'missing', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const proof = {t: '', tested: 'x', changes: {added: ['tests/ten.test.ts'], modified: ['src/limit.ts'], removed: []}, tests: [{file: 'tests/ten.test.ts', before: 'failed' as const, after: 'passed' as const, failing: ['the limit is ten']}], suites: [{name: 'typecheck', passed: true, log: 'x.log'}], blocked: [], restricted: [], original: {result: 'fixed' as const, before: '287 requested lines missing', after: 'every requested line supplied'}, attention: ['Changes or removes 1 existing line in tests/old.test.ts'], verdict: 'proven' as const};
  await mounted({past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})], records: {
    load: async directory => directory === '/runs/failed' ? {log: [], open: [], pinned: false, outcome: 'error', failure, offerPostmortem: false, canReject: false, heal: {decision: {t: '', choice: 'own', text: 'x'}, ...(repair ? {repair} : {})}} : undefined,
    alreadyFixed: async () => undefined,
    loadRepair: async () => repair, loadRepairDiff: async () => repair?.proof ? '-old line\n+new line\n' : '',
    startRepair: async (_directory, _settings, _signal, _emit, deps) => {calls.push(`start ${deps?.replace}`); if (!deps?.replace) throw new MirrorBusyError('Mirror holds 2 changed files that were not applied or discarded');
      await deps!.confirm!(preview as Parameters<NonNullable<NonNullable<typeof deps>['confirm']>>[0]); repair = {t: '', run: '/runs/repair', outcome: 'agent_reviewed'}; return {...report, runDirectory: '/runs/repair', externalProject: '/machina/Mirror', selfHeal: '/runs/failed'};},
    proveRepair: async () => {calls.push('prove'); repair = {...repair!, proof}; return proof;}, applyRepair: async (_directory, {accepted}) => {calls.push(`apply ${accepted}`); repair = {...repair!, applied: {t: '', complete: true, changes: proof.changes, before: {}, after: {}, suites: proof.suites}}; return repair;},
    undoRepair: async () => {calls.push('undo'); repair = {...repair!, undone: 'x'}; return repair;},
  }}, async ui => {
    const frame = () => lastFrame(ui.output()); await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options'); await pause(50);
    await ui.choose('Repair Mirror with this change (paid run)'); await pause(100); assert.match(frame(), /Replace what is in Mirror\?/); assert.match(frame(), /Mirror holds 2 changed files/); assert.match(frame(), /no model was called/); assert.match(frame(), /❯ Keep it and go back/); assert.doesNotMatch(frame(), /Machina repair options/); assert.deepEqual(calls, ['start false']);
    await ui.write('\r'); assert.match(frame(), /❯ Repair in Mirror \(next\)/); await ui.choose('Repair Mirror with this change (paid run)'); await pause(100);
    await ui.choose('Replace it and start the repair (paid run)'); await pause(150); assert.match(frame(), /❯ Build it/); assert.doesNotMatch(frame(), /Talk it through/); await ui.write('\r'); await pause(150);
    assert.doesNotMatch(frame(), /Improve this app/); assert.match(frame(), /Repair built in Mirror/); assert.match(frame(), /❯ Prove \(next\)/); await ui.choose('Check this repair'); await pause(50); assert.match(frame(), /Machina itself is unchanged/); assert.match(frame(), /Not proven yet/); assert.doesNotMatch(frame(), /Apply to Machina/);
    await ui.choose('Prove the repair'); await pause(100); assert.match(frame(), /Proven: the original failure no longer happens/); assert.match(frame(), /287 requested lines missing before/); assert.match(frame(), /failed before, passed after/); assert.match(frame(), /Changes or removes 1 existing line/);
    await ui.write('\x1b[C'); assert.match(frame(), /Exact change 1\/1/); assert.match(frame(), /\+new line/);
    await ui.choose('Apply to Machina, including the listed changes'); await pause(100); assert.match(frame(), /Applied to Machina, not committed\. Restart Machina/); assert.match(frame(), /✔ Apply/); await ui.choose('Undo the repair'); await pause(100); assert.match(frame(), /The previous files are back/);
    assert.deepEqual(calls, ['start false', 'start false', 'start true', 'prove', 'apply true', 'undo']);
  }, failed);
});

test('the repair question is short facts, offers verification first, and shows missing source on its own page', async () => {
  const failed: RunReport = {...report, status: 'verification_needed', reason: 'stopped', runDirectory: '/runs/failed'};
  const failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context' as const, kind: 'source_requests_used', contributing: [], fingerprint: 'abc', error: 'The reviewer still needed source', detail: 'AC-05: long/path/app.ts:1-2 was found but never sent: long/path/app.ts lines 1-2', undelivered: ['AC-05', 'AC-06'].map(id => ({id, state: 'unproven', basis: 'review'})), evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const need = (id: string, path: string, start: number) => ({id, want: 'lines' as const, path, name: '', start, end: start + 9, result: 'delivered' as const, targets: [{path, lines: [{start, end: start + 9}]}]});
  const gap = sourceGap({passes: 3, stop: 'requests_used', delivered: [], open: [need('AC-05', 'long/path/app.ts', 21), ...Array.from({length: 40}, (_, index) => need('AC-06', 'long/path/config.ts', 100 + index * 20))]});
  for (const cause of ['missing_context', 'machina_bug'] as const) for (const resumable of [true, false]) {
    const resumed: string[] = [];
    await mounted({recover: async (directory: string) => {resumed.push(directory); throw new Error('stop here');}, past: async () => [pastRun({directory: '/runs/failed', title: 'Colors', hasReport: false, resumable})],
      records: {load: async () => ({log: [], open: [], pinned: false, outcome: 'verification_needed', failure: {...failure, cause}, gap, offerPostmortem: false, canReject: false, heal: {}}), alreadyFixed: async () => undefined}} as unknown as Partial<Services>, async ui => {
      const frame = () => lastFrame(ui.output()); await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Colors'); await ui.choose('Machina repair options'); await pause(50);
      assert.match(frame(), /What happened\s+The reviewer ran out of source requests \(3 of 3 used\)/); assert.match(frame(), /Still open\s+AC-05, AC-06/); assert.match(frame(), /Never sent\s+41 pieces of code from 2 files · all found in your project/); assert.doesNotMatch(frame(), /long\/path|is supplied/);
      assert.match(frame(), /Diagnose the problem\s+finds likely causes and suggests fixes · paid, up to \$1\.00/);
      if (!resumable) {assert.doesNotMatch(frame(), /Resume verification/); return;}
      assert.match(frame(), cause === 'missing_context' ? /❯ Resume verification\s+review again with 3 new requests · paid/ : /❯ Diagnose the problem[\s\S]*Resume verification/);
      await ui.choose('See what was missing'); assert.match(frame(), /What the reviewer still needed\s+←\/→ page 1\/\d/); assert.match(frame(), /AC-05\s+app\.ts\s+21-30\s+never sent/); assert.match(frame(), /AC-06\s+config\.ts\s+100-109\s+never sent/);
      await ui.write('\x1b[C'); assert.match(frame(), /page 2\//); assert.match(frame(), /AC-06\s+config\.ts/); await ui.write('\x1b'); await pause(100); assert.match(frame(), /Find out why Machina stopped short\?/);
      await ui.choose('Resume verification'); await pause(50); assert.deepEqual(resumed, ['/runs/failed']);
    }, failed);
  }
});

test('restricted changes are approved on their own page, and a blocked repair never offers Apply', async () => {
  const failure = {outcome: 'error', stage: 'review', cause: 'machina_bug' as const, kind: 'TypeError', contributing: [], fingerprint: 'abc', error: 'missing', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: 'x'};
  const proof = {t: '', tested: 'x', changes: {added: [], modified: ['src/limit.ts', 'src/factory/diagnosis.ts'], removed: []}, tests: [], suites: [], blocked: [] as string[], restricted: ['src/factory/diagnosis.ts'], original: {result: 'unavailable' as const, before: 'x', after: 'x'}, attention: [], verdict: 'test_only' as const} as unknown as NonNullable<Repair['proof']>;
  const diff = 'diff --git a/src/factory/diagnosis.ts b/src/factory/diagnosis.ts\n-old rule\n+new rule\ndiff --git a/src/limit.ts b/src/limit.ts\n-old limit\n+new limit\n';
  for (const blocked of [[], ['package.json']]) {
    const applied: object[] = []; let repair: Repair = {t: '', run: '/runs/repair', outcome: 'agent_reviewed', proof: {...proof, blocked}};
    await mounted({past: async () => [pastRun({directory: '/runs/failed', title: 'Broken banner', hasReport: false})], records: {
      load: async () => ({log: [], open: [], pinned: false, outcome: 'error', failure, offerPostmortem: false, canReject: false, heal: {decision: {t: '', choice: 'own', text: 'x'}, repair}}), alreadyFixed: async () => undefined, loadRepair: async () => repair, loadRepairDiff: async () => diff,
      applyRepair: async (_directory: string, options: object) => {applied.push(options); repair = {...repair, applied: {t: '', complete: true, changes: proof.changes, before: {}, after: {}, suites: []}}; return repair;},
    }} as unknown as Partial<Services>, async ui => {
      const frame = () => lastFrame(ui.output()); await ui.write('\x03'); await pause(150); await ui.choose('Past runs'); await ui.choose('Broken banner'); await ui.choose('Machina repair options'); await pause(50); await ui.choose('View the repair'); await pause(50);
      if (blocked.length) {assert.match(frame(), /Cannot apply/); assert.match(frame(), /not possible here/); assert.doesNotMatch(frame(), /Apply \(next\)|Review the restricted changes|Apply to Machina/); return;}
      assert.match(frame(), /Needs approval/); assert.doesNotMatch(frame(), /Apply to Machina/); await ui.choose('Review the restricted changes'); await pause(50);
      assert.match(frame(), /Approve changes to Machina's own repair rules\?/); assert.match(frame(), /\+new rule/); assert.doesNotMatch(frame(), /new limit/); assert.match(frame(), /❯ Back/); await ui.write('\x1b'); await pause(100); assert.match(frame(), /Review the restricted changes/); assert.deepEqual(applied, []);
      await ui.choose('Review the restricted changes'); await ui.choose('Approve these and apply the whole repair'); await pause(100); assert.deepEqual(applied, [{accepted: true, restricted: true}]); assert.match(frame(), /Not settled/);
    });
  }
});

test('a repair that stopped early can be continued, and a nearly used account is asked about first', async () => {
  const calls: string[] = []; const stoppedRun: RunReport = {...report, status: 'limit_reached', reason: 'Runtime call timed out: the model used its limit of 10 minutes', runDirectory: '/runs/repair', externalProject: '/Mirror', selfHeal: '/runs/failed', review: null};
  let repair: Repair = {t: '', run: '/runs/repair', outcome: 'limit_reached', stopped: {reason: stoppedRun.reason, restored: ['src/a.ts', 'src/b.ts']}};
  await mounted({past: async () => [pastRun({directory: '/runs/repair', title: 'Machina repair', state: 'failed', repair: true})], loadRun: async () => stoppedRun, project: async () => undefined, records: {
    load: async () => ({log: [], open: [], pinned: false, outcome: '', offerPostmortem: false, canReject: false}), loadRepair: async () => repair, loadRepairDiff: async () => '',
    continueRepair: async (directory: string, _settings: unknown, _signal: unknown, _emit: unknown, deps: {confirmAccount: (windows: object[]) => Promise<boolean>}) => {
      calls.push(directory, String(await deps.confirmAccount([{name: 'session', used: .91, resets_at: 2_000_000_000}])));
      if (calls.length > 2) repair = {t: '', run: '/runs/second', outcome: 'agent_reviewed'}; return {...stoppedRun, ...(calls.length > 2 ? {status: 'agent_reviewed' as const, reason: 'done', runDirectory: '/runs/second'} : {})};
    }}} as unknown as Partial<Services>, async ui => {
    const frame = () => lastFrame(ui.output()); await ui.choose('Past runs'); await ui.choose('Machina repair'); await pause(100); await ui.choose('Check this repair'); await pause(50);
    assert.match(frame(), /❯ Repair in Mirror \(next\)/); assert.match(frame(), /Stopped early\s+Runtime call timed out: the model used its limit/); assert.match(frame(), /2 files were put back/);
    await ui.choose('Continue this repair (paid run)'); await pause(150); assert.match(frame(), /Start the next paid call\?/); assert.match(frame(), /Claude session 91% used, resets at/); assert.match(frame(), /❯ Stop here/);
    await ui.write('\r'); await pause(150); assert.deepEqual(calls, ['/runs/failed', 'false']); assert.match(frame(), /It stopped before it was finished\. The work so far is in Mirror/);
    await ui.choose('Check this repair'); await pause(50); await ui.choose('Continue this repair (paid run)'); await pause(150); await ui.choose('Start the call (paid)'); await pause(150);
    assert.deepEqual(calls.slice(2), ['/runs/failed', 'true']); assert.match(frame(), /Repair built in Mirror/); await ui.choose('Check this repair'); await pause(50); assert.doesNotMatch(frame(), /Continue this repair/); assert.match(frame(), /❯ Prove \(next\)/);
  });
});

test('a cancelled run asks why once, and Enter skips it', async () => {
  const said: string[] = []; const cancelled: RunReport = {...report, status: 'interrupted', reason: 'Runtime call cancelled', runDirectory: '/runs/cancelled'};
  const load = async () => ({log: [], open: [], pinned: false, outcome: 'interrupted', offerPostmortem: false, canReject: false});
  for (const words of ['', 'too slow']) await mounted({create: async () => cancelled, records: {load, feedback: async (_directory, text) => {said.push(text);}}}, async ui => {
    await ui.write('\r'); await ui.write('an app'); await ui.write('\r'); await pause(150);
    assert.match(lastFrame(ui.output()), /App creation cancelled/); assert.match(lastFrame(ui.output()), /Why\? Press Enter to skip/);
    if (words) await ui.write(words); await ui.write('\r'); assert.match(lastFrame(ui.output()), /View details/); assert.doesNotMatch(lastFrame(ui.output()), /Why\?/);
  });
  assert.deepEqual(said, ['too slow']);
});

test('saved self heal options are announced, reachable from the result and its diagnosis, and do not move the cursor', async () => {
  const pending: RunReport = {...report, status: 'verification_needed', externalProject: '/project', buildPassed: null, build: null, reviewedSource: null,
    review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Not supplied'}], issues: []}};
  const failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context', kind: 'source_not_supplied', contributing: [], fingerprint: 'a', error: 'Source was not supplied', undelivered: [], evidence: [], cost_usd: 1, seen_before: 0, next_action: ''};
  const options = {options: [{kind: 'fix', title: 'Serve named symbols', confidence: 'high', size: 'small', cause: {claim: 'Symbols are ignored', basis: 'hypothesis', evidence: []}, disproved_by: 'x', change: 'y', files: [], test: {level: 'offline', description: 'z'}, risk: 'r'}], open_questions: [], rejected_citations: [], new_files: [], cost_usd: .38};
  let paid = 0; let loaded = () => {}; const gate = new Promise<void>(done => {loaded = done;}); const last = (text: string) => text.split('Software Factory · Machina').at(-1)!;
  const records = {load: async () => {await gate; return {log: [], open: [], pinned: false, outcome: 'verification_needed', failure, offerPostmortem: false, canReject: false, heal: {options}};}, alreadyFixed: async () => undefined, selfHeal: async () => {paid++;}} as unknown as Services['records'];
  await mounted({records}, async ui => {
    for (let i = 0; i < 3; i++) await ui.write('\x1b[B');
    assert.match(last(ui.output()), /❯ Back to menu/); loaded(); await pause();
    assert.match(last(ui.output()), /❯ Back to menu/); // still the same item, although one appeared above it
    assert.match(last(ui.output()), /Machina repair options\s+1 saved option · free to open[\s\S]*Back to menu/);
    await ui.choose('View diagnosis and log'); await ui.choose('Machina repair options');
    assert.match(last(ui.output()), /Serve named symbols/); assert.doesNotMatch(last(ui.output()), /Diagnose the problem/); assert.equal(paid, 0);
  }, pending);
});

test('past runs are filtered, acted on with shortcuts, and opened in their last recorded state', async () => {
  const pending: RunReport = {...report, status: 'verification_needed', externalProject: '/project', buildPassed: null, build: null, reviewedSource: null, runDirectory: '/runs/open',
    criteria: [{id: 'AC-01', title: 'Error focus', description: 'Focus moves', scope: 'change', verification: 'source'}], review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Not supplied'}], issues: []}};
  const stopped: RunReport = {...report, status: 'interrupted', runDirectory: '/runs/stopped', build: null, buildPassed: null, reviewedSource: null, review: null};
  const heal = {options: {options: [{kind: 'fix', title: 'Serve named symbols', confidence: 'high', size: 'small', cause: {claim: 'Symbols are ignored', basis: 'hypothesis', evidence: []}, disproved_by: 'x', change: 'y', files: [], test: {level: 'offline', description: 'z'}, risk: 'r'}], open_questions: [], rejected_citations: [], new_files: [], cost_usd: .38}};
  const pins: string[] = []; let paid = 0; const last = (text: string) => text.split('Software Factory · Machina').at(-1)!;
  const failure = {outcome: 'verification_needed', stage: 'review', cause: 'missing_context', kind: 'source_not_supplied', contributing: [], fingerprint: 'a', error: 'Not supplied', undelivered: [], evidence: [], cost_usd: 1, seen_before: 4, next_action: ''};
  const backend = {past: async () => [pastRun({directory: '/runs/open', title: 'Fix the focus', state: 'needs_you', met: 0, total: 1, resumable: true, healOptions: 1, cause: 'missing_context', cancelledAttempts: 2}), pastRun({directory: '/runs/stopped', title: 'Dark mode', request: 'Dark mode, please', state: 'stopped'})],
    loadRun: async (file: string) => file === '/runs/open' ? pending : stopped, project: async () => undefined, create: async () => {paid++; return report;},
    records: {load: async (directory: string) => ({log: [{time: '', step: '', text: 'Started', failed: false}], open: [], pinned: false, outcome: '', offerPostmortem: false, canReject: false, ...(directory === '/runs/open' ? {failure, heal} : {})}), pin: async (directory: string, pinned: boolean) => {pins.push(`${directory} ${pinned}`);}}} as unknown as Partial<Services>;
  await mounted(backend, async ui => {
    assert.match(last(ui.output()), /Past runs\s+1 needs you/); await ui.choose('Past runs');
    assert.match(last(ui.output()), /\[ All 2 \]\s+Needs you 1\s+Failed 0\s+Stopped 1/); assert.match(last(ui.output()), /1 Machina repair option saved\s+·\s+can be resumed\s+·\s+2\s+later attempts cancelled/);
    assert.match(last(ui.output()), /r resume · d diagnosis · h Machina repair · p pin/);
    await ui.write('p'); assert.deepEqual(pins, ['/runs/open true']); assert.match(last(ui.output()), /p unpin/);
    await ui.write('h'); assert.match(last(ui.output()), /Serve named symbols/); await ui.write('\x1b'); // back to the run itself
    assert.match(last(ui.output()), /Past runs › Fix the focus/); assert.match(last(ui.output()), /\? Needs you · 0\/1 met/); assert.match(last(ui.output()), /seen 4 times before/);
    assert.match(last(ui.output()), /Continue[\s\S]*❯ Review the open check[\s\S]*Resume verification[\s\S]*Understand[\s\S]*Diagnosis and log[\s\S]*Machina repair options\s+1 saved option · free to open[\s\S]*Manage/);
    await ui.write('\x1b'); assert.match(last(ui.output()), /\[ All 2 \]/); await ui.write('d'); assert.match(last(ui.output()), /Diagnosis/); await ui.write('\x1b'); await ui.write('\x1b');
    for (let i = 0; i < 3; i++) await ui.write('\x1b[C'); assert.match(last(ui.output()), /\[ Stopped 1 \]/); assert.doesNotMatch(last(ui.output()), /Fix the focus|r resume|h self heal/);
    await ui.write('r'); await ui.write('h'); assert.match(last(ui.output()), /\[ Stopped 1 \]/); // keys that do not apply do nothing
    await ui.choose('Dark mode'); await ui.choose('Use this request again'); assert.match(last(ui.output()), /Describe the app/); assert.match(last(ui.output()), /Dark mode, please/); assert.equal(paid, 0);
  });
});

test('going back returns to the item that was opened, through several screens and changed lists', async () => {
  const done: RunReport = {...report, runDirectory: '/runs/done', criteria: [{id: 'AC-01', title: 'First', description: 'One', scope: 'change', verification: 'source'}, {id: 'AC-02', title: 'Second', description: 'Two', scope: 'change', verification: 'source'}],
    review: {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', evidence: 'Seen'}, {id: 'AC-02', verdict: 'met', evidence: 'Seen'}], issues: []}};
  let canReject = true;
  await mounted({past: async () => [pastRun({directory: '/runs/done', title: 'Done run', state: 'complete'}), pastRun({directory: '/runs/other', title: 'Other run', state: 'complete'})],
    loadRun: async (file: string) => ({...done, runDirectory: file}), project: async () => undefined,
    records: {load: async () => ({log: [{time: '', step: '', text: 'Started', failed: false}], open: [], pinned: false, outcome: '', offerPostmortem: false, canReject}), feedback: async () => {canReject = false;}}} as unknown as Partial<Services>, async ui => {
    const at = (label: RegExp) => assert.match(lastFrame(ui.output()).split('❯').at(-1)!, label); const esc = () => ui.write('\x1b');
    await ui.choose('Past runs'); await ui.choose('Other run'); await ui.choose('Full details'); assert.match(lastFrame(ui.output()), /What happened/);
    await esc(); at(/^ Full details/);
    await ui.choose('Full details'); await ui.choose('Back to result'); at(/^ Full details/); // the item works like Esc
    await ui.choose('Full details'); await ui.write('\x03'); at(/^ Full details/); // and so does Ctrl+C
    await ui.choose('Full details'); await ui.write('\x1b[C'); await ui.choose('Read checks in full'); await ui.write('\x1b[B'); await ui.write('\r');
    await esc(); await esc(); at(/^ Read checks in full/); assert.match(lastFrame(ui.output()), /\[ Criteria/); // the same page too
    await esc(); at(/^ Full details/);
    await ui.choose('Run log'); await esc(); at(/^ Run log/);
    await ui.choose("This isn't what I asked for"); await ui.write('wrong'); await ui.write('\r'); await pause(); assert.doesNotMatch(lastFrame(ui.output()), /This isn't what/); at(/^ (?!Continue|Improve)/); // it is gone, so the nearest item above
    await esc(); at(/Other run/); await ui.choose('Done run'); assert.doesNotMatch(lastFrame(ui.output()).split('❯').at(-1)!, /^ Full details/); // another run starts at the top
    await esc(); await esc(); at(/^ Past runs/); await ui.choose('Setup and tools'); await esc(); at(/^ Setup and tools/);
  });
});

test('an opened repair says what became of it', async () => {
  const built: RunReport = {...report, runDirectory: '/runs/repair', externalProject: '/Mirror', selfHeal: '/runs/failed'}; const proof = {verdict: 'proven', blocked: [], restricted: []}; let repair: object = {run: '/runs/repair'};
  const seen = async (change: object) => {
    repair = {run: '/runs/repair', ...change}; let text = '';
    await mounted({past: async () => [pastRun({directory: '/runs/repair', title: 'Machina repair', state: 'complete', repair: true})], loadRun: async () => built, project: async () => undefined,
      records: {load: async () => ({log: [], open: [], pinned: false, outcome: '', offerPostmortem: false, canReject: false}), loadRepair: async () => repair, loadRepairDiff: async () => ''}} as unknown as Partial<Services>,
      async ui => {await ui.choose('Past runs'); await ui.choose('Machina repair'); await pause(); text = lastFrame(ui.output());});
    return text;
  };
  const waiting = await seen({}); assert.match(waiting, /❯ Prove \(next\)/); assert.match(waiting, /has not run yet, and Machina itself is unchanged/);
  assert.match(await seen({proof}), /❯ Apply \(next\)/);
  const applied = await seen({proof, applied: {complete: true}}); assert.match(applied, /✔ Prove → ✔ Apply/); assert.match(applied, /Applied to Machina\./); assert.doesNotMatch(applied, /unchanged|not run/);
  assert.match(await seen({run: '/runs/later'}), /later repair for the same failure replaced this one/);
});

test('a sent request comes back with the up arrow after it is cancelled, and paths are kept apart', async () => {
  let created = 0;
  await mounted({create: async (_request, _settings, _signal, _emit, deps) => {created++; await deps!.confirm!(preview); return {...report, status: 'interrupted'};}}, async ui => {
    const frame = () => lastFrame(ui.output());
    await ui.choose('Open external project'); await ui.write('/missing/place'); await ui.write('\r'); await pause(); await ui.write('\x1b');
    await ui.choose('New app'); assert.doesNotMatch(frame(), /earlier messages/); await ui.write('\x1b[A'); assert.doesNotMatch(frame(), /missing/);
    await ui.write('a habit tracker'); await ui.write('\r'); await pause(); assert.equal(created, 1);
    await ui.choose('Discard and go back to menu'); await pause(); await ui.choose('New app'); assert.match(frame(), /Enter write the contract · ↑ earlier messages/);
    await ui.write('another idea'); await ui.write('\x1b[A'); assert.match(frame(), /a habit tracker/); await ui.write('\x1b[B'); assert.match(frame(), /another idea/); assert.equal(created, 1);
  });
});

test('Machina opens free scope and saved introspections; only explicit paid start makes a call', async () => {
  const {SelfStore} = await import('../src/factory/self-store.js');
  const {runIntrospection} = await import('../src/factory/self.js');
  const {mkdir, writeFile} = await import('node:fs/promises');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-self-ui-'))); const store = new SelfStore(join(root, 'self'));
  const source = join(root, 'source');
  await mkdir(join(source, 'src/factory'), {recursive: true});
  for (const name of ['controller.ts', 'self-signals.ts', 'self-observer.ts', 'self.ts']) await writeFile(join(source, 'src/factory', name), '// Fixture\n');
  let calls = 0;
  try {await mounted({introspection: {store, run: (settings, signal, options) => runIntrospection(settings, signal, {...options, sourceRoot: source, runsRoot: root,
    agent: async () => {calls++; return {version: 1, type: 'result', status: 'ok', exit_code: 0, success_terminator: 'result', reply: {outcome: 'no_change', message: 'No change justified by fixture evidence.', findings: [], open_questions: []},
      reported_cost_usd: .01, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01};}})}}, async ui => {
      await ui.choose('Machina'); assert.match(lastFrame(ui.output()), /New introspection\s+paid, asks first/); assert.equal(calls, 0);
      await ui.choose('New introspection'); assert.match(lastFrame(ui.output()), /Cost\s+up to \$0\.50, apart from your runs/); assert.match(lastFrame(ui.output()), /No runs recorded, so it may just ask for more evidence/); assert.equal(calls, 0);
      await ui.choose('All limits'); assert.match(ui.output(), /Days of history\s+30/); await ui.choose('Back'); assert.equal(calls, 0);
      await ui.choose('Start introspection (paid)'); for (const end = Date.now() + 10_000; Date.now() < end && !/No change recommended/.test(lastFrame(ui.output()));) await pause(25); assert.match(lastFrame(ui.output()), /✔ No change recommended · an agent's opinion/); assert.equal(calls, 1); assert.match(ui.output(), /No change justified by fixture evidence/);
      await ui.write('\x1b[C'); assert.match(lastFrame(ui.output()), /\[ Evidence/); await ui.choose('Back');
      await ui.choose('Past introspections');
      const saved = (await store.read()).summaries; assert.equal(saved.length, 0);
      await ui.write('\r'); assert.match(ui.output(), /No change justified by fixture evidence/); assert.equal(calls, 1);
      await ui.choose('Back'); await ui.choose('Back'); assert.equal(ui.exits.length, 0);
    });
  } finally {await rm(root, {recursive: true, force: true});}
});

test('Machina paid introspection cancels through the operator session and keeps its saved accounting', async () => {
  const {SelfStore} = await import('../src/factory/self-store.js'); const {runIntrospection, listSelfSessions} = await import('../src/factory/self.js');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-self-cancel-ui-'))); const store = new SelfStore(join(root, 'self'));
  let calls = 0;
  try {await mounted({introspection: {store, run: (settings, signal, options) => runIntrospection(settings, signal, {...options, sourceRoot: root, runsRoot: root,
    agent: async (_request, options) => {calls++; await new Promise<void>((_done, reject) => {options!.signal!.addEventListener('abort', () => reject(new Error('Fixture cancelled')), {once: true});}); throw new Error('Unreachable');}})}}, async ui => {
      await ui.choose('Machina'); await ui.choose('New introspection'); await ui.choose('Start introspection (paid)'); await pause(100); assert.match(lastFrame(ui.output()), /✔ Gather evidence\s+● Assess it\s+Claude is working\s+· Save findings/);
      assert.equal(calls, 1); await ui.write('\x03'); await pause(100); assert.equal(ui.exits.length, 0);
      const [saved] = await listSelfSessions(store); assert.equal(saved.status, 'interrupted'); assert.equal(saved.unknownCostCalls, 1);
      assert.match(ui.output(), /■ You stopped it[\s\S]*Cost\s+1 call with no reported cost/);
    });
  } finally {await rm(root, {recursive: true, force: true});}
});

test('an introspection or stale shortcut cannot open repair actions for an ineligible run', async () => {
  await mounted({past: async () => [pastRun({healOptions: 1})], loadRun: async () => report, records: {
    load: async () => ({log: [], open: [], pinned: false, outcome: 'blocked', offerPostmortem: false, canReject: false}),
  }}, async ui => {
    await ui.choose('Past runs'); await ui.write('h');
    const frame = ui.output().split('Software Factory · Machina').at(-1)!;
    assert.match(frame, /Open run folder/); assert.doesNotMatch(frame, /Diagnose the problem|Repair Mirror with this change/);
  });
});
