import type {Confirmation} from './confirmation.js';
import {browserEvidenceSummary, browserImageEvidence, assertReviewCoverage, reviewScopeErrors, type EvidenceMethod, type FactoryCheck, type ContractCriterion, type BrowserObservation} from './evidence.js';
import {cp, mkdir, mkdtemp, writeFile, appendFile, readFile, rm, stat, realpath} from 'node:fs/promises';
import {basename, join, dirname, resolve, sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {stringify} from 'yaml';
import {runAgent, accountingNotice, type RuntimeResult, type AccountWindows, type AgentRequest, type BridgeEvent, type BridgeOptions} from '../runtime/bridge.js';
import {commandSeconds, runsDirectory, sessionAskPercent, type Settings} from './settings.js';
import {checkBuild, snapshot, type CommandResult} from './check.js';
import {type ChangePlan, validatePlanPaths} from './change-plan.js';
import {Spec, ImprovementSpec, Submission, Clarification, RepairReview, Review, BrowserPlan, browserPlanSchema, BrowserReadinessDiagnosis, validateBrowserPlan, requiredBrowserWidths, wireSchema, type SourceNeed, type SubmissionReply} from './messages.js';
import type {ChatRecord} from './chat.js';
import {runClock, spokenMinutes} from './clock.js';
import {callSeconds, callStage, readTokens, totals, type CallUsage, type RunUsage, type Spent} from './usage.js';
import {describeChecks, describeProblem, browserCheckSummary, type ProgressEvent, type Step} from './progress.js';
import {loadPrompts, type PromptRecord, type PromptSet} from './prompts.js';
import {sourceChanges, type SourceChanges, workspaceMatchesBuild} from './source-state.js';
import {blockingObjections, verificationOnly, type VerificationCheck} from './review-outcome.js';
import {sourceBundle, omissionSummary} from './bundle.js';
import {freezeSource} from './original-failure.js';
import {followUpSource, lacksSource, needLine, reviewQuery, type NeedResult, type SourceRequests} from './review-source.js';
import {contextFor, requestedSourceRanges} from './source-context.js';
import {discoverProjectServer, type ProjectServer} from './project-server.js';
import {openBrowserSession, mergeBrowserEvidence, hasNewBrowserChecks, NO_WEBGL, type BrowserSession, type OpenBrowser} from './browser.js';
import {applyReadinessDiagnosis} from './browser-readiness.js';
import {loadContinuation, loadRecovery} from './recovery.js';
import {accountText, tightWindow} from './account.js';
import {externalProjectDirectory} from './external-project.js';
import {codeIdentity, openRunLog} from './run-log.js';
import {recordInIndex} from './run-index.js';
import {contextFiles, MAX_SOURCE_RETRIEVALS, requestsFile, runFileNames} from './run-files.js';
import {observeSelf} from './self-observer.js';
import {SelfStore} from './self-store.js';
import {savedBrowserEvidence} from './saved-run.js';
import {cleanFinishedRun} from './storage.js';
import {diagnose, loadEvidence, runRecord, saveFailure, sourceFailure, stageOf, withHistory, type Failure} from './diagnosis.js';

/** `message` is a plain line for logs; `progress` is the same news for a screen. */
export type FactoryEvent = {message: string; progress?: ProgressEvent};
export type FinalStatus = 'agent_reviewed' | 'verification_needed' | 'limit_reached' | 'blocked' | 'error' | 'interrupted';
export type Verdict = 'met' | 'unmet' | 'uncertain';
export type ReviewSummary = {status: 'accepted' | 'revise'; criteria: {id: string; verdict: Verdict; evidence: string; impact?: 'none' | 'regression' | 'realistic' | 'rare'; gap?: 'none' | 'source' | 'tests' | 'browser'}[]; issues: string[]; /** Missing from reviews saved before requests were exact. */ needs?: SourceNeed[]};
export type BaseApp = {runDirectory: string; source: string};
export type ReplayMarker = {from: string; live_from?: number};
/** One `observeBrowser` attempt, saved as `browser-capture-K.yml` so a replay can serve it again. */
export type BrowserCapture = {round: number; stage: 'before' | 'after'; plan: BrowserPlan; selectedPages?: number[]; server?: {url: string; pid: number; project: string; owned: boolean}; records?: BrowserObservation[]; error?: string};
export type RunReport = {
  /** Agent replies were scripted; checks and limits were real. */
  demo?: boolean;
  prompts?: Record<string, PromptRecord>;
  baseApp?: BaseApp;
  externalProject?: string;
  /** The failed run this one repairs: Machina worked on its own copy, Mirror. */
  selfHeal?: string;
  /** The free checks of a repair after its last round, and what the reviewer noted without asking for another one. */
  trial?: {passed: boolean; summary: string};
  notes?: string[];
  /** The last thing Claude reported about the account's own limits. */
  account?: AccountWindows;
  /** Previous attempt; this attempt has independent limits and artifacts. */
  resumedFrom?: string;
  /** Set on offline replays, which reuse a recorded run's replies; `live_from` is the first call made to a model. */
  replay?: ReplayMarker;
  browserEvidence?: BrowserObservation[];
  browserBlocker?: string;
  changePlan?: ChangePlan;
  workspaceMatchesBuild?: boolean | null;
  verificationNeeded?: VerificationCheck[];
  /** Read from confirmed.yml, never written to report.yml: what the operator checked, and whether an earlier check lapsed because the source changed. */
  confirmed?: Confirmation[]; confirmationLapsed?: boolean;
  criteria?: ContractCriterion[];
  checks?: FactoryCheck[];
  sourceChanges?: SourceChanges;
  status: FinalStatus;
  reason: string; runDirectory: string; transcript: string; report: string;
  build: string | null; reviewedSource: string | null; latestWorkspace: string;
  review: ReviewSummary | null; selfReported: SubmissionReply | null; buildPassed: boolean | null;
  cost_usd: number | null; gaps: string[];
  /** The whole run, including any chat before it and `waiting_seconds` spent waiting for the operator's approval. */
  elapsed_seconds: number; waiting_seconds?: number;
  usage?: RunUsage;
  known_cost_usd: number; unknown_cost_calls: number;
  agent_calls: number; agent_call_limit: number;
  cycles_used: number; cycles_limit: number; questions_used: number; questions_limit: number;
};

// Injected for focused controller checks; defaults call the real bridge/build.
export type AgentFn = (request: AgentRequest, options?: BridgeOptions) => Promise<RuntimeResult>;
export type CheckFn = typeof checkBuild;
// The contract (model analysis of the request) offered to the operator before building.
export type ContractOverview = {title?: string; summary: string; stack: string[]; reuses_existing_assets: boolean; assets_note: string};
export type ContractPreview = {resuming?: string; browserVerification?: 'automatic'; spent?: Spent; chatted?: boolean; changePlan?: ChangePlan; planFile?: string; overview: ContractOverview; criteria: {id: string; title?: string; description: string; scope?: 'change' | 'preservation'; verification?: EvidenceMethod}[]; assumptions: string[]};
/** `chat` is a conversation about this contract that ended in approving it unchanged. */
export type Approval = boolean | {chat: ChatRecord};
/** Observed on the source of one round. `details` is for the Builder, `results` and `edits` for the reviewer. */
export type Trial = {passed: boolean; summary: string; failures: string[]; details: string[]; results: string; edits: string};
export type ControllerDeps = {/** Scripted agents opt into observation with a temporary store. */ selfStore?: SelfStore; selfHeal?: string; /** Free checks after each Builder round of a repair. A paid review starts only when they pass. */ trial?: (round: number, signal: AbortSignal, note: (text: string) => void) => Promise<Trial>; resumeFrom?: string; /** A repair that stopped early: its contract is reused and the Builder goes on. `work` tells it what is already there. */ continueFrom?: {run: string; work: string}; /** Asked once, before a call that the account may not have room for. Without it, the call is made. */ confirmAccount?: (windows: AccountWindows) => Promise<boolean>; demo?: boolean; prompts?: PromptSet; baseApp?: BaseApp; externalProject?: string; chat?: ChatRecord; /** The contract this run replaces, so that the new one alters nothing else. */ previousContract?: string; /** Replay: the project context saved with a recorded run, instead of rereading the live project. */ initialContext?: string; /** Where the run folder is created; replays use their own. */ runsDirectory?: string; /** Marks the report as a replay; the replay engine may set `live_from` while the run continues. */ replay?: ReplayMarker; agent?: AgentFn; check?: CheckFn; server?: typeof discoverProjectServer; browser?: OpenBrowser; confirm?: (preview: ContractPreview) => Promise<Approval>};


type ContextArtifact = {artifact: string; selector: string; delivery: 'inline'};

/** Milestone B: bounded Specifier/Builder conversation with review and revision. */
export async function createApp(request: string, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: ControllerDeps = {}): Promise<RunReport> {
  const recovery = deps.resumeFrom ? await loadRecovery(deps.resumeFrom) : deps.continueFrom ? await loadContinuation(deps.continueFrom.run) : undefined;
  if (recovery) request = recovery.request;
  const baseApp = recovery && !recovery.report.externalProject ? {runDirectory: recovery.report.runDirectory, source: recovery.source} : deps.baseApp;
  const agent = deps.agent ?? runAgent;
  const externalPath = recovery?.report.externalProject ?? deps.externalProject;
  const base = deps.runsDirectory ?? runsDirectory();
  const externalProject = externalPath ? await externalProjectDirectory(externalPath, base) : undefined;
  const existingSource = externalProject ?? baseApp?.source;
  const check = deps.check ?? checkBuild;
  signal.throwIfAborted();
  // Loaded once: edits made during a run cannot change that run's prompts.
  const prompts = deps.prompts ?? await loadPrompts();
  const execution = externalProject ? prompts.render('external-execution-contract', {node_version: process.versions.node}) : prompts.render('execution-contract', {node_version: process.versions.node});
  await mkdir(base, {recursive: true});
  const name = request.split('\n')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'app';
  const run = await mkdtemp(join(base, `${name}-`)); const workspace = externalProject ?? join(run, 'workspace'); const specWork = join(run, 'specifier-workspace');
  const {cycles, questions} = settings.limits;
  const report: RunReport = {status: 'error', reason: '', runDirectory: run, transcript: join(run, 'transcript.md'), report: join(run, 'report.yml'),
    ...(deps.demo ? {demo: true} : {}),
    ...(baseApp ? {baseApp} : {}),
    ...(externalProject ? {externalProject} : {}),
    ...(deps.selfHeal ? {selfHeal: deps.selfHeal} : {}),
    ...(recovery ? {resumedFrom: recovery.report.runDirectory} : {}),
    ...(deps.replay ? {replay: deps.replay} : {}),
    build: null, reviewedSource: null, latestWorkspace: workspace, review: null, selfReported: null, buildPassed: null,
    cost_usd: 0, elapsed_seconds: 0, gaps: [...(deps.demo ? ['Demo run: agent replies, tokens and costs were scripted. Install, build and tests were real.'] : []), externalProject ? 'External project: bounded source review and browser verification when approved. No project copies, builds or tests were performed.' : 'Agent review uses delivered source and factory-observed build/test evidence; native browser and assistive-technology observations are separate.', 'Builder claims are self-reported and kept separate from factory-observed results.', 'Generated commands run with local user privileges; Docker, credential isolation and hard resource caps are deferred.'],
    known_cost_usd: 0, unknown_cost_calls: 0, agent_calls: 0, agent_call_limit: 1 + (2 + MAX_SOURCE_RETRIEVALS) * cycles + 2 * questions,
    cycles_used: 0, cycles_limit: cycles, questions_used: 0, questions_limit: questions};
  const usage: RunUsage = {allowance_usd: settings.limits.allowance_usd, calls: [], checks: []}; report.usage = usage;
  let round = 0; // 0 while writing the contract
  const code = await codeIdentity(); const title = request.split('\n')[0];
  const observation = settings.self?.enabled !== false && !deps.demo && !deps.replay && !deps.selfHeal && (deps.selfStore || !deps.agent)
    ? observeSelf({store: deps.selfStore ?? new SelfStore(), id: basename(run), code: code.code, runtime: settings.runtime,
      task: externalProject ? 'external' : 'generated', settings: createHash('sha256').update(JSON.stringify(settings.limits)).digest('hex'),
      time: new Date().toISOString(), recoveryParent: recovery?.report.runDirectory,
      onSuggestion: suggestion => emit({message: 'Machina noticed evidence worth investigating; introspection is advised', progress: {type: 'advisory', ...suggestion}}),
      onUnavailable: () => emit({message: 'Machina observations unavailable', progress: {type: 'observations_unavailable'}})}) : undefined;
  const notify = emit;
  const log = openRunLog(run, {id: basename(run), title, runtime: settings.runtime, ...code, node: process.versions.node, limits: settings.limits,
    ...(externalProject ? {externalProject} : {}), ...(baseApp ? {baseApp: baseApp.runDirectory} : {}), ...(recovery ? {resumedFrom: recovery.report.runDirectory} : {}), ...(deps.demo ? {demo: true} : {}), ...(deps.selfHeal ? {selfHeal: deps.selfHeal} : {}), ...(deps.replay ? {replay: true} : {})}, message => notify({message}));
  log.at('setup', 0);
  // Everything the screen is told is also in the log, at the step it belongs to.
  emit = event => {
    const {progress} = event;
    if (progress?.type === 'contract') log.at('contract', 0);
    if (progress?.type === 'step') log.at(progress.step === 'build' ? 'implementation' : progress.step, progress.round);
    if (progress?.type === 'account') log.event('account', {windows: progress.windows});
    else if (progress?.type !== 'spent') log.event('progress', {message: event.message, ...(progress?.type === 'step' && progress.note ? {note: progress.note} : {}), ...(progress?.type === 'checked' ? {passed: progress.passed, failures: progress.failures} : {})});
    notify(event);
  };
  // Started after the log is open, so that bookkeeping never uses up the run's time.
  const clock = runClock(settings.limits.run_seconds); const {remaining} = clock;
  const operatorSignal = signal;
  const deadline = clock.signal;
  signal = AbortSignal.any([operatorSignal, deadline]);
  /** The conversation belongs to this run: its cost counts here, and its record is kept here. */
  async function keepChat(chat: ChatRecord, agreed: string): Promise<void> {
    const before = usage.calls.filter(call => call.stage === 'chat').length;
    const calls = chat.calls.slice(before); const {known_usd, unknown_calls} = totals(calls).spent;
    usage.calls.push(...calls); report.known_cost_usd += known_usd; report.unknown_cost_calls += unknown_calls;
    report.cost_usd = report.unknown_cost_calls ? null : report.known_cost_usd;
    await cp(chat.directory, join(run, 'chat'), {recursive: true});
    await appendFile(report.transcript, `## Chat with the operator\n\n${chat.exchanges.map(item => `**Operator:** ${item.you}\n\n**Specifier:** ${item.machina}`).join('\n\n')}\n\n${agreed}\n\n`);
  }
  const addendumPath = join(run, 'addendum.md');
  // What an earlier attempt saw still counts until its window resets.
  let account = recovery?.report.account; let accountAsked = false;
  function noteAccount(event: BridgeEvent): void {
    if (event.type !== 'account') return;
    account = report.account = event.windows; emit({message: `Claude ${accountText(event.windows)}`, progress: {type: 'account', windows: event.windows}});
  }
  /** Whether the next call may start. Asked at most once a run, so that an operator who said yes is not stopped again. */
  async function accountAllows(): Promise<boolean> {
    const tight = tightWindow(account, sessionAskPercent(settings)); if (!tight || accountAsked || !deps.confirmAccount) return true;
    accountAsked = true; clock.pause();
    let go = false; try {go = await deps.confirmAccount(account!);} finally {clock.resume();}
    signal.throwIfAborted(); log.event('decision', {account: account!, approved: go});
    if (!go) {report.status = 'limit_reached'; report.reason = `You stopped before the next call: ${accountText([tight])}`; log.error(Object.assign(new Error(report.reason), {kind: 'account_usage_limit', stack: undefined}), {terminal: true});}
    return go;
  }
  let previous: string | null = null; let callCount = 0;
  const protectedFiles = [join(run, 'request.yml'), join(run, 'settings.yml'), join(run, 'execution-contract.txt'), report.transcript, join(run, 'messages.jsonl'), ...(deps.chat ? [join(run, 'chat', 'chat.yml')] : [])];
  const fingerprint = async () => Promise.all(protectedFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')] as const));
  const exists = async (path: string) => {try {await stat(path); return true;} catch {return false;}};

  /** The run may not start another agent call. */
  const outOfRoom = () => remaining() <= 0 || report.agent_calls >= report.agent_call_limit || settings.limits.allowance_usd - report.known_cost_usd < settings.limits.minimum_call_usd;
  async function call(role: 'specifier' | 'builder', purpose: string, prompt: string, schema: Record<string, unknown>, context: ContextArtifact[], imageEvidence?: BrowserObservation[]): Promise<RuntimeResult | null> {
    if (outOfRoom()) {
      report.status = 'limit_reached'; report.reason = 'Call count, time or known reported-cost allowance is exhausted before the next agent call'; return null;
    }
    signal.throwIfAborted();
    if (!await accountAllows()) return null;
    const id = `message-${++callCount}`; const promptPath = join(run, `${id}-prompt.txt`);
    const images: string[] = [];
    const observed = imageEvidence ?? report.browserEvidence ?? [];
    const latestRound = Math.max(0, ...observed.filter(record => record.stage === 'after').map(record => record.round));
    const beforeRound = Math.max(0, ...observed.filter(record => record.stage === 'before').map(record => record.round));
    const current = observed.filter(record => !record.superseded && (latestRound ? record.stage === 'after' && record.round === latestRound : record.stage === 'before' && record.round === beforeRound));
    for (const record of browserImageEvidence(current)) {
      if (!record.artifact || !/^browser\/[A-Za-z0-9._-]+\.png$/.test(record.artifact)) continue;
      const path = join(run, record.artifact);
      if (images.includes(path) || images.length >= 6) continue;
      try {
        const canonical = await realpath(path);
        if (dirname(canonical) !== await realpath(join(run, 'browser')) || (await stat(canonical)).size > 2_000_000 || images.includes(canonical)) continue;
        images.push(canonical); if (!protectedFiles.includes(canonical)) protectedFiles.push(canonical);
      } catch { /* Missing screenshots must not be claimed as supplied visual evidence. */ }
    }
    if (observed.length) prompt += images.length
      ? `\n\nAttached browser screenshots (in this order):\n${images.map((path,index) => `${index + 1}. ${path.split('/').at(-1)}`).join('\n')}\nInspect the attached pixels alongside the DOM/style evidence. Do not treat historical or superseded checks as current proof.`
      : '\n\nNo browser screenshots are attached to this call. Do not claim to have visually inspected pixels; identify any visual evidence still required.';
    await writeFile(promptPath, prompt); protectedFiles.push(promptPath);
    await appendFile(join(run, 'messages.jsonl'), JSON.stringify({id, sender: 'controller', recipient: role, purpose, round, parents: previous ? [previous] : [], prompt: promptPath, context}) + '\n');
    await appendFile(report.transcript, `## ${id}: Controller → ${role} (${purpose})\n\n[Exact prompt](${id}-prompt.txt)\n\n`);
    log.at(stageOf(purpose), round); log.event('call', {id, role, purpose, characters: prompt.length, images: images.length});
    const before = await fingerprint();
    let reply: RuntimeResult;
    // A little before the run's own deadline, so that the call ends with its usage recorded. Only a Builder runs commands.
    const timeLimits = (role: 'specifier' | 'builder') => {
      const left = remaining() > 30 ? remaining() - 5 : remaining();
      return role === 'specifier' ? {timeout_seconds: Math.min(settings.limits.agent_seconds, left)} : {timeout_seconds: left, model_seconds: settings.limits.agent_seconds, command_seconds: commandSeconds(settings)};
    };
    let costLost = false; const callStarted = Date.now();
    const record = (reply?: RuntimeResult) => usage.calls.push({stage: callStage(purpose), purpose, round, seconds: (Date.now() - callStarted) / 1000,
      cost_usd: reply?.reported_cost_usd ?? null, tokens: reply ? readTokens(reply.usage, settings.runtime) : null, model: reply?.model ?? null} satisfies CallUsage);
    report.agent_calls++; observation?.attempt();
    try {
      reply = await agent({version: 1, runtime: settings.runtime, role, prompt, schema, workspace: role === 'specifier' ? specWork : workspace, artifacts: join(run, `call-${callCount}`), ...timeLimits(role), max_cost_usd: settings.limits.allowance_usd - report.known_cost_usd, ...(images.length ? {images} : {})}, {signal, onEvent: noteAccount});
      record(reply);
    } catch (error) {
      report.cost_usd = null; report.unknown_cost_calls++; costLost = true; record(); observation?.settled({purpose, artifact: `call-${callCount}/result.json`, seconds: (Date.now() - callStarted) / 1000, result: null}); throw error;
    } finally {
      const after = await fingerprint();
      if (JSON.stringify(after) !== JSON.stringify(before)) {
        report.cost_usd = null; if (!costLost) report.unknown_cost_calls++;
        if (!costLost) observation?.settled({purpose, artifact: `call-${callCount}/result.json`, seconds: (Date.now() - callStarted) / 1000, result: null});
        throw new Error('Protected contract/prompt artifacts changed');
      }
    }
    observation?.settled({purpose, artifact: `call-${callCount}/result.json`, seconds: (Date.now() - callStarted) / 1000, result: reply});
    previous = `${id}-reply`;
    log.event('reply', {id, status: reply.status, seconds: (Date.now() - callStarted) / 1000, cost_usd: reply.reported_cost_usd, model: reply.model ?? null, ...(reply.command_seconds ? {command_seconds: reply.command_seconds} : {})});
    // The bridge saves the same prompt again; one exact copy is enough.
    const copy = join(run, `call-${callCount}`, 'prompt.txt');
    if (await readFile(copy, 'utf8').catch(() => undefined) === prompt) await rm(copy, {force: true});
    await appendFile(join(run, 'messages.jsonl'), JSON.stringify({id: `${id}-reply`, sender: role, recipient: 'controller', parents: [id], reply}) + '\n');
    await appendFile(report.transcript, `### ${role} → Controller\n\n\`\`\`json\n${JSON.stringify(reply, null, 2)}\n\`\`\`\n\n`);
    if (reply.reported_cost_usd === null) report.unknown_cost_calls++;
    else report.known_cost_usd += reply.reported_cost_usd;
    report.cost_usd = report.unknown_cost_calls ? null : report.known_cost_usd;
    emit({message: 'Cost updated', progress: {type: 'spent', spent: {known_usd: report.known_cost_usd, unknown_calls: report.unknown_cost_calls}, allowance_usd: settings.limits.allowance_usd}});
    if (reply.status !== 'ok') {
      report.status = (reply.status === 'timeout' || reply.status === 'limit_reached') ? 'limit_reached' : reply.status === 'blocked' ? 'blocked' : reply.status === 'interrupted' ? 'interrupted' : 'error';
      report.reason = reply.status === 'timeout' && remaining() <= 10 ? `The run reached its time limit of ${spokenMinutes(settings.limits.run_seconds)} during this call, which timed out` : reply.reason ?? 'Runtime did not return a successful reply';
      if (report.status !== 'interrupted') log.error(Object.assign(new Error(report.reason), {kind: reply.status === 'blocked' ? 'runtime_unavailable' : reply.status, stack: undefined}), {terminal: true, ref: `call-${callCount}/stdout.jsonl`});
      return null;
    }
    const unknown = accountingNotice(reply);
    if (unknown) {emit({message: `Accounting: ${unknown}`}); if (!report.gaps.includes(unknown)) report.gaps.push(unknown);}
    return reply;
  }

  const requestArtifact: ContextArtifact = {artifact: join(run, 'request.yml'), selector: 'request', delivery: 'inline'};
  const contractArtifact: ContextArtifact = {artifact: join(run, 'execution-contract.txt'), selector: 'all', delivery: 'inline'};
  const specArtifact: ContextArtifact = {artifact: join(run, 'spec.yml'), selector: 'all', delivery: 'inline'};
  const addendumArtifact: ContextArtifact = {artifact: addendumPath, selector: 'all', delivery: 'inline'};

  let browser: BrowserSession | undefined;
  let server: ProjectServer | undefined;
  let browserPlan: BrowserPlan | undefined;
  let captures = 0;
  const browserSummary = (records = report.browserEvidence ?? [], stage?: 'before' | 'after') => {
    const currentStage = stage ?? (records.some(record => record.round === round && record.stage === 'after') ? 'after' : 'before');
    const currentRound = currentStage === 'after' ? round : Math.max(0, ...records.filter(record => record.stage === 'before').map(record => record.round));
    return browserEvidenceSummary(records, currentRound, currentStage, report.browserBlocker);
  };
  let baseContext = '';
  let baseInventory: string[] = [];
  const baseArtifacts: ContextArtifact[] = [];
  try {
    if (!existingSource) await mkdir(workspace);
    await mkdir(specWork);
    await writeFile(join(run, 'request.yml'), stringify({name, request, ...(baseApp ? {baseApp} : {}), ...(externalProject ? {externalProject} : {})}));
    await writeFile(join(run, 'settings.yml'), stringify(deps.demo ? {...settings, runtime: 'scripted demo'} : settings));
    await writeFile(join(run, 'execution-contract.txt'), execution);
    if (deps.previousContract) await writeFile(join(run, 'previous-contract.txt'), deps.previousContract);
    await writeFile(report.transcript, `# Machina handoffs\n\nRuntime: ${deps.demo ? 'scripted demo agents' : settings.runtime}\n\n`);
    if (deps.chat) await keepChat(deps.chat, `### Agreed brief\n\n${request}`);
    if (existingSource) {
      signal.throwIfAborted();
      emit({message: 'Preparing existing app source and assets'});
      const baseline = externalProject ?? join(run, 'base-source');
      if (!externalProject) {await snapshot(existingSource, baseline); await snapshot(baseline, workspace);}
      const bundle = await sourceBundle(baseline, 100_000, [], externalProject ? request : '');
      baseInventory = bundle.inventory;
      baseContext = recovery ? recovery.initialContext : deps.initialContext ?? prompts.render('existing-app', {source: bundle.text, omissions: omissionSummary(bundle)});
      const contextFile = join(run, 'base-context.txt');
      await writeFile(contextFile, baseContext);
      const provenance = join(run, 'base-app.yml');
      await writeFile(provenance, stringify({...baseApp, ...(externalProject ? {externalProject} : {}), ...(externalProject ? {} : {snapshot: baseline}), included: bundle.included, omitted: bundle.omitted}));
      protectedFiles.push(contextFile, provenance);
      baseArtifacts.push({artifact: contextFile, selector: 'all', delivery: 'inline'});
    }
    emit({message: recovery ? 'Reusing the approved contract; no contract analysis call' : existingSource ? 'Specifier: planning changes to the existing app' : 'Specifier: defining the contract', progress: {type: 'contract', improving: Boolean(existingSource)}});
    const specified = recovery ? {reply: recovery.spec} : await call('specifier', 'contract', prompts.render('specifier-contract', {policy: prompts.render(externalProject ? 'external-policy' : 'policy', {}), execution_contract: execution, request, previous_contract: deps.previousContract ?? '', existing_app: baseContext}), wireSchema(existingSource ? ImprovementSpec : Spec), [requestArtifact, contractArtifact, ...baseArtifacts]);
    if (!specified) return finish();
    const spec = Spec.parse(specified.reply);
    if (externalProject && spec.criteria.some(criterion => !['source', 'browser'].includes(criterion.verification))) throw new Error('External projects support source review and browser verification; automatic builds and test scripts are not enabled.');
    if (existingSource && !recovery && !spec.change_plan) throw new Error('Existing-app contract must include a change plan before implementation');
    if (spec.change_plan) {
      if (existingSource && !recovery) validatePlanPaths(spec.change_plan, baseInventory);
      report.changePlan = spec.change_plan;
      const planFile = join(run, 'change-plan.yml');
      await writeFile(planFile, stringify(spec.change_plan)); protectedFiles.push(planFile);
    }
    if (new Set(spec.criteria.map(c => c.id)).size !== spec.criteria.length) throw new Error('Duplicate criterion IDs');
    const specYaml = stringify(spec);
    const specPath = join(run, 'spec.yml'); await writeFile(specPath, specYaml); protectedFiles.push(specPath);
    if (recovery) {
      await writeFile(join(run, 'recovery.yml'), stringify({resumedFrom: recovery.report.runDirectory, source: recovery.source, priorStatus: recovery.report.status, priorReason: recovery.report.reason, mode: recovery.submission ? 'verification-first' : 'continue-implementation'}));
      await appendFile(report.transcript, `## Recovery attempt\n\nResumes ${recovery.report.runDirectory}. Rechecking current source; previous execution evidence is historical, not a current pass.\n\n`);
    }
    const specIds = spec.criteria.map(c => c.id);
    // The Builder reads files itself and reviews see current source, so neither needs the whole
    // starting context: only its inventory and the sections for the files concerned.
    const plannedPaths = spec.change_plan?.changes.flatMap(change => change.paths) ?? [];
    const narrowed = (selector: string) => baseArtifacts.map(artifact => ({...artifact, selector}));
    report.criteria = spec.criteria;
    const requiredChecks = spec.criteria.some(c => c.verification === 'test') ? ['test' as const] : [];

    // Reuse-the-contract gate: the operator sees the scope/estimate and decides
    // whether to build. The paid contract call above is already recorded; Proceed
    // continues from this same contract without a second Specifier call.
    let approved: Approval = true;
    if (deps.confirm) {
      clock.pause(); // reading the contract must not use up the run's time limit
      try {
        approved = await deps.confirm({...(recovery ? {resuming: recovery.report.runDirectory} : {}), ...(externalProject ? {browserVerification: 'automatic' as const} : {}), overview: spec.overview, criteria: spec.criteria, assumptions: spec.assumptions, changePlan: spec.change_plan,
          spent: {known_usd: report.known_cost_usd, unknown_calls: report.unknown_cost_calls}, ...(deps.chat ? {chatted: true} : {}), ...(spec.change_plan ? {planFile: join(run, 'change-plan.yml')} : {})});
      } finally {clock.resume();}
    }
    log.event('decision', {approved: Boolean(approved), asked: Boolean(deps.confirm)});
    if (!approved) {
      report.status = 'interrupted';
      report.reason = 'Operator reviewed the contract and estimate and cancelled before building. The contract call was recorded; no build was attempted.';
      return finish();
    }

    if (typeof approved === 'object') {
      await keepChat(approved.chat, 'The operator then approved the contract as it was.');
      protectedFiles.push(join(run, 'chat', 'chat.yml'));
      emit({message: 'Cost updated', progress: {type: 'spent', spent: {known_usd: report.known_cost_usd, unknown_calls: report.unknown_cost_calls}, allowance_usd: settings.limits.allowance_usd}});
    }
    emit({message: 'Contract ready', progress: {type: 'approved', criteria: spec.criteria.length, byOperator: Boolean(deps.confirm), waited: clock.waited() * 1000}});

    const browserIds = externalProject ? spec.criteria.filter(criterion => criterion.verification === 'browser').map(criterion => criterion.id) : [];
    const browserNote = (message: string) => emit({message, progress: {type: 'step', round: Math.max(1, round), limit: cycles, step: 'check', note: message}});
    function emitBrowserStatus(): void {
      const current = (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === round && record.stage === 'after');
      const failed = current.filter(record => record.outcome === 'failed' && record.purpose !== 'readiness');
      const blocked = current.filter(record => record.outcome === 'blocked');
      const failures = (failed.length ? failed : blocked).map(browserCheckSummary);
      if (report.browserBlocker) failures.unshift(report.browserBlocker);
      emit({message: 'Browser verification complete', progress: {type: 'checked', round, passed: !report.browserBlocker && !failed.length && !blocked.length && current.some(record => record.outcome === 'passed' && record.purpose !== 'readiness'),
        summary: report.browserBlocker ? 'Browser verification blocked' : failed.length ? `Browser: ${failed.length} failed${blocked.length ? ` · ${blocked.length} blocked` : ''}` : blocked.length || !current.some(record => record.outcome === 'passed') ? 'Browser evidence incomplete' : 'Browser assertions checked', failures}});
    }
    const requiredWidths = requiredBrowserWidths(spec.criteria);
    const assertCoverage = (plan: BrowserPlan) => {
      validateBrowserPlan(plan, browserIds);
      const seen = new Set([...plan.pages.map(page => page.width), ...(report.browserEvidence ?? []).filter(record => record.round === round && record.stage === 'after' && !record.superseded).map(record => record.viewport.width)]);
      const missing = requiredWidths.filter(width => !seen.has(width));
      if (missing.length) throw new Error(`Browser plan must cover contracted viewport widths: ${missing.join(', ')}`);
    };
    async function planBrowser(source: string, feedback = ''): Promise<'ready' | 'unchanged' | 'invalid' | null> {
      let correction = feedback ? `\nReviewer feedback to resolve: ${feedback}` : '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = await call('specifier', 'browser_plan', prompts.render('browser-plan', {request, contract: specYaml, source, browser_criteria: stringify(spec.criteria.filter(criterion => browserIds.includes(criterion.id))), browser_evidence: browserSummary() + correction, required_viewports: requiredWidths.join(', ') || 'Use the viewports relevant to the approved criteria'}), browserPlanSchema(browserIds), [requestArtifact, specArtifact]);
        if (!reply) return null;
        try {
          const planned = BrowserPlan.parse(reply.reply); assertCoverage(planned);
          if (feedback && browserPlan && !hasNewBrowserChecks(browserPlan, planned)) {
            browserNote('No new browser checks in the follow-up; retaining the existing evidence and review');
            return 'unchanged';
          }
          browserPlan = planned;
          await writeFile(join(run, `browser-plan-${round}.yml`), stringify(browserPlan));
          return 'ready';
        } catch (error) {
          if (attempt) {report.browserBlocker = `Browser plan is invalid: ${error instanceof Error ? error.message : 'invalid plan'}`; browserNote(report.browserBlocker); return 'invalid';}
          correction = `\nThe previous plan was rejected: ${error instanceof Error ? error.message : 'invalid plan'}. Correct its coverage and limits without changing the approved contract.`;
        }
      }
      return null;
    }
    async function observeBrowser(stage: 'before' | 'after', selectedPages?: number[]): Promise<void> {
      if (!browserPlan || !externalProject) return;
      const started = Date.now();
      // Every attempt is saved whole: merging below drops earlier records of the same check.
      const capture: BrowserCapture = {round, stage, plan: browserPlan, ...(selectedPages ? {selectedPages} : {})}; const captureFile = join(run, `browser-capture-${++captures}.yml`);
      try {
        signal.throwIfAborted();
        const seconds = Math.min(settings.limits.check_seconds, remaining());
        if (seconds <= 0) throw new Error('Run time is exhausted before browser verification');
        const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, seconds * 1000))]);
        server ??= await (deps.server ?? discoverProjectServer)(externalProject, {signal: checkSignal, seconds, note: browserNote});
        capture.server = {url: server.url, pid: server.pid, project: server.project, owned: server.owned};
        browser ??= await (deps.browser ?? openBrowserSession)(server, join(run, 'browser'));
        browserNote(stage === 'before' ? 'Inspecting existing page targets' : selectedPages ? `Retrying ${selectedPages.length} of ${browserPlan.pages.length} browser states after diagnosis` : `Verifying ${browserPlan.pages.length} browser states in Chromium`);
        const evidence = (await browser.run(browserPlan, round, stage, checkSignal, Math.min(seconds, remaining()), selectedPages)).map(record => {
          const existed = record.failureKind === 'application' && record.errorSignature && stage === 'after'
            && report.browserEvidence?.some(before => before.stage === 'before' && before.url === record.url && before.failureKind === 'application' && before.errorSignature === record.errorSignature);
          return existed ? {...record, outcome: 'blocked' as const, purpose: 'readiness' as const,
            actual: `Application error also observed before implementation; no attribution to this change: ${record.actual}`} : record;
        });
        capture.records = evidence; await writeFile(captureFile, stringify(capture));
        const count = (outcome: BrowserObservation['outcome']) => evidence.filter(record => record.outcome === outcome).length;
        log.event('browser', {file: basename(captureFile), stage, passed: count('passed'), failed: count('failed'), blocked: count('blocked'), errors: [...new Set(evidence.flatMap(record => record.error ?? []))].slice(0, 5)});
        report.browserEvidence = mergeBrowserEvidence(report.browserEvidence ?? [], evidence, browserPlan.supersedes);
        report.browserBlocker = undefined;
      } catch (error) {
        if (signal.aborted) signal.throwIfAborted();
        report.browserBlocker = error instanceof Error ? error.message : 'Browser inspection could not complete';
        log.error(error, {ref: basename(captureFile)});
        if (!capture.records) await writeFile(captureFile, stringify({...capture, error: report.browserBlocker}));
        browserNote(`Browser verification blocked: ${report.browserBlocker}`);
      } finally {usage.checks.push({round: Math.max(1, round), seconds: (Date.now() - started) / 1000});}
    }
    async function discoverBrowser(stage: 'before' | 'after' = 'before'): Promise<void> {
      const planned = browserPlan;
      browserPlan = {pages: [{path: '/', width: 1440, height: 900, reduced_motion: false, actions: [], assertions: [{criterion_ids: browserIds, selector: 'body', kind: 'inspect', property: '', expected: '', comparison: 'equals'}]}]};
      browserNote('Exploring rendered targets before planning browser checks');
      await observeBrowser(stage); browserPlan = planned;
    }
    const readinessProblems = (stage: 'before' | 'after') => (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === round && record.stage === stage && record.purpose === 'readiness' && ['failed','blocked'].includes(record.outcome));
    function browserProblems(stage: 'before' | 'after'): BrowserObservation[] {
      const records = (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === round && record.stage === stage);
      const prerequisites = readinessProblems(stage);
      const defects = records.some(record => record.purpose !== 'readiness' && record.outcome === 'failed');
      return prerequisites.length ? prerequisites : stage === 'after' && !defects ? records.filter(record => record.outcome === 'blocked') : [];
    }
    const applicationProblems = () => (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === round && record.stage === 'after' && record.failureKind === 'application');
    // A blocked check gets at most one paid diagnosis per run. A resumed run also counts
    // the attempt it resumes when that attempt already diagnosed the same checks.
    const problemKey = (record: BrowserObservation) => {
      let path = record.url; try {path = new URL(record.url).pathname;} catch { /* keep the recorded URL */ }
      return JSON.stringify([path, record.viewport.width, record.viewport.height, record.reducedMotion, record.checkKey ?? `${record.action}|${record.expected}`]);
    };
    const diagnosed = new Set<string>();
    if (recovery && (await runFileNames(recovery.report.runDirectory).catch(() => [] as string[])).some(name => name.startsWith('browser-diagnosis-'))) {
      for (const record of recovery.report.browserEvidence ?? []) {
        if (!record.superseded && (record.outcome === 'blocked' || (record.purpose === 'readiness' && record.outcome === 'failed'))) diagnosed.add(problemKey(record));
      }
    }
    const undiagnosable = (record: BrowserObservation) => record.failureKind === 'application' || diagnosed.has(problemKey(record)) || record.actual.includes(NO_WEBGL);
    /** Criteria whose current blockers were already diagnosed cannot gain evidence from more calls this run. */
    const exhausted = (id: string) => {
      const problems = browserProblems('after').filter(record => record.criterionIds.includes(id));
      return problems.length > 0 && problems.every(undiagnosable);
    };
    /** Unverifiable browser criteria do not stop implementation or source review; they end unverified. */
    function noteUnresolvedBrowser(stage: 'before' | 'after'): void {
      const blocker = report.browserBlocker ?? browserProblems(stage)[0]?.actual;
      if (blocker) browserNote(`Browser checks remain blocked: ${blocker} Continuing with source review; affected criteria will be reported as not verified in the browser.`);
    }
    function localPageMatches(record: BrowserObservation, page: BrowserPlan['pages'][number]): boolean {
      const state = JSON.stringify([page.path, page.width, page.height, page.reduced_motion, page.actions]);
      return record.state ? record.state === state : new URL(record.url).pathname === page.path && record.viewport.width === page.width
        && record.viewport.height === page.height && record.reducedMotion === page.reduced_motion;
    }
    async function diagnoseReadiness(stage: 'before' | 'after', source: string): Promise<boolean> {
      const problems = browserProblems(stage);
      if (!problems.length || report.browserBlocker) return true;
      if (problems.every(undiagnosable)) {
        browserNote(problems.some(record => record.actual.includes(NO_WEBGL)) ? NO_WEBGL : 'These browser checks were already diagnosed and remain blocked; no further diagnosis call was made');
        return true;
      }
      for (const record of problems) diagnosed.add(problemKey(record));
      const affected = browserPlan!.pages.map((page, index) => ({page, index})).filter(({page}) => problems.some(record =>
        localPageMatches(record, page)));
      const relevant = (report.browserEvidence ?? []).filter(record => record.round === round && record.stage === stage && affected.some(({page}) => localPageMatches(record, page)));
      browserNote(`Diagnosing missing evidence in ${affected.length} browser states; no application edits requested`);
      const reply = await call('specifier', 'browser_diagnosis', prompts.render('browser-readiness', {request, contract: specYaml, source, browser_evidence: browserSummary(relevant, stage), plan: stringify(affected), problems: JSON.stringify(problems.map(({error: _error, ...record}) => record))}), wireSchema(BrowserReadinessDiagnosis), [requestArtifact, specArtifact], relevant);
      if (!reply) return false;
      let selectedPages: number[] = [];
      try {
        const diagnosis = BrowserReadinessDiagnosis.parse(reply.reply);
        selectedPages = diagnosis.states.map(state => state.page);
        if (selectedPages.some(index => !affected.some(item => item.index === index))) throw new Error('Diagnosis must address an affected browser state');
        browserPlan = applyReadinessDiagnosis(browserPlan!, diagnosis, browserIds);
        await writeFile(join(run, `browser-diagnosis-${round}.yml`), stringify({diagnosis, plan: browserPlan}));
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'invalid readiness response';
        await writeFile(join(run, `browser-diagnosis-${round}-invalid.yml`), stringify({reason: detail, response: reply.reply}));
        report.browserBlocker = `Browser diagnosis did not produce valid readiness checks. Existing implementation and acceptance requirements were retained. Existing blocker: ${problems[0]?.actual.slice(0, 500) ?? 'missing browser evidence'}`;
        return true;
      }
      if (selectedPages.length) await observeBrowser(stage, selectedPages);
      else browserNote('Diagnosis added no affected states to retry; retaining the existing browser gap');
      for (const record of browserProblems(stage)) diagnosed.add(problemKey(record));
      return true;
    }
    if (browserIds.length && !recovery) {
      await discoverBrowser(); // Existing references only; acceptance waits for the Builder's submission.
    }

    let addendum = recovery?.addendum ?? '';
    if (addendum) {await writeFile(addendumPath, addendum); protectedFiles.push(addendumPath);}
    // append-only clarification record delivered to later calls
    const reviewReplySchema = deps.trial ? RepairReview : Review; const readReview = (reply: unknown): ReviewSummary => reviewReplySchema.parse(reply);
    /** The last review an agent made, unlike `lastReview`, which can hold failed checks. */
    let earlierReview: ReviewSummary | undefined;
    let lastReview: ReviewSummary | null = null; let lastBuildReason: string | null = null;
    let lastCheckedSource: string | null = null;
    let reviewCorrectionUsed = false;
    let revisionArtifact: string | undefined;
    let lastExternalState: string | undefined;
    const trackedPaths = new Set<string>();
    async function externalState(paths: string[], findings: string, critical: string[]): Promise<string | undefined> {
      for (const path of paths) trackedPaths.add(path);
      const files: [string, string][] = []; let bytes = 0;
      for (const path of [...new Set([...critical, ...trackedPaths])].slice(0,64)) {
        const absolute = resolve(workspace, path);
        if (!absolute.startsWith(workspace + sep)) continue;
        try {
          const canonical = await realpath(absolute); const info = await stat(canonical);
          if (!canonical.startsWith(workspace + sep) || !info.isFile() || info.size > 2_000_000 || bytes + info.size > 8_000_000) continue;
          bytes += info.size; files.push([path, createHash('sha256').update(await readFile(canonical)).digest('hex')]);
        } catch {files.push([path, 'unavailable']);}
      }
      if (critical.some(path => !files.some(([included, hash]) => included === path && /^[a-f0-9]{64}$/.test(hash)))) return undefined;
      return createHash('sha256').update(JSON.stringify([files.sort(([a],[b]) => a.localeCompare(b)), findings])).digest('hex');
    }


    for (let cycle = 1; cycle <= cycles; cycle++) {
      round = cycle;
      const step = (step: Step, note?: string): ProgressEvent => ({type: 'step', round: cycle, limit: cycles, step, note});
      // --- Builder implementation/revision, with inner clarification handling ---
      let submission: SubmissionReply | null = recovery && cycle === 1 ? recovery.submission ?? null : null;
      if (submission) {
        report.selfReported = submission;
        await writeFile(join(run, `builder-self-report-${cycle}.yml`), stringify(submission));
        emit({message: 'Resuming verification of current source; implementation is not repeated', progress: step('check', 'Rechecking current source and evidence')});
      }
      while (!submission) {
        const revision = cycle > 1 && lastReview ? {
          prior_cycle: String(cycle - 1),
          issues: lastReview.issues.map(i => `- ${i}`).join('\n') || '- (none itemized)',
          verdicts: lastReview.criteria.map(c => `- ${c.id}: ${c.verdict} — ${c.evidence}`).join('\n'),
          previous_build: lastBuildReason ?? '',
        } : {prior_cycle: '', issues: '', verdicts: '', previous_build: ''};
        const builderContext: ContextArtifact[] = [requestArtifact, contractArtifact, specArtifact, ...narrowed('inventory+planned')];
        if (addendum) builderContext.push(addendumArtifact);
        if (cycle > 1) builderContext.push({artifact: revisionArtifact ?? join(run, `review-${cycle - 1}.yml`), selector: 'issues+verdicts', delivery: 'inline'});
        emit({message: `Builder: implementing — cycle ${cycle}/${cycles}`, progress: step('build')});
        const built = await call('builder', cycle > 1 ? 'revision' : 'implementation', prompts.render(externalProject ? 'external-builder' : 'builder', {execution_contract: execution, request, contract: specYaml, existing_app: contextFor(baseContext, plannedPaths), clarifications: addendum, ...revision, browser_evidence: browserSummary(), verification_plan: browserPlan ? stringify(browserPlan) : '',
          model_limit: spokenMinutes(settings.limits.agent_seconds), command_limit: spokenMinutes(commandSeconds(settings)), repair: deps.trial ? 'yes' : '', earlier_work: cycle === 1 ? deps.continueFrom?.work ?? '' : ''}), wireSchema(Submission), builderContext);
        if (!built) return finish();
        const parsed = Submission.parse(built.reply);
        await writeFile(join(run, `builder-self-report-${cycle}.yml`), stringify(parsed));
        report.selfReported = parsed;
        if (parsed.status === 'question') {
          if (report.questions_used >= questions) {
            report.status = 'limit_reached'; report.reason = `Clarification limit of ${questions} reached; the Builder question was not answered and no answer was invented`; return finish();
          }
          report.questions_used++;
          emit({message: `Builder → Specifier: clarification ${report.questions_used}/${questions}`, progress: step('build', `Builder asked: "${parsed.question.slice(0, 160)}"`)});
          const answer = await call('specifier', 'clarification', prompts.render('specifier-clarify', {request, contract: specYaml, clarifications: addendum, question: parsed.question, existing_app: baseContext}), wireSchema(Clarification), [requestArtifact, specArtifact, ...baseArtifacts, ...(addendum ? [addendumArtifact] : [])]);
          if (!answer) return finish();
          const clarified = Clarification.parse(answer.reply);
          if (clarified.status === 'blocked') {
            report.status = 'blocked'; report.reason = `Specifier blocked a scope-changing clarification: ${clarified.reason}. Deferred for user review; no in-run prompt.`; return finish();
          }
          addendum += `${addendum ? '\n\n' : ''}## Clarification ${report.questions_used}\nQ (criterion ${parsed.question}): ${parsed.question}\nA (${clarified.criteria.join(', ') || 'no criterion cited'}): ${clarified.answer}\n`;
          await writeFile(addendumPath, addendum);
          if (!protectedFiles.includes(addendumPath)) protectedFiles.push(addendumPath);
          emit({message: `Specifier → Builder: clarification answered`});
          continue; // re-call the Builder in the same cycle with the addendum
        }
        if (parsed.status === 'blocked') {
          report.status = 'blocked'; report.reason = `Builder blocked: ${parsed.reason}`; return finish();
        }
        submission = parsed; break; // ready_for_review
      }

      // --- Factory-observed install/build on a source snapshot ---
      if (remaining() <= 0 || settings.limits.allowance_usd - report.known_cost_usd < settings.limits.minimum_call_usd) {
        report.status = 'limit_reached'; report.reason = 'Remaining time or known reported-cost allowance is insufficient to check the build before review'; return finish();
      }
      emit({message: externalProject ? 'Reading project source for review' : 'Checking: source snapshot, build and focused automated checks', progress: step('check', externalProject ? browserIds.length ? 'Reading source and verifying the rendered app' : 'Reading source; no build or tests run' : undefined)});
      const previousSource = lastCheckedSource;
      const checkStarted = Date.now();
      const observed = externalProject ? {
        passed: true, buildPassed: null, checks: [] as FactoryCheck[],
        reason: 'Source review only; no installation, build or tests were run.', snapshot: null,
        directory: workspace, dist: null, commands: [] as CommandResult[],
      } : await check(workspace, run, Math.min(settings.limits.check_seconds, remaining()), signal, cycle, requiredChecks)
        .finally(() => usage.checks.push({round: cycle, seconds: (Date.now() - checkStarted) / 1000}));
      await writeFile(join(run, `check-${cycle}.yml`), stringify(observed));
      log.event('check', {file: `check-${cycle}.yml`, passed: observed.passed, reason: observed.reason});
      report.build = observed.dist; report.reviewedSource = observed.snapshot; report.buildPassed = externalProject ? null : observed.buildPassed ?? observed.passed;
      report.checks = observed.checks ?? [{kind: 'build', passed: observed.passed, command: ['npm', 'run', 'build'], log: observed.commands.at(-1)?.log ?? null, reason: observed.reason}];
      if (existingSource && !externalProject) {
        report.sourceChanges = await sourceChanges(join(run, 'base-source'), observed.snapshot!);
        const diffFile = join(run, `source-diff-${cycle}.yml`);
        await writeFile(diffFile, stringify(report.sourceChanges)); protectedFiles.push(diffFile);
      }
      lastBuildReason = observed.reason; lastCheckedSource = observed.snapshot;
      await appendFile(report.transcript, `## Factory-observed check (cycle ${cycle})\n\n${stringify(observed)}\n`);
      emit({message: externalProject ? observed.reason : `Factory checks: ${report.checks.map(c => `${c.kind} ${c.passed ? 'passed' : 'FAILED'}`).join(' · ')}`, progress: {type: 'checked', round: cycle, ...(externalProject ? {passed: true, summary: 'Source review only', failures: []} : describeChecks(report.checks))}});
      if (observed.commands.some(c => c.timed_out) || remaining() <= 0) {
        report.status = 'limit_reached'; report.reason = `${observed.reason}. Factory checks timed out; run stopped without review.`; return finish();
      }

      let trial: Trial | undefined;
      if (deps.trial) {
        const started = Date.now();
        trial = await deps.trial(cycle, signal, text => emit({message: text, progress: step('check', text)})).finally(() => usage.checks.push({round: cycle, seconds: (Date.now() - started) / 1000}));
        const file = `trial-${cycle}.yml`; await writeFile(join(run, file), stringify(trial)); protectedFiles.push(join(run, file));
        report.trial = {passed: trial.passed, summary: trial.summary}; report.cycles_used = cycle;
        log.event('check', {file, passed: trial.passed, reason: trial.summary});
        emit({message: trial.summary, progress: {type: 'checked', round: cycle, passed: trial.passed, summary: trial.summary, failures: trial.failures}});
        if (cycle > 1 && !trial.edits) {report.status = 'blocked'; report.reason = 'No progress: the Builder changed nothing in this round. Stopped before another paid call.'; return finish();}
        if (!trial.passed) {
          report.review = null;
          lastReview = {status: 'revise', issues: trial.details, criteria: spec.criteria.map(({id}) => ({id, verdict: 'uncertain' as const, gap: 'source' as const, evidence: 'Not reviewed in this round, because the checks above failed first'}))};
          revisionArtifact = join(run, file);
          if (cycle >= cycles) {report.status = 'limit_reached'; report.reason = `Round limit of ${cycles} reached. ${trial.summary}. No paid review was made of this round.`; return finish();}
          emit({message: `${trial.summary}; returning it to the Builder without a paid review`, progress: {type: 'rejected', round: cycle, summary: trial.summary, failures: trial.failures}});
          continue;
        }
      }
      if (browserIds.length) {
        if (!browserPlan) {
          browserPlan = recovery?.browserPlan ? {...recovery.browserPlan, supersedes: []} : undefined;
          if (browserPlan) {try {if (browserPlan.pages.some(page => page.assertions.some(assertion => assertion.kind !== 'inspect' && !assertion.purpose))) throw new Error('Legacy browser checks need readiness classification'); assertCoverage(browserPlan);} catch {browserPlan = undefined;}}
          if (!browserPlan) {
            await discoverBrowser('after');
            if (!report.browserBlocker && !applicationProblems().length) {
              const current = await sourceBundle(workspace, 100_000, [...submission.changed_files, ...(spec.change_plan?.changes.flatMap(change => change.paths) ?? [])], request, {followUp: true, related: true});
              if (await planBrowser(current.text) === null) return finish();
            }
          } else await writeFile(join(run, `browser-plan-${cycle}.yml`), stringify(browserPlan));
        }
        if (!applicationProblems().length) await observeBrowser('after');
        if (browserProblems('after').some(record => !undiagnosable(record)) && !report.browserBlocker) {
          const plannedPaths = spec.change_plan?.changes.flatMap(change => change.paths) ?? [];
          const diagnosticSource = await sourceBundle(workspace, 100_000, [...submission.changed_files, ...plannedPaths], request, {followUp: true, related: true});
          if (!await diagnoseReadiness('after', diagnosticSource.text)) return finish();
        }
        emitBrowserStatus();
        noteUnresolvedBrowser('after');
      }

      // --- Specifier review over the bounded source bundle + observed build ---
      const focus = externalProject ? [...submission.changed_files, ...(spec.change_plan?.changes.flatMap(change => change.paths) ?? [])] : [...(report.sourceChanges?.modified ?? []), ...(report.sourceChanges?.added ?? [])];
      const query = externalProject ? reviewQuery(request, submission) : '';
      const source = externalProject ?? observed.snapshot!; const bundle = await sourceBundle(source, 100_000, focus, query);
      await writeFile(join(run, `bundle-${cycle}.yml`), stringify({budget: bundle.budget, used: bundle.used, included: bundle.included, omitted: bundle.omitted, manifests: bundle.manifests}));
      if (externalProject) {
        const failed = (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === cycle && record.stage === 'after' && record.purpose !== 'readiness' && record.outcome === 'failed');
        if (failed.length) {
          const findings = failed.map(record => JSON.stringify([record.criterionIds, record.action, record.expected, record.actual])).sort().join('\n');
          const state = await externalState([...focus, ...bundle.included.map(entry => entry.path)], findings, submission.changed_files);
          if (state && lastExternalState === state) {report.status = 'blocked'; report.reason = 'No progress: inspected source and acceptance failures are unchanged. No further implementation or review was requested.'; report.cycles_used = cycle; return finish();}
          lastExternalState = state;
          lastReview = {status: 'revise', criteria: spec.criteria.map(criterion => {
            const failure = failed.find(record => record.criterionIds.includes(criterion.id));
            return {id: criterion.id, verdict: failure ? 'unmet' as const : 'uncertain' as const, gap: failure ? 'none' as const : criterion.verification === 'browser' ? 'browser' as const : 'source' as const,
              evidence: failure ? `Factory acceptance check ${failure.action}: expected ${failure.expected}, observed ${failure.actual}` : 'Formal review has not started; finish the failed self-checks first'};
          }), issues: failed.map(record => `${record.criterionIds.join(', ')}: ${record.action}; expected ${record.expected}, observed ${record.actual}`)};
          revisionArtifact = join(run, `verification-${cycle}.yml`);
          await writeFile(revisionArtifact, stringify({phase: 'implementation-self-check', findings: lastReview}));
          report.cycles_used = cycle; report.review = null;
          if (cycle >= cycles) {report.status = 'limit_reached'; report.reason = 'Implementation self-check limit reached; formal review was not started and no acceptance was claimed'; return finish();}
          emit({message: 'Acceptance self-checks found defects; returning them to implementation before formal review', progress: {type: 'rejected', round: cycle, summary: 'Acceptance self-checks failed', failures: failed.map(browserCheckSummary)}});
          continue;
        }
      }
      if (outOfRoom()) {
        report.status = 'limit_reached'; report.reason = 'Call count, time or known reported-cost allowance is exhausted before the Specifier review'; return finish();
      }
      emit({message: `Specifier: reviewing — cycle ${cycle}/${cycles}`, progress: step('review')});
      const buildSummary = `status: ${observed.passed ? 'passed' : 'failed'}\nreason: ${observed.reason}\ncommands:\n${observed.commands.map(c => `  - ${c.command.join(' ')} → exit ${c.exit_code}${c.timed_out ? ' (timed out)' : ''}`).join('\n') || '  (none)'}`;
      const sourceNeeds = (left: number, results: NeedResult[] = []) => prompts.render('source-needs', {requests_left: left ? String(left) : '', results: results.map(need => `- ${needLine(need)}`).join('\n')});
      const reviewInputs = {
        criterion_ids: specIds.join(', '), contract: specYaml, clarifications: addendum,
        builder_report: stringify({...(recovery && cycle === 1 ? {provenance: 'Historical Builder submission from the previous attempt; inspect current source and refreshed evidence, not its claims'} : {}), summary: submission.summary, changed_files: submission.changed_files, commands: submission.commands, outcomes: submission.outcomes, gaps: submission.gaps}),
        build_summary: buildSummary, checks: stringify(report.checks),
        prior_review: '', source_needs: sourceNeeds(MAX_SOURCE_RETRIEVALS), source_changes: report.sourceChanges ? stringify(report.sourceChanges) : '', source: bundle.text, existing_app: contextFor(baseContext, focus), browser_evidence: browserSummary(),
      };
      const renderReview = (): string => prompts.render(externalProject ? 'external-specifier-review' : 'specifier-review', reviewInputs)
        + (trial ? `\n\n${prompts.render('self-heal-review', {results: trial.results, edits: trial.edits, previous: earlierReview ? stringify(earlierReview) : ''})}` : '');
      let reviewPrompt = renderReview();
      const reviewContext: ContextArtifact[] = [requestArtifact, specArtifact, ...narrowed('inventory+focus'), ...(addendum ? [addendumArtifact] : []), {artifact: join(run, `check-${cycle}.yml`), selector: 'all', delivery: 'inline'}, {artifact: join(run, `bundle-${cycle}.yml`), selector: 'included+inventory', delivery: 'inline'}];
      let reviewReply = await call('specifier', 'review', reviewPrompt, wireSchema(reviewReplySchema), reviewContext);
      if (!reviewReply) return finish();
      let review = readReview(reviewReply.reply);
      assertReviewCoverage(spec.criteria, review);
      let scopeErrors = reviewScopeErrors(spec.criteria, review);
      if (scopeErrors.length && !reviewCorrectionUsed) {
        await writeFile(join(run, `review-scope-error-${cycle}.yml`), stringify({review, scopeErrors}));
        reviewCorrectionUsed = true;
        emit({message: 'Correcting an out-of-scope review; no implementation or build is repeated', progress: step('review', 'Specifier is correcting its review')});
        reviewReply = await call('specifier', 'review_correction', prompts.render('specifier-review-correction', {review_prompt: reviewPrompt, scope_errors: scopeErrors.join('\n')}), wireSchema(reviewReplySchema), reviewContext);
        if (!reviewReply) return finish();
        review = readReview(reviewReply.reply); assertReviewCoverage(spec.criteria, review); scopeErrors = reviewScopeErrors(spec.criteria, review);
      }
      if (scopeErrors.length) {
        report.status = 'blocked'; report.reason = `Review could not respect the approved verification contract: ${scopeErrors.join('; ')}. No further implementation was started.`;
        return finish();
      }
      // Preserve a valid review even if an evidence-retrieval call later fails.
      report.review = review; report.cycles_used = cycle;
      await writeFile(join(run, `review-${cycle}.yml`), stringify(review));
      // Missing source is a retrieval problem, not a task for the operator. The reviewer may ask again while that brings
      // something new, up to MAX_SOURCE_RETRIEVALS per round; the time and cost limits still apply.
      let supplied = bundle; let reviewArtifacts = reviewContext; const delivered: NeedResult[] = [];
      for (let passes = 0; lacksSource(review); passes++) {
        const found = await followUpSource(source, review, supplied, reviewQuery(request, submission), delivered);
        const stop = !found?.usable ? 'nothing_new' as const : passes === MAX_SOURCE_RETRIEVALS ? 'requests_used' as const : outOfRoom() ? 'run_limit' as const : undefined;
        await writeFile(join(run, requestsFile(cycle)), stringify({passes, stop: stop ?? 'settled', delivered, open: found?.needs ?? []} satisfies SourceRequests));
        if (stop) {
          const gap = {nothing_new: `${passes ? 'A further source request' : 'Bounded source retrieval'} could not add requested evidence while retaining support for the completed review; no repeat review was made.`,
            requests_used: `The reviewer still lacked source after ${MAX_SOURCE_RETRIEVALS} requests, the most one round allows.`, run_limit: 'The reviewer still lacked source, but too little of the time, calls or cost allowance was left to review again.'}[stop];
          report.gaps.push(gap); emit({message: gap}); break;
        }
        const {bundle: recovered, needs} = found!; const files = contextFiles(cycle, passes + 1);
        emit({message: 'Retrieving missing source for the reviewer', progress: step('review', 'Reading missing source; no implementation rerun')});
        await writeFile(join(run, files.review), stringify(review));
        const metadata = stringify({budget: recovered.budget, used: recovered.used, included: recovered.included, omitted: recovered.omitted});
        for (const name of [files.latest, files.pass]) await writeFile(join(run, name), metadata);
        // The next request replaces the latest file, so the call refers to the copy that stays.
        reviewArtifacts = [...reviewContext, {artifact: join(run, files.pass), selector: 'included+ranges', delivery: 'inline'}];
        supplied = recovered; delivered.push(...needs.filter(need => need.targets.length));
        Object.assign(reviewInputs, {source: recovered.text, prior_review: stringify(review), source_needs: sourceNeeds(MAX_SOURCE_RETRIEVALS - passes - 1, needs)});
        reviewPrompt = renderReview();
        reviewReply = await call('specifier', 'review_context', reviewPrompt, wireSchema(reviewReplySchema), reviewArtifacts);
        if (!reviewReply) return finish();
        review = readReview(reviewReply.reply); assertReviewCoverage(spec.criteria, review);
        scopeErrors = reviewScopeErrors(spec.criteria, review);
        if (scopeErrors.length) {report.status = 'blocked'; report.reason = `Review could not respect the approved verification contract: ${scopeErrors.join('; ')}.`; return finish();}
        // Saved before any further call, so a failed one does not lose it.
        report.review = review; await writeFile(join(run, `review-${cycle}.yml`), stringify(review));
        await writeFile(join(run, requestsFile(cycle)), stringify({passes: passes + 1, stop: 'settled', delivered, open: []} satisfies SourceRequests));
      }
      if (browserIds.length && !report.browserBlocker && (review.criteria.some(criterion => criterion.gap === 'browser' && !exhausted(criterion.id))
          || report.browserEvidence?.some(record => !record.superseded && record.round === cycle && record.stage === 'after' && record.outcome === 'blocked' && !record.criterionIds.every(exhausted)))) {
        browserNote('Collecting missing browser evidence before completing review');
        const canFollow = await planBrowser(reviewInputs.source, JSON.stringify(review));
        if (canFollow === 'ready' && !report.browserBlocker) {
          await observeBrowser('after');
          emitBrowserStatus();
          reviewInputs.browser_evidence = browserSummary();
          reviewInputs.prior_review = stringify(review);
          reviewPrompt = renderReview();
          reviewReply = await call('specifier', 'review_browser', reviewPrompt, wireSchema(reviewReplySchema), reviewArtifacts);
          if (!reviewReply) return finish();
          review = readReview(reviewReply.reply); assertReviewCoverage(spec.criteria, review);
          scopeErrors = reviewScopeErrors(spec.criteria, review);
          if (scopeErrors.length) {report.status = 'blocked'; report.reason = `Browser follow-up review violated the contract: ${scopeErrors.join('; ')}`; return finish();}
        } else if (canFollow === null) return finish();
      }
      await writeFile(join(run, `agent-review-${cycle}.yml`), stringify(review));
      for (const criterion of review.criteria) {
        if (criterion.verdict === 'uncertain' && criterion.gap === 'tests') {
          criterion.verdict = 'unmet'; criterion.gap = 'none'; review.status = 'revise';
          review.issues.push(`${criterion.id}: add the missing focused assertions: ${criterion.evidence}`);
        }
      }
      const failedChecks = report.checks.filter(check => !check.passed);
      for (const failed of failedChecks) {
        review.status = 'revise'; review.issues.push(`Factory ${failed.kind} check failed: ${failed.reason}`);
        for (const criterion of review.criteria) {
          const expected = spec.criteria.find(c => c.id === criterion.id);
          if (expected?.verification === failed.kind) {criterion.verdict = 'unmet'; criterion.gap = 'none'; criterion.evidence = `Factory-observed ${failed.reason}. ${(failed.output ?? '').slice(-1600)}; log: ${failed.log ?? 'no command was run'}`;}
        }
      }
      for (const criterion of review.criteria) {
        if (spec.criteria.find(c => c.id === criterion.id)?.verification !== 'browser') continue;
        if (!externalProject) {
          if (criterion.verdict !== 'unmet') {
            criterion.verdict = 'uncertain'; criterion.gap = 'browser';
            criterion.evidence = 'Browser verification for generated apps is outside this execution path; Builder claims do not establish browser evidence.';
            review.status = 'revise';
          }
          continue;
        }
        const evidence = (report.browserEvidence ?? []).filter(record => !record.superseded && record.round === cycle && record.stage === 'after' && record.criterionIds.includes(criterion.id));
        const failed = evidence.find(record => record.outcome === 'failed' && record.purpose !== 'readiness');
        const blocked = report.browserBlocker || evidence.find(record => record.outcome === 'blocked' || (record.purpose === 'readiness' && record.outcome === 'failed'))?.actual;
        if (failed) {
          criterion.verdict = 'unmet'; criterion.gap = 'none';
          criterion.evidence = `Factory-observed ${failed.action}: expected ${failed.expected}, observed ${failed.actual}; ${failed.id}`;
          review.issues.push(`${criterion.id}: ${criterion.evidence}`); review.status = 'revise';
        } else if (blocked || !evidence.some(record => record.outcome === 'passed' && record.purpose !== 'readiness')) {
          criterion.verdict = 'uncertain'; criterion.gap = 'browser';
          criterion.evidence = blocked || 'No current-round browser assertion establishes this criterion; Builder claims are not browser evidence.';
          review.status = 'revise';
        }
      }
      revisionArtifact = undefined;
      const previousReview = lastReview;
      report.review = review; lastReview = review;
      report.cycles_used = cycle;
      await writeFile(join(run, `review-${cycle}.yml`), stringify(review));
      const metIds = new Set(review.criteria.filter(c => c.verdict === 'met').map(c => c.id));
      const allMet = specIds.every(id => metIds.has(id));
      if (trial) {
        const blocking = blockingObjections(review, earlierReview); earlierReview = review;
        const left = review.criteria.filter(criterion => criterion.verdict !== 'met' && !blocking.includes(criterion));
        report.notes = left.map(criterion => `${criterion.id}: ${criterion.evidence}`);
        if (!blocking.length) {
          report.status = 'agent_reviewed';
          report.reason = `${trial.summary}. ${left.length ? `The reviewer noted ${left.length} other ${left.length === 1 ? 'point' : 'points'}, not worth another paid round.` : 'The agent review accepted every criterion.'}`;
          return finish();
        }
        // Only what is worth fixing goes back to the Builder.
        lastReview = {...review, criteria: review.criteria.filter(criterion => !left.includes(criterion)), issues: review.issues.filter(issue => !left.some(({id}) => issue.includes(id)) || blocking.some(({id}) => issue.includes(id)))};
        revisionArtifact = join(run, `revision-${cycle}.yml`); await writeFile(revisionArtifact, stringify(lastReview));
      }
      if (review.status === 'accepted' && allMet && observed.passed) {
        report.status = 'agent_reviewed';
        report.reason = externalProject ? `Agent review accepted all ${specIds.length} criteria${browserIds.length ? " with factory-observed browser assertions" : " through source review"}. No builds or tests were run.` : `Accepted agent review with all ${specIds.length} criteria met and passing required factory checks under the approved evidence methods.`;
        return finish();
      }
      if (observed.passed && verificationOnly(review)) {
        report.status = 'verification_needed';
        report.verificationNeeded = review.criteria.filter(c => c.verdict === 'uncertain').map(c => ({
          id: c.id, description: spec.criteria.find(criterion => criterion.id === c.id)!.description, evidence: c.evidence,
        }));
        const unconfirmed = review.criteria.filter(c => c.verdict === 'uncertain' && c.gap === 'browser' && externalProject).map(c => c.id);
        report.reason = `${externalProject ? 'Source reviewed' : 'Build passed'}; ${report.verificationNeeded.length} criteria need verification evidence and none are marked unmet.${unconfirmed.length ? ` Not confirmed in the browser: ${unconfirmed.join(', ')}; each lists its recorded blocker.` : ''} Further code revisions were not started for missing evidence.`;
        emit({message: `Review ready: ${report.verificationNeeded.length} verification checks pending; code revision loop stopped`});
        return finish();
      }
      if (observed.passed && allMet) {
        report.status = 'blocked';
        report.reason = 'Review requested revision while marking every criterion met. Resolve the contradictory review before making further code changes.';
        return finish();
      }
      if (externalProject) {
        const findings = review.criteria.map(criterion => `${criterion.id}:${criterion.verdict}:${criterion.gap ?? 'none'}`).sort().join('|');
        const state = await externalState([...focus, ...bundle.included.map(entry => entry.path)], findings, submission.changed_files);
        if (state && lastExternalState === state) {report.status = 'blocked'; report.reason = 'No progress: inspected source and review findings are unchanged. Stopped before another Builder call.'; return finish();}
        lastExternalState = state;
      }
      if (cycle < cycles && report.buildPassed && previousReview && previousSource) {
        const verdicts = (value: ReviewSummary) => value.criteria.map(c => `${c.id}:${c.verdict}`).sort().join('|');
        if (verdicts(previousReview) === verdicts(review) && await workspaceMatchesBuild(observed.snapshot!, previousSource) === true) {
          report.status = 'blocked';
          report.reason = `No progress after ${cycle} cycles: checked source and criterion verdicts are unchanged. Stopped before another Builder call. Address the recorded defects or execution constraints before continuing.`;
          emit({message: 'Revision stopped: source and review verdicts are unchanged'});
          return finish();
        }
      }
      const shortfall = review.status !== 'accepted' ? 'requested revision' : !observed.passed ? 'factory build or automated checks did not pass' : `review accepted but not all criteria are met (${specIds.filter(id => !metIds.has(id)).join(', ')})`;
      if (cycle >= cycles) {
        report.status = 'limit_reached'; report.reason = `Cycle limit of ${cycles} reached; last cycle ${shortfall}. No acceptance was invented.`; return finish();
      }
      const problem = describeProblem(report.checks, review.criteria);
      emit({message: `Revision needed: ${problem.summary} — sending the evidence back to the Builder`, progress: {type: 'rejected', round: cycle, ...problem}});
      // Loop to a fresh Builder revision with the review and build diagnostics retained.
    }
    report.status = 'limit_reached'; report.reason = `Cycle limit of ${cycles} reached without an accepted review and passing build`;
    return finish();
  } catch (error) {
    report.status = error instanceof Error && /cleanup failed/i.test(error.message) ? 'error' :
      operatorSignal.aborted ? 'interrupted' : deadline.aborted ? 'limit_reached' : 'error';
    report.reason = error instanceof Error ? error.message : 'Factory run failed';
    if (report.status === 'interrupted') log.event('cancelled', {reason: report.reason});
    else log.error(deadline.aborted && error instanceof Error ? Object.assign(new Error('The run time limit was reached', {cause: error}), {kind: 'timeout', stack: error.stack}) : error, {terminal: true});
    return finish();
  }

  async function finish(): Promise<RunReport> {
    for (const resource of [browser, server]) {
      try {await resource?.close();}
      catch {report.status = 'error'; report.reason = 'Cleanup failed: a browser or owned project server could not be closed';}
    }
    browser = undefined; server = undefined;

    report.workspaceMatchesBuild = externalProject ? null : await workspaceMatchesBuild(workspace, report.reviewedSource);
    clock.stop();
    report.waiting_seconds = Math.round(clock.waited());
    report.elapsed_seconds = Math.round(clock.worked() + callSeconds(usage.calls.filter(call => call.stage === 'chat'))) + report.waiting_seconds;
    report.prompts = prompts.used();
    // Browser records stay in their capture files; loading a saved run puts them back. If the files
    // cannot rebuild exactly what this run concluded from, the report keeps its own copy.
    const {browserEvidence, ...saved} = report;
    const rebuilt = browserEvidence && await savedBrowserEvidence(run, captures).catch(() => undefined);
    const complete = rebuilt && isDeepStrictEqual(rebuilt, JSON.parse(JSON.stringify(browserEvidence))); // field order does not matter
    try {await writeFile(report.report, stringify({...saved, ...(complete ? {browserCaptures: captures} : browserEvidence ? {browserEvidence} : {})}));}
    catch (error) {log.error(error, {terminal: true}); log.end(report.status, report.reason); throw error;}
    await closeRecords();
    return report;
  }
  /** Diagnosis, index and cleanup. They describe a finished run and must never change its result. */
  async function closeRecords(): Promise<void> {
    let failure: Failure | undefined;
    try {
      const found = deps.replay ? undefined : diagnose({...await loadEvidence(run), report});
      if (found) {failure = await withHistory(found, base, basename(run)); await saveFailure(run, failure);}
      // The project can change right after the run, so what a repair must be tested on is saved now.
      if (failure && sourceFailure(failure.kind) && !deps.demo) await freezeSource(run, true);
    } catch (error) {log.error(error, {during: 'diagnosis'});}
    log.end(report.status, report.reason);
    recordInIndex(base, runRecord(report, title, code, settings.runtime, failure));
    await observation?.finish(report, failure);
    await cleanFinishedRun(run).catch(() => {});
  }
}

/** Reuse an approved contract and verify current files before considering repairs. */
export async function resumeApp(file: string, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: ControllerDeps = {}): Promise<RunReport> {
  return createApp('', settings, signal, emit, {...deps, resumeFrom: file});
}
