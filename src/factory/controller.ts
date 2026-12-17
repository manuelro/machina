import {assertReviewCoverage, reviewScopeErrors, type EvidenceMethod, type FactoryCheck, type ContractCriterion} from './evidence.js';
import {cp, mkdir, mkdtemp, writeFile, appendFile, readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {stringify} from 'yaml';
import {runAgent, accountingNotice, type RuntimeResult, type AgentRequest, type BridgeOptions} from '../runtime/bridge.js';
import {runsDirectory, type Settings} from './settings.js';
import {checkBuild, snapshot} from './check.js';
import {type ChangePlan, validatePlanPaths} from './change-plan.js';
import {Spec, ImprovementSpec, Submission, Clarification, Review, wireSchema, type SubmissionReply} from './messages.js';
import type {ChatRecord} from './chat.js';
import {runClock} from './clock.js';
import {callSeconds, callStage, readTokens, totals, type CallUsage, type RunUsage, type Spent} from './usage.js';
import {describeChecks, describeProblem, type ProgressEvent, type Step} from './progress.js';
import {loadPrompts, type PromptRecord, type PromptSet} from './prompts.js';
import {sourceChanges, type SourceChanges, workspaceMatchesBuild} from './source-state.js';
import {verificationOnly, type VerificationCheck} from './review-outcome.js';
import {sourceBundle} from './bundle.js';

/** `message` is a plain line for logs; `progress` is the same news for a screen. */
export type FactoryEvent = {message: string; progress?: ProgressEvent};
export type FinalStatus = 'agent_reviewed' | 'verification_needed' | 'limit_reached' | 'blocked' | 'error' | 'interrupted';
export type Verdict = 'met' | 'unmet' | 'uncertain';
export type ReviewSummary = {status: 'accepted' | 'revise'; criteria: {id: string; verdict: Verdict; evidence: string; gap?: 'none' | 'source' | 'tests' | 'browser'}[]; issues: string[]};
export type BaseApp = {runDirectory: string; source: string};
export type RunReport = {
  /** Agent replies were scripted; checks and limits were real. */
  demo?: boolean;
  prompts?: Record<string, PromptRecord>;
  baseApp?: BaseApp;
  changePlan?: ChangePlan;
  workspaceMatchesBuild?: boolean | null;
  verificationNeeded?: VerificationCheck[];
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
export type ContractPreview = {spent?: Spent; chatted?: boolean; changePlan?: ChangePlan; planFile?: string; overview: ContractOverview; criteria: {id: string; title?: string; description: string; scope?: 'change' | 'preservation'; verification?: EvidenceMethod}[]; assumptions: string[]};
/** `chat` is a conversation about this contract that ended in approving it unchanged. */
export type Approval = boolean | {chat: ChatRecord};
export type ControllerDeps = {demo?: boolean; prompts?: PromptSet; baseApp?: BaseApp; chat?: ChatRecord; /** The contract this run replaces, so that the new one alters nothing else. */ previousContract?: string; agent?: AgentFn; check?: CheckFn; confirm?: (preview: ContractPreview) => Promise<Approval>};


type ContextArtifact = {artifact: string; selector: string; delivery: 'inline'};

/** Milestone B: bounded Specifier/Builder conversation with review and revision. */
export async function createApp(request: string, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: ControllerDeps = {}): Promise<RunReport> {
  const agent = deps.agent ?? runAgent;
  const check = deps.check ?? checkBuild;
  signal.throwIfAborted();
  // Loaded once: edits made during a run cannot change that run's prompts.
  const prompts = deps.prompts ?? await loadPrompts();
  const execution = prompts.render('execution-contract', {node_version: process.versions.node});
  const base = runsDirectory(); await mkdir(base, {recursive: true});
  const name = request.split('\n')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'app';
  const run = await mkdtemp(join(base, `${name}-`)); const workspace = join(run, 'workspace'); const specWork = join(run, 'specifier-workspace');
  if (!deps.baseApp) await mkdir(workspace);
  await mkdir(specWork);
  const {cycles, questions} = settings.limits;
  const report: RunReport = {status: 'error', reason: '', runDirectory: run, transcript: join(run, 'transcript.md'), report: join(run, 'report.yml'),
    ...(deps.demo ? {demo: true} : {}),
    ...(deps.baseApp ? {baseApp: deps.baseApp} : {}),
    build: null, reviewedSource: null, latestWorkspace: workspace, review: null, selfReported: null, buildPassed: null,
    cost_usd: 0, elapsed_seconds: 0, gaps: [...(deps.demo ? ['Demo run: agent replies, tokens and costs were scripted. Install, build and tests were real.'] : []), 'Agent review uses delivered source and factory-observed build/test evidence; native browser and assistive-technology observations are separate.', 'Builder claims are self-reported and kept separate from factory-observed results.', 'Generated commands run with local user privileges; Docker, credential isolation and hard resource caps are deferred.'],
    known_cost_usd: 0, unknown_cost_calls: 0, agent_calls: 0, agent_call_limit: 1 + 2 * cycles + 2 * questions,
    cycles_used: 0, cycles_limit: cycles, questions_used: 0, questions_limit: questions};
  const clock = runClock(settings.limits.run_seconds); const {remaining} = clock;
  const usage: RunUsage = {allowance_usd: settings.limits.allowance_usd, calls: [], checks: []}; report.usage = usage;
  let round = 0; // 0 while writing the contract
  const operatorSignal = signal;
  const deadline = clock.signal;
  signal = AbortSignal.any([operatorSignal, deadline]);
  await writeFile(join(run, 'request.yml'), stringify({name, request, ...(deps.baseApp ? {baseApp: deps.baseApp} : {})}));
  await writeFile(join(run, 'settings.yml'), stringify(deps.demo ? {...settings, runtime: 'scripted demo'} : settings));
  await writeFile(join(run, 'execution-contract.txt'), execution);
  await writeFile(report.transcript, `# Machina handoffs\n\nRuntime: ${deps.demo ? 'scripted demo agents' : settings.runtime}\n\n`);
  /** The conversation belongs to this run: its cost counts here, and its record is kept here. */
  async function keepChat(chat: ChatRecord, agreed: string): Promise<void> {
    const before = usage.calls.filter(call => call.stage === 'chat').length;
    const calls = chat.calls.slice(before); const {known_usd, unknown_calls} = totals(calls).spent;
    usage.calls.push(...calls); report.known_cost_usd += known_usd; report.unknown_cost_calls += unknown_calls;
    report.cost_usd = report.unknown_cost_calls ? null : report.known_cost_usd;
    await cp(chat.directory, join(run, 'chat'), {recursive: true});
    await appendFile(report.transcript, `## Chat with the operator\n\n${chat.exchanges.map(item => `**Operator:** ${item.you}\n\n**Specifier:** ${item.machina}`).join('\n\n')}\n\n${agreed}\n\n`);
  }
  if (deps.chat) await keepChat(deps.chat, `### Agreed brief\n\n${request}`);
  const addendumPath = join(run, 'addendum.md');
  let previous: string | null = null; let callCount = 0;
  const protectedFiles = [join(run, 'request.yml'), join(run, 'settings.yml'), join(run, 'execution-contract.txt'), report.transcript, join(run, 'messages.jsonl'), ...(deps.chat ? [join(run, 'chat', 'chat.yml')] : [])];
  const fingerprint = async () => Promise.all(protectedFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')] as const));
  const exists = async (path: string) => {try {await stat(path); return true;} catch {return false;}};

  async function call(role: 'specifier' | 'builder', purpose: string, prompt: string, schema: Record<string, unknown>, context: ContextArtifact[]): Promise<RuntimeResult | null> {
    if (remaining() <= 0 || report.agent_calls >= report.agent_call_limit || settings.limits.allowance_usd - report.known_cost_usd < settings.limits.minimum_call_usd) {
      report.status = 'limit_reached'; report.reason = 'Call count, time or known reported-cost allowance is exhausted before the next agent call'; return null;
    }
    signal.throwIfAborted();
    const id = `message-${++callCount}`; const promptPath = join(run, `${id}-prompt.txt`);
    await writeFile(promptPath, prompt); protectedFiles.push(promptPath);
    await appendFile(join(run, 'messages.jsonl'), JSON.stringify({id, sender: 'controller', recipient: role, purpose, parents: previous ? [previous] : [], prompt: promptPath, context}) + '\n');
    await appendFile(report.transcript, `## ${id}: Controller → ${role} (${purpose})\n\n[Exact prompt](${id}-prompt.txt)\n\n`);
    const before = await fingerprint();
    let reply: RuntimeResult;
    let costLost = false; const callStarted = Date.now();
    const record = (reply?: RuntimeResult) => usage.calls.push({stage: callStage(purpose), round, seconds: (Date.now() - callStarted) / 1000,
      cost_usd: reply?.reported_cost_usd ?? null, tokens: reply ? readTokens(reply.usage, settings.runtime) : null, model: reply?.model ?? null} satisfies CallUsage);
    report.agent_calls++;
    try {
      reply = await agent({version: 1, runtime: settings.runtime, role, prompt, schema, workspace: role === 'specifier' ? specWork : workspace, artifacts: join(run, `call-${callCount}`), timeout_seconds: Math.min(settings.limits.agent_seconds, remaining()), max_cost_usd: settings.limits.allowance_usd - report.known_cost_usd}, {signal});
      record(reply);
    } catch (error) {
      report.cost_usd = null; report.unknown_cost_calls++; costLost = true; record(); throw error;
    } finally {
      const after = await fingerprint();
      if (JSON.stringify(after) !== JSON.stringify(before)) {
        report.cost_usd = null; if (!costLost) report.unknown_cost_calls++;
        throw new Error('Protected contract/prompt artifacts changed');
      }
    }
    previous = `${id}-reply`;
    await appendFile(join(run, 'messages.jsonl'), JSON.stringify({id: `${id}-reply`, sender: role, recipient: 'controller', parents: [id], reply}) + '\n');
    await appendFile(report.transcript, `### ${role} → Controller\n\n\`\`\`json\n${JSON.stringify(reply, null, 2)}\n\`\`\`\n\n`);
    if (reply.reported_cost_usd === null) report.unknown_cost_calls++;
    else report.known_cost_usd += reply.reported_cost_usd;
    report.cost_usd = report.unknown_cost_calls ? null : report.known_cost_usd;
    emit({message: 'Cost updated', progress: {type: 'spent', spent: {known_usd: report.known_cost_usd, unknown_calls: report.unknown_cost_calls}, allowance_usd: settings.limits.allowance_usd}});
    if (reply.status !== 'ok') {
      report.status = reply.status === 'timeout' ? 'limit_reached' : reply.status === 'blocked' ? 'blocked' : reply.status === 'interrupted' ? 'interrupted' : 'error';
      report.reason = reply.reason ?? 'Runtime did not return a successful reply'; return null;
    }
    const unknown = accountingNotice(reply);
    if (unknown) {emit({message: `Accounting: ${unknown}`}); if (!report.gaps.includes(unknown)) report.gaps.push(unknown);}
    return reply;
  }

  const requestArtifact: ContextArtifact = {artifact: join(run, 'request.yml'), selector: 'request', delivery: 'inline'};
  const contractArtifact: ContextArtifact = {artifact: join(run, 'execution-contract.txt'), selector: 'all', delivery: 'inline'};
  const specArtifact: ContextArtifact = {artifact: join(run, 'spec.yml'), selector: 'all', delivery: 'inline'};
  const addendumArtifact: ContextArtifact = {artifact: addendumPath, selector: 'all', delivery: 'inline'};

  let baseContext = '';
  let baseInventory: string[] = [];
  const baseArtifacts: ContextArtifact[] = [];
  try {
    if (deps.baseApp) {
      signal.throwIfAborted();
      emit({message: 'Preparing existing app source and assets'});
      const baseline = join(run, 'base-source');
      await snapshot(deps.baseApp.source, baseline);
      await snapshot(baseline, workspace);
      const bundle = await sourceBundle(baseline);
      baseInventory = bundle.inventory;
      baseContext = prompts.render('existing-app', {source: bundle.text, omissions: stringify(bundle.omitted)});
      const contextFile = join(run, 'base-context.txt');
      await writeFile(contextFile, baseContext);
      const provenance = join(run, 'base-app.yml');
      await writeFile(provenance, stringify({...deps.baseApp, snapshot: baseline, included: bundle.included, omitted: bundle.omitted}));
      protectedFiles.push(contextFile, provenance);
      baseArtifacts.push({artifact: contextFile, selector: 'all', delivery: 'inline'});
    }
    emit({message: deps.baseApp ? 'Specifier: planning changes to the existing app' : 'Specifier: defining the contract', progress: {type: 'contract', improving: Boolean(deps.baseApp)}});
    const specified = await call('specifier', 'contract', prompts.render('specifier-contract', {policy: prompts.render('policy', {}), execution_contract: execution, request, previous_contract: deps.previousContract ?? '', existing_app: baseContext}), wireSchema(deps.baseApp ? ImprovementSpec : Spec), [requestArtifact, contractArtifact, ...baseArtifacts]);
    if (!specified) return finish();
    const spec = Spec.parse(specified.reply);
    if (deps.baseApp && !spec.change_plan) throw new Error('Existing-app contract must include a change plan before implementation');
    if (spec.change_plan) {
      if (deps.baseApp) validatePlanPaths(spec.change_plan, baseInventory);
      report.changePlan = spec.change_plan;
      const planFile = join(run, 'change-plan.yml');
      await writeFile(planFile, stringify(spec.change_plan)); protectedFiles.push(planFile);
    }
    if (new Set(spec.criteria.map(c => c.id)).size !== spec.criteria.length) throw new Error('Duplicate criterion IDs');
    const specYaml = stringify(spec);
    const specPath = join(run, 'spec.yml'); await writeFile(specPath, specYaml); protectedFiles.push(specPath);
    const specIds = spec.criteria.map(c => c.id);
    report.criteria = spec.criteria;
    const requiredChecks = spec.criteria.some(c => c.verification === 'test') ? ['test' as const] : [];

    // Reuse-the-contract gate: the operator sees the scope/estimate and decides
    // whether to build. The paid contract call above is already recorded; Proceed
    // continues from this same contract without a second Specifier call.
    let approved: Approval = true;
    if (deps.confirm) {
      clock.pause(); // reading the contract must not use up the run's time limit
      try {
        approved = await deps.confirm({overview: spec.overview, criteria: spec.criteria, assumptions: spec.assumptions, changePlan: spec.change_plan,
          spent: {known_usd: report.known_cost_usd, unknown_calls: report.unknown_cost_calls}, ...(deps.chat ? {chatted: true} : {}), ...(spec.change_plan ? {planFile: join(run, 'change-plan.yml')} : {})});
      } finally {clock.resume();}
    }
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

    let addendum = ''; // append-only clarification record delivered to later calls
    let lastReview: ReviewSummary | null = null; let lastBuildReason: string | null = null;
    let lastCheckedSource: string | null = null;
    let reviewCorrectionUsed = false;

    for (let cycle = 1; cycle <= cycles; cycle++) {
      round = cycle;
      const step = (step: Step, note?: string): ProgressEvent => ({type: 'step', round: cycle, limit: cycles, step, note});
      // --- Builder implementation/revision, with inner clarification handling ---
      let submission: SubmissionReply | null = null;
      while (true) {
        const revision = cycle > 1 && lastReview ? {
          prior_cycle: String(cycle - 1),
          issues: lastReview.issues.map(i => `- ${i}`).join('\n') || '- (none itemized)',
          verdicts: lastReview.criteria.map(c => `- ${c.id}: ${c.verdict} — ${c.evidence}`).join('\n'),
          previous_build: lastBuildReason ?? '',
        } : {prior_cycle: '', issues: '', verdicts: '', previous_build: ''};
        const builderContext: ContextArtifact[] = [requestArtifact, contractArtifact, specArtifact, ...baseArtifacts];
        if (addendum) builderContext.push(addendumArtifact);
        if (cycle > 1) builderContext.push({artifact: join(run, `review-${cycle - 1}.yml`), selector: 'issues+verdicts', delivery: 'inline'});
        emit({message: `Builder: implementing — cycle ${cycle}/${cycles}`, progress: step('build')});
        const built = await call('builder', cycle > 1 ? 'revision' : 'implementation', prompts.render('builder', {execution_contract: execution, request, contract: specYaml, existing_app: baseContext, clarifications: addendum, ...revision}), wireSchema(Submission), builderContext);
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
      emit({message: 'Checking: source snapshot, build and focused automated checks', progress: step('check')});
      const previousSource = lastCheckedSource;
      const checkStarted = Date.now();
      const observed = await check(workspace, run, Math.min(settings.limits.check_seconds, remaining()), signal, cycle, requiredChecks).finally(() => usage.checks.push({round: cycle, seconds: (Date.now() - checkStarted) / 1000}));
      await writeFile(join(run, `check-${cycle}.yml`), stringify(observed));
      report.build = observed.dist; report.reviewedSource = observed.snapshot; report.buildPassed = observed.buildPassed ?? observed.passed;
      report.checks = observed.checks ?? [{kind: 'build', passed: observed.passed, command: ['npm', 'run', 'build'], log: observed.commands.at(-1)?.log ?? null, reason: observed.reason}];
      if (deps.baseApp) {
        report.sourceChanges = await sourceChanges(join(run, 'base-source'), observed.snapshot);
        const diffFile = join(run, `source-diff-${cycle}.yml`);
        await writeFile(diffFile, stringify(report.sourceChanges)); protectedFiles.push(diffFile);
      }
      lastBuildReason = observed.reason; lastCheckedSource = observed.snapshot;
      await appendFile(report.transcript, `## Factory-observed check (cycle ${cycle})\n\n${stringify(observed)}\n`);
      emit({message: `Factory checks: ${report.checks.map(c => `${c.kind} ${c.passed ? 'passed' : 'FAILED'}`).join(' · ')}`, progress: {type: 'checked', round: cycle, ...describeChecks(report.checks)}});
      if (observed.commands.some(c => c.timed_out) || remaining() <= 0) {
        report.status = 'limit_reached'; report.reason = `${observed.reason}. Factory checks timed out; run stopped without review.`; return finish();
      }

      // --- Specifier review over the bounded source bundle + observed build ---
      const bundle = await sourceBundle(observed.snapshot, 100_000, [...(report.sourceChanges?.modified ?? []), ...(report.sourceChanges?.added ?? [])]);
      await writeFile(join(run, `bundle-${cycle}.yml`), stringify({budget: bundle.budget, used: bundle.used, included: bundle.included, omitted: bundle.omitted, manifests: bundle.manifests}));
      if (remaining() <= 0 || report.agent_calls >= report.agent_call_limit || settings.limits.allowance_usd - report.known_cost_usd < settings.limits.minimum_call_usd) {
        report.status = 'limit_reached'; report.reason = 'Call count, time or known reported-cost allowance is exhausted before the Specifier review'; return finish();
      }
      emit({message: `Specifier: reviewing — cycle ${cycle}/${cycles}`, progress: step('review')});
      const buildSummary = `status: ${observed.passed ? 'passed' : 'failed'}\nreason: ${observed.reason}\ncommands:\n${observed.commands.map(c => `  - ${c.command.join(' ')} → exit ${c.exit_code}${c.timed_out ? ' (timed out)' : ''}`).join('\n') || '  (none)'}`;
      const reviewPrompt = prompts.render('specifier-review', {
        criterion_ids: specIds.join(', '), contract: specYaml, clarifications: addendum,
        builder_report: stringify({summary: submission.summary, changed_files: submission.changed_files, commands: submission.commands, outcomes: submission.outcomes, gaps: submission.gaps}),
        build_summary: buildSummary, checks: stringify(report.checks),
        source_changes: report.sourceChanges ? stringify(report.sourceChanges) : '', source: bundle.text, existing_app: baseContext,
      });
      const reviewContext: ContextArtifact[] = [requestArtifact, specArtifact, ...baseArtifacts, ...(addendum ? [addendumArtifact] : []), {artifact: join(run, `check-${cycle}.yml`), selector: 'all', delivery: 'inline'}, {artifact: join(run, `bundle-${cycle}.yml`), selector: 'included+inventory', delivery: 'inline'}];
      let reviewReply = await call('specifier', 'review', reviewPrompt, wireSchema(Review), reviewContext);
      if (!reviewReply) return finish();
      let review = Review.parse(reviewReply.reply);
      assertReviewCoverage(spec.criteria, review);
      let scopeErrors = reviewScopeErrors(spec.criteria, review);
      if (scopeErrors.length && !reviewCorrectionUsed) {
        await writeFile(join(run, `review-scope-error-${cycle}.yml`), stringify({review, scopeErrors}));
        reviewCorrectionUsed = true;
        emit({message: 'Correcting an out-of-scope review; no implementation or build is repeated', progress: step('review', 'Specifier is correcting its review')});
        reviewReply = await call('specifier', 'review_correction', prompts.render('specifier-review-correction', {review_prompt: reviewPrompt, scope_errors: scopeErrors.join('\n')}), wireSchema(Review), reviewContext);
        if (!reviewReply) return finish();
        review = Review.parse(reviewReply.reply); assertReviewCoverage(spec.criteria, review); scopeErrors = reviewScopeErrors(spec.criteria, review);
      }
      if (scopeErrors.length) {
        report.status = 'blocked'; report.reason = `Review could not respect the approved verification contract: ${scopeErrors.join('; ')}. No further implementation was started.`;
        return finish();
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
        if (spec.criteria.find(c => c.id === criterion.id)?.verification === 'browser' && criterion.verdict !== 'unmet') {
          criterion.verdict = 'uncertain'; criterion.gap = 'browser';
          criterion.evidence = 'Explicit browser verification is outside the factory execution capabilities. Builder claims do not establish this evidence.';
          review.status = 'revise';
        }
      }
      const previousReview = lastReview;
      report.review = review; lastReview = review;
      report.cycles_used = cycle;
      await writeFile(join(run, `review-${cycle}.yml`), stringify(review));
      const metIds = new Set(review.criteria.filter(c => c.verdict === 'met').map(c => c.id));
      const allMet = specIds.every(id => metIds.has(id));
      if (review.status === 'accepted' && allMet && observed.passed) {
        report.status = 'agent_reviewed';
        report.reason = `Accepted agent review with all ${specIds.length} criteria met and passing required factory checks under the approved evidence methods.`;
        return finish();
      }
      if (observed.passed && verificationOnly(review)) {
        report.status = 'verification_needed';
        report.verificationNeeded = review.criteria.filter(c => c.verdict === 'uncertain').map(c => ({
          id: c.id, description: spec.criteria.find(criterion => criterion.id === c.id)!.description, evidence: c.evidence,
        }));
        report.reason = `Build passed; ${report.verificationNeeded.length} criteria need verification evidence and none are marked unmet. Further code revisions were not started for missing evidence.`;
        emit({message: `Build ready: ${report.verificationNeeded.length} verification checks pending; code revision loop stopped`});
        return finish();
      }
      if (observed.passed && allMet) {
        report.status = 'blocked';
        report.reason = 'Review requested revision while marking every criterion met. Resolve the contradictory review before making further code changes.';
        return finish();
      }
      if (cycle < cycles && report.buildPassed && previousReview && previousSource) {
        const verdicts = (value: ReviewSummary) => value.criteria.map(c => `${c.id}:${c.verdict}`).sort().join('|');
        if (verdicts(previousReview) === verdicts(review) && await workspaceMatchesBuild(observed.snapshot, previousSource) === true) {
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
    return finish();
  }

  async function finish(): Promise<RunReport> {
    report.workspaceMatchesBuild = await workspaceMatchesBuild(workspace, report.reviewedSource);
    clock.stop();
    report.waiting_seconds = Math.round(clock.waited());
    report.elapsed_seconds = Math.round(clock.worked() + callSeconds(usage.calls.filter(call => call.stage === 'chat'))) + report.waiting_seconds;
    report.prompts = prompts.used();
    await writeFile(report.report, stringify(report));
    return report;
  }
}
