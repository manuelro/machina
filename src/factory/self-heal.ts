import {readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import {runAgent} from '../runtime/bridge.js';
import {sourceBundle, type SourceBundle} from './bundle.js';
import type {AgentFn} from './controller.js';
import {loadEvidence, loadFailure, MIXED_SOURCE_FAILURE, recheckCalls, sourceFailure, type Failure} from './diagnosis.js';
import {changedPaths} from './mirror.js';
import {SelfHealEvidenceReply, SelfHealReply} from './messages.js';
import {repeatFailure} from './original-failure.js';
import {approvedCall, buildPacket, citedClaim} from './postmortem.js';
import {AGREEMENT_LIMIT, loadPrompts} from './prompts.js';
import {loadRepair, loadRepairDiff, repairOpen, REPAIR, type Repair} from './repair.js';
import {readRunFile} from './run-files.js';
import {readIndex} from './run-index.js';
import {codeIdentity, parseRunLog, redact, RUN_LOG, type LogEvent} from './run-log.js';
import {loadSavedRun} from './saved-run.js';
import {runsDirectory, selfHealUsd, type Settings} from './settings.js';
import {selfHealEvidence} from './self-heal-evidence.js';

export const SELF_HEAL = 'self-heal.yml';
/** Every earlier assessment of this failure, oldest first. */
export const SELF_HEAL_HISTORY = 'self-heal-history.yml';
export const SELF_HEAL_DECISION = 'self-heal-decision.yml';
export const SELF_HEAL_BRIEF = 'self-heal-request.md';
export const SOURCE_LIMIT = 90_000;
const machina = fileURLToPath(new URL('../../', import.meta.url));

const Saved = SelfHealReply.extend({created: z.string(), runtime: z.string(), model: z.string().nullable(), cost_usd: z.number().nullable(), call: z.string(), rejected_citations: z.array(z.string()), over_limit_usd: z.number().optional(),
  /** Proposed paths that do not exist in Machina today: new files, or invented ones. */ new_files: z.array(z.string()),
  /** Machina's code and prompts when it answered. Missing in older records. */ machina: z.string().optional()});
export type SelfHeal = z.infer<typeof Saved>;
const Decision = z.object({t: z.string(), choice: z.enum(['option', 'own', 'declined']), option: z.number().int().positive().optional(), text: z.string().optional()});
export type SelfHealDecision = z.infer<typeof Decision>;
/** An earlier assessment, with what became of it. Kept so that a new one can learn from it and the operator can still read it. */
const Attempt = z.object({options: Saved.optional(), decision: Decision.optional(), repair: z.object({state: z.enum(['discarded', 'undone']), outcome: z.string(), notes: z.array(z.string()).optional(), stopped: z.string().optional(),
  verdict: z.string().optional(), original: z.string().optional(), suites: z.array(z.string()).optional(), files: z.array(z.string()).optional(), diff: z.string().optional()}).optional()});
export type SelfHealAttempt = z.infer<typeof Attempt>;
const History = z.object({attempts: z.array(Attempt)});
/** `fixed` says why no repair is needed any more. */
export type HealRecords = {/** Earlier assessments, oldest first. */ attempts?: SelfHealAttempt[]; /** What a new assessment would see that the saved one did not. Absent when there is nothing to compare. */ news?: string[]; fixed?: string; options?: SelfHeal; decision?: SelfHealDecision; repair?: Repair; /** An earlier repair for this failure, which then came back. */ earlier?: string};

/** Failures Machina itself may have caused. A rejected reply counts, because the fault can be in how Machina read it. */
export function selfHealEligible(failure: Pick<Failure, 'cause' | 'kind'>): boolean {
  return failure.cause === 'machina_bug' || failure.cause === 'missing_context' || (failure.cause === 'unknown' && failure.kind !== 'old_report')
    || (failure.cause === 'agent_runtime' && failure.kind !== 'process_exit' && failure.kind !== 'protected_files');
}
const load = async <T>(directory: string, name: string, schema: z.ZodType<T>): Promise<T | undefined> => {try {return schema.parse(parse(await readRunFile(directory, name)));} catch {return undefined;}};
export async function loadSelfHeal(target: string, failure: Failure | undefined, resolved?: string): Promise<HealRecords | undefined> {
  if (!failure || !selfHealEligible(failure)) return undefined;
  const directory = resolve(target); const [options, decision, history] = await Promise.all([load(directory, SELF_HEAL, Saved), load(directory, SELF_HEAL_DECISION, Decision), load(directory, SELF_HEAL_HISTORY, History)]);
  const fixed = failure.kind === 'accepted_now' ? 'the current code accepts the reply that stopped this run' : resolved && !failure.returned && failure.kind !== MIXED_SOURCE_FAILURE ? `a fix was recorded later, proven by ${resolved}` : undefined;
  return {...(fixed ? {fixed} : {}), ...(options ? {options} : {}), ...(decision ? {decision} : {}), ...(history?.attempts.length ? {attempts: history.attempts} : {})};
}
const closed = (repair?: Repair) => Boolean(repair && !repairOpen(repair));
/** Free: what changed since the saved options were proposed, so that nobody pays for the same answer unknowingly. */
export async function newSince(options: SelfHeal, postmortem: {created: string} | undefined, repair: Repair | undefined): Promise<string[]> {
  const {code: current} = await codeIdentity();
  return [...(postmortem && Date.parse(postmortem.created) > Date.parse(options.created) ? ['a postmortem'] : []),
    ...(closed(repair) ? [`a repair you ${repair!.undone ? 'undid' : 'discarded'}`] : []),
    ...(options.machina === undefined ? ["possibly Machina's own code, which was not recorded then"] : options.machina !== current ? ["Machina's own code or instructions"] : [])];
}
async function currentAttempt(directory: string, heal: HealRecords | undefined): Promise<SelfHealAttempt | undefined> {
  const repair = await loadRepair(directory); if (!heal?.options && !heal?.decision && !repair) return undefined;
  return {...(heal?.options ? {options: heal.options} : {}), ...(heal?.decision ? {decision: heal.decision} : {}), ...(repair && closed(repair) ? {repair: {state: repair.undone ? 'undone' as const : 'discarded' as const, outcome: repair.outcome,
    ...(repair.notes ? {notes: repair.notes} : {}), ...(repair.stopped ? {stopped: repair.stopped.reason} : {}), ...(repair.proof ? {verdict: repair.proof.verdict, original: `${repair.proof.original.before} without it, ${repair.proof.original.after} with it`,
      suites: repair.proof.suites.map(suite => `${suite.name}: ${suite.passed ? 'passed' : 'failed'}`), files: changedPaths(repair.proof.changes)} : {}), diff: (await loadRepairDiff(directory)).slice(0, 200_000)}} : {})};
}
const ATTEMPTS_LIMIT = 8000;
/** The latest attempts, shortened. Test results were observed by Machina; the rest is an agent's proposal or the operator's choice. */
function attemptsText(attempts: SelfHealAttempt[]): string {
  const cut = (value: string, size: number) => redact(value.replace(/\s+/g, ' ')).slice(0, size); const shown: string[] = [];
  for (const [index, {options, decision, repair}] of [...attempts.entries()].reverse().slice(0, 3)) {
    const text = [`${SELF_HEAL_HISTORY}#${index + 1}`, ...(options?.options.map((option, at) => `- Option ${at + 1} (${option.cause.basis}): ${cut(option.title, 160)}. Cause: ${cut(option.cause.claim, 300)} Change: ${cut(option.change, 400)} Files: ${cut(option.files.join(', '), 300)}`) ?? []),
      ...(decision ? [`- The operator ${decision.choice === 'option' ? `chose option ${decision.option}` : decision.choice === 'own' ? `wrote their own change: ${cut(decision.text ?? '', 400)}` : 'declined'}.`] : []),
      ...(repair ? [`- A repair was built, then ${repair.state} by the operator, who gave no reason. Agent review: ${repair.outcome}.${repair.verdict ? ` Observed by Machina: verdict ${repair.verdict}; original failure: ${cut(repair.original ?? '', 300)}; ${repair.suites?.join(', ')}. Changed: ${cut(repair.files?.join(', ') ?? '', 400)}.` : ' It was never proven.'}${repair.stopped ? ` It stopped early: ${cut(repair.stopped, 200)}` : ''}${repair.notes?.length ? ` The reviewer left open: ${cut(repair.notes.join(' '), 700)}` : ''}`] : [])].join('\n');
    if (shown.join('\n').length + text.length > ATTEMPTS_LIMIT) {if (!shown.length) shown.push(text.slice(0, ATTEMPTS_LIMIT)); break;}
    shown.push(text);
  }
  return shown.join('\n');
}
/** Free, and worth doing before any paid call: would the saved reply still be rejected today? */
export async function checkAlreadyFixed(target: string): Promise<string | undefined> {
  const directory = resolve(target); const failure = await loadFailure(directory);
  const known = (await loadSelfHeal(directory, failure, failure && (await readIndex(runsDirectory())).resolved.get(failure.fingerprint)?.test))?.fixed; if (known) return known;
  if (failure && sourceFailure(failure.kind)) return (await repeatFailure(directory, machina)).state === 'passing' ? 'the current code supplies the source this run lacked' : undefined;
  const {failedCall} = await loadEvidence(directory); if (!failedCall) return undefined;
  const call = join(directory, failedCall.name);
  return (await recheckCalls([call])).get(call)?.status === 'accepted' ? 'the current code accepts the reply that stopped this run' : undefined;
}

const byCause: Partial<Record<Failure['cause'], string[]>> = {
  missing_context: ['prompts/source-needs.md', 'src/factory/review-source.ts', 'src/factory/bundle.ts', 'src/factory/source-context.ts'],
  agent_runtime: ['python/machina_runtime/runtime.py', 'src/factory/messages.ts', 'src/runtime/bridge.ts', 'python/machina_runtime/contracts.py'],
};
const byStage: Record<string, string[]> = {
  contract: ['prompts/specifier-contract.md', 'src/factory/messages.ts'], clarification: ['prompts/specifier-clarify.md'], implementation: ['prompts/external-builder.md', 'prompts/builder.md', 'src/factory/check.ts'],
  review: ['src/factory/evidence.ts', 'src/factory/review-outcome.ts', 'prompts/external-specifier-review.md', 'prompts/specifier-review.md'],
  browser: ['src/factory/browser.ts', 'src/factory/browser-readiness.ts', 'src/factory/project-server.ts', 'prompts/browser-plan.md'],
};
/** Files in the error's stack first, then those that own this kind of failure. The controller is always last. */
export function healSource(failure: Failure, events: LogEvent[]): {focus: string[]; lines: string[]} {
  const stack = events.filter(event => event.type === 'error').slice(-1).map(event => String(event.stack ?? '')).join('\n');
  const frames = [...stack.matchAll(/\b((?:src|python)\/[\w./-]+\.(?:tsx?|py))(?::|", line )(\d+)/g)].slice(0, 6);
  return {focus: [...new Set([...frames.map(match => match[1]), ...byCause[failure.cause] ?? [], ...byStage[failure.stage] ?? [], 'src/factory/controller.ts'])],
    lines: frames.map(match => `${match[1]}:${Math.max(1, Number(match[2]) - 30)}-${Number(match[2]) + 30}`)};
}
/** A source citation counts only for lines the agent was actually shown. */
export async function sourceCitation(item: string, bundle: SourceBundle, root = machina): Promise<boolean> {
  const [, path, from, to] = /^([^:\s]+)(?::(\d+)(?:-(\d+))?)?$/.exec(item) ?? []; const entry = bundle.included.find(file => file.path === path);
  if (!entry) return false;
  if (!from) return true;
  const start = Number(from); const end = Number(to ?? from); if (start < 1 || end < start) return false;
  if (entry.ranges) return entry.ranges.some(range => range.start <= start && end <= range.end);
  return end <= (await readFile(join(root, path), 'utf8')).split('\n').length;
}

/** One approved, tool-free call that sees the diagnosis and the Machina source behind it. It is never retried and changes no code. */
export async function createSelfHeal(target: string, settings: Settings, signal: AbortSignal, agent: AgentFn = runAgent): Promise<SelfHeal> {
  const directory = resolve(target); const failure = await loadFailure(directory);
  if (!failure || !selfHealEligible(failure)) throw new Error('Self heal options are only for failures that Machina itself may have caused.');
  const events = parseRunLog(await readRunFile(directory, RUN_LOG).catch(() => ''));
  if (events[0]?.demo && agent === runAgent) throw new Error('A demo run cannot be sent to a model.');
  if (repairOpen(await loadRepair(directory))) throw new Error('This failure already has a repair. Apply and keep it, undo it or discard it before diagnosing again.');
  const fixed = await checkAlreadyFixed(directory); if (fixed) throw new Error(`Already fixed: ${fixed}. No call was made.`);
  const prompts = await loadPrompts(); const request = parse(await readRunFile(directory, 'request.yml').catch(() => '{}'))?.request;
  const report = await loadSavedRun(directory).catch(() => undefined);
  const {inputs, references} = buildPacket(failure, events, report, String(request ?? 'not recorded'));
  const context = await selfHealEvidence(directory, failure, report?.externalProject ?? report?.reviewedSource ?? report?.latestWorkspace);
  for (const reference of context.references) references.add(reference);
  const heal = await loadSelfHeal(directory, failure); const last = await currentAttempt(directory, heal); const attempts = [...heal?.attempts ?? [], ...(last ? [last] : [])];
  const earlier = attemptsText(attempts); const tried = attempts.map((_attempt, index) => `${SELF_HEAL_HISTORY}#${index + 1}`).filter(name => earlier.includes(name)); for (const name of tried) references.add(name);
  const {focus, lines} = healSource(failure, events); const hints = failure.cause === 'missing_context' ? 'followUpSource findSource nameRanges sourceBundle sourceSection requestedSourceRanges MAX_SOURCE_RETRIEVALS budget review_context' : '';
  if (failure.cause === 'missing_context') {
    for (const [file, text, after] of [['src/factory/controller.ts', 'await followUpSource(', 40], ['src/factory/review-source.ts', 'export async function followUpSource(', 40]] as const) {
      const at = (await readFile(join(machina, file), 'utf8')).split('\n').findIndex(line => line.includes(text)); if (at >= 0) lines.push(`${file}:${Math.max(1, at - 10)}-${at + after}`);
    }
  }
  // Facts displace source padding rather than increasing the existing input allowance.
  const bundle = await sourceBundle(machina, SOURCE_LIMIT - context.facts.length - context.postmortem.length - earlier.length, focus, `${failure.kind} ${failure.error.slice(0, 1000)} ${hints} ${lines.join(' ')}`, {followUp: true});
  const recorded = events[0]?.code; const changed = recorded !== undefined && recorded !== (await codeIdentity()).code;
  const only = failure.cause === 'unknown'; const schema = only ? SelfHealEvidenceReply : SelfHealReply;
  const prompt = prompts.render('self-heal', {...inputs, facts: context.facts, postmortem: context.postmortem, earlier_attempts: earlier, evidence_only: only ? 'yes' : '', code_changed: changed ? 'yes' : '', source: bundle.text,
    references: `${inputs.references}\n${[...context.references, ...tried].join('\n')}\nThe source files included below`});
  if (prompt.length > SOURCE_LIMIT + 25_000 + AGREEMENT_LIMIT) throw new Error('The self heal input is over its limit; no call was made.');
  const {result, call, over} = await approvedCall({directory, name: 'self-heal', what: 'self heal options were', prompt, schema, cap: selfHealUsd(settings), more: 'Raise self_heal.allowance_usd in settings.yml to allow more.', settings, signal, agent});
  const reply = schema.parse(result.reply) as SelfHealReply; const rejected: string[] = []; const cited = new Set(references);
  for (const item of reply.options.flatMap(option => option.cause.evidence)) if (await sourceCitation(item, bundle)) cited.add(item);
  const files = [...new Set(reply.options.flatMap(option => option.files))];
  const saved: SelfHeal = {created: new Date().toISOString(), machina: (await codeIdentity()).code, runtime: settings.runtime, model: result.model ?? null, cost_usd: result.reported_cost_usd, call, rejected_citations: rejected, new_files: files.filter(file => !bundle.inventory.includes(file)),
    ...over, ...reply, options: reply.options.map(option => ({...option, cause: citedClaim(option.cause, cited, rejected)}))};
  // Only a usable reply replaces what is there. The old attempt is stored first, and its choice goes with it.
  if (last) {
    const temporary = join(directory, `.${SELF_HEAL_HISTORY}`); await writeFile(temporary, stringify({attempts}), {mode: 0o600}); await rename(temporary, join(directory, SELF_HEAL_HISTORY));
    for (const name of [SELF_HEAL_DECISION, SELF_HEAL_BRIEF, REPAIR, 'self-heal.diff']) await rm(join(directory, name), {force: true});
  }
  await writeFile(join(directory, SELF_HEAL), stringify(saved), {mode: 0o600});
  return saved;
}

export const testCost = {offline: 'no cost', small_live_call: 'about $0.03–0.15', full_run: 'several dollars'} as const;
const testName = {offline: 'offline', small_live_call: 'one small live call', full_run: 'a full run'} as const;
export const testText = (test: SelfHeal['options'][number]['test']) => `${test.description} (${testName[test.level]}, ${testCost[test.level]})`;
function brief(failure: Failure, decision: SelfHealDecision, options?: SelfHeal): string {
  const head = `# Repair Machina\n\nFailure: ${failure.error}\nCause: ${failure.cause} (${failure.kind}), fingerprint ${failure.fingerprint}\n\n`;
  const option = decision.choice === 'option' ? options?.options[decision.option! - 1] : undefined;
  if (!option) return `${head}## Change\n\n${decision.text}\n\nProve it with a test that fails before the change and passes after it.\n`;
  return `${head}## ${option.title}\n\nLikely cause (${option.cause.basis}, ${option.confidence} confidence): ${option.cause.claim}\nEvidence: ${option.cause.evidence.join(', ') || 'none'}\nDisproved by: ${option.disproved_by}\n\n## Change\n\n${option.change}\n\nFiles: ${option.files.join(', ')}\nMain risk: ${option.risk}\n\n## Proof\n\n${testText(option.test)}\nIt must fail before the change and pass after it.\n`;
}
/** Saves what the operator decided. A choice also becomes a written request; nothing is repaired yet. */
export async function decideSelfHeal(target: string, input: Omit<SelfHealDecision, 't'>): Promise<void> {
  const directory = resolve(target); const failure = await loadFailure(directory); if (!failure) throw new Error('This run has no saved diagnosis.');
  const options = (await loadSelfHeal(directory, failure))?.options;
  if (input.choice === 'option' && !options?.options[(input.option ?? 0) - 1]) throw new Error('That option does not exist.');
  if (input.choice === 'own' && !input.text?.trim()) throw new Error('Describe the change first.');
  const decision: SelfHealDecision = {t: new Date().toISOString(), ...input, ...(input.text ? {text: redact(input.text.trim())} : {})};
  if (input.choice !== 'declined') await writeFile(join(directory, SELF_HEAL_BRIEF), brief(failure, decision, options), {mode: 0o600});
  await writeFile(join(directory, SELF_HEAL_DECISION), stringify(decision), {mode: 0o600});
}
