import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFile, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify, stripVTControlCharacters} from 'node:util';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import {NO_WEBGL} from './browser.js';
import type {SourceRange} from './source-context.js';
import {correctOpenLines, lacksSource, openLine, type SourceRequests} from './review-source.js';
import type {RunReport} from './controller.js';
import {failedTests} from './progress.js';
import {readRunFile, runFileNames} from './run-files.js';
import {readIndex, recordInIndex, type IndexRecord} from './run-index.js';
import {requestsFile} from './run-files.js';
import {parseRunLog, redact, RUN_LOG, unfinishedRuns, type LogEvent} from './run-log.js';
import {loadSavedRun} from './saved-run.js';
import {callSeconds, totals, type CallUsage} from './usage.js';

export const FAILURE = 'failure.yml';
export const causes = ['machina_bug', 'environment', 'app_defect', 'missing_context', 'agent_runtime', 'limit', 'unknown'] as const;
export type Cause = typeof causes[number];
export const Failure = z.object({
  outcome: z.string(), stage: z.string(), cause: z.enum(causes), kind: z.string(), contributing: z.array(z.enum(causes)), fingerprint: z.string(),
  error: z.string(), detail: z.string().optional(),
  /** `basis` says who established it: a factory check, or only the agent's review. */
  undelivered: z.array(z.object({id: z.string(), state: z.enum(['wrong', 'unproven']), basis: z.enum(['factory', 'review', 'none'])})),
  evidence: z.array(z.string()), cost_usd: z.number().nullable(), seen_before: z.number().int().nonnegative(), returned: z.boolean().optional(),
  next_action: z.string(), /** The run was a repair of Machina. */ repair: z.boolean().optional(), feedback: z.string().optional(),
});
export type Failure = z.infer<typeof Failure>;

type BundleFile = {included?: {path: string; ranges?: unknown; missingRanges?: SourceRange[]}[]; omitted?: {path: string; missingRanges?: SourceRange[]}[]};
export type FailedCall = {name: string; status: string; kind?: string; reason: string};
export type Recheck = {status: 'accepted' | 'rejected' | 'unavailable'; kind?: string; reason?: string};
export type RunEvidence = {directory: string; report?: RunReport; events: LogEvent[]; failedCall?: FailedCall; recheck?: Recheck; lastPurpose?: string;
  /** What the last review received: later bundles of the round replace earlier ones. */
  bundle?: BundleFile & {file: string}; /** What the reviewer asked for in the last round. Missing from older runs. */ requests?: SourceRequests; feedback?: string;
  /** A report exists but is not in the current format, so this is an old run and not a crash. */
  unreadable?: {status: string; reason: string}};
type Signal = {cause: Cause; kind: string; error: string; detail?: string; evidence: string[]};

const stages: Record<string, string> = {contract: 'contract', implementation: 'implementation', revision: 'implementation', clarification: 'clarification',
  review: 'review', review_correction: 'review', review_context: 'review', review_browser: 'review', browser_plan: 'browser', browser_diagnosis: 'browser'};
export const stageOf = (purpose?: string) => stages[purpose ?? ''] ?? 'setup';

/** Ways a review can end without source it needed. Each has its own history, so fixing one never marks another as fixed. */
const sourceKinds: Record<string, string> = {
  source_requests_used: 'The reviewer still needed source when its requests for the round were used up',
  source_did_not_fit: 'Source the reviewer asked for did not fit in one review',
  source_not_found: 'Machina could not find source the reviewer asked for',
  source_asked_again: 'The reviewer asked again for source it already had',
  source_not_named: 'The reviewer said source was missing, but not which',
};
/** Runs from before requests were exact cannot say which of these it was, so a fix recorded for this kind settles nothing. */
export const MIXED_SOURCE_FAILURE = 'source_not_supplied';
/** The same failure happened again after its fix. The mixed kind cannot show that: the fix may have been for another failure. */
export const cameBack = (failure: {kind: string; returned?: boolean}) => Boolean(failure.returned) && failure.kind !== MIXED_SOURCE_FAILURE;
export const sourceFailure = (kind: string) => kind === MIXED_SOURCE_FAILURE || Object.hasOwn(sourceKinds, kind);

const kinds: Record<string, Cause> = {context_limit: 'machina_bug', TypeError: 'machina_bug', ReferenceError: 'machina_bug', RangeError: 'machina_bug',
  ENOSPC: 'environment', EACCES: 'environment', EPERM: 'environment', EROFS: 'environment', EMFILE: 'environment', project_server: 'environment', browser_launch: 'environment', image_input: 'environment', runtime_unavailable: 'environment',
  process_exit: 'agent_runtime', runtime_protocol: 'agent_runtime', runtime_activity: 'agent_runtime', ValidationError: 'agent_runtime', ZodError: 'agent_runtime', $ZodError: 'agent_runtime', JSONDecodeError: 'agent_runtime',
  account_usage_limit: 'limit', budget_limit: 'limit', timeout: 'limit', TimeoutError: 'limit'};
/** Machina's own messages, for errors saved without a kind. Agent and application text is never matched here. */
const messages: [RegExp, Cause, string][] = [
  [/^(ENOSPC|EACCES|EPERM|EROFS|EMFILE)\b/, 'environment', 'file_system'],
  [/^(No running project server|Several web servers|Project (development )?server|Cannot (start the local development|inspect local servers)|Project development dependencies|Development script is not|Automatic server discovery)/, 'environment', 'project_server'],
  [/^Chromium could not start/, 'environment', 'browser_launch'],
  [/usage limit reached|session limit reached/, 'limit', 'account_usage_limit'],
  [/remaining run budget/, 'limit', 'budget_limit'],
  [/^Protected contract\/prompt artifacts changed/, 'agent_runtime', 'protected_files'],
  [/^(Duplicate criterion IDs|Existing-app contract must|External projects support source review and browser verification; automatic|Review must cover|Change plan (references|marks)|Review could not respect|Browser follow-up review violated)/, 'agent_runtime', 'reply_rules'],
  [/^(Cycle limit|Clarification limit|Implementation self-check limit|Call count, time|Remaining time or known)|timed out; run stopped|run time limit/, 'limit', 'run_limit'],
  [/^No progress/, 'unknown', 'no_progress'], [/^Builder blocked/, 'unknown', 'builder_blocked'], [/^Specifier blocked/, 'unknown', 'specifier_blocked'],
];
function classify(kind: string | undefined, message: string): {cause: Cause; kind: string} {
  if (kind && kinds[kind]) return {cause: kinds[kind], kind};
  const known = messages.find(([pattern]) => pattern.test(message));
  return known ? {cause: known[1], kind: known[2]} : {cause: 'unknown', kind: kind && kind !== 'Error' ? kind : 'unclassified'};
}

/** One line that identifies an error. Schema errors are JSON, whose first line alone is only a bracket. */
export function errorLine(error: string): string {
  const text = stripVTControlCharacters(error).trim(); const [first] = text.split('\n');
  return /[a-z]/i.test(first) ? first.trim() : text.replace(/\s+/g, ' ').slice(0, 400);
}
/** Two failures that differ only in names, places, sizes and times are the same failure. */
export function fingerprint(stage: string, kind: string, error: string): string {
  const normal = errorLine(error).toLowerCase().replace(/[a-z][a-z0-9+.-]*:\/\/\S+/g, '<url>').replace(/['"`]?(?:~|\.{1,2})?(?:\/[^\s/'"`:;,)]+)+\/?['"`]?|\b[\w.-]+(?:\/[\w.-]+)+/g, '<path>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b|\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/g, '<id>').replace(/\d+(?:[.:,]\d+)*/g, '<n>').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([stage, kind, normal])).digest('hex').slice(0, 12);
}

const actions: Record<string, string> = {
  accepted_now: 'Fixed in the current code. Run the request again.', context_limit: 'Reduce the context Machina sends at this stage.',
  project_server: 'Start the project\'s development server, then resume verification.', browser_launch: 'Run npm run setup:browser, then resume verification.',
  file_system: 'Free disk space or fix file permissions, then retry.', ENOSPC: 'Free disk space, then retry. See npm run storage.', runtime_unavailable: 'Fix the agent CLI or its login, then retry.',
  webgl: 'Check the canvas by hand; this environment cannot draw it.', existing_error: 'Fix the application error that was already there, then resume verification.',
  account_usage_limit: 'Retry after the account limit resets.', budget_limit: 'Resume verification, or raise allowance_usd in settings.yml.', old_report: 'Read report.yml directly; it predates the current format.', no_progress: 'Read the last review; the same findings came back unchanged.',
  operator_rejected: 'Describe what is still wrong as an improvement to this result.', crash: 'Resume or rerun. If it stops at the same step again, inspect that step.',
};
const defaults: Record<Cause, string> = {
  machina_bug: 'Fix Machina: the error is in its own code.', environment: 'Fix the local environment, then resume verification.', app_defect: 'Continue editing: a factory check shows what is wrong in the app.',
  missing_context: 'No defect was found in what was reviewed. Check the open criteria yourself, or resume verification. If this repeats, the fix belongs in Machina, not your app.', agent_runtime: 'Retry once. If it repeats, inspect the saved call output.',
  limit: 'Resume verification, or raise the limit in settings.yml.', unknown: 'Read the cited evidence; the recorded facts do not settle the cause.',
};

/** Repairs cannot be resumed, and their app advice would be wrong. */
export const repairAction = 'Choose Check this repair. You can continue it with the same contract, prove it as it is, or discard it.';
/** Taken from the current rules, so runs diagnosed earlier also show the best advice known now. */
export const nextAction = (failure: {kind: string; cause: Cause; repair?: boolean}) => failure.repair ? repairAction : actions[failure.kind] ?? defaults[failure.cause];

function terminalSignal(evidence: RunEvidence): (Signal & {stage: string}) | undefined {
  const {report, events, failedCall, recheck} = evidence;
  const stage = [...events].reverse().find(event => event.step)?.step ?? stageOf(evidence.lastPurpose);
  const logged = [...events].reverse().find(event => event.type === 'error' && event.terminal);
  if (failedCall) {
    const ref = `${failedCall.name}/`;
    if (recheck?.status === 'accepted') return {cause: 'machina_bug', kind: 'accepted_now', stage, error: failedCall.reason, detail: 'The saved reply is valid for the current code, so the rejection was a Machina error.', evidence: [`${ref}stdout.jsonl`]};
    const kind = failedCall.status === 'timeout' ? 'timeout' : failedCall.status === 'blocked' ? 'runtime_unavailable' : recheck?.kind ?? failedCall.kind;
    const error = recheck?.reason ?? failedCall.reason;
    return {...classify(kind, error), stage, error, evidence: [`${ref}stdout.jsonl`, `${ref}result.json`]};
  }
  if (logged) return {...classify(String(logged.kind ?? ''), String(logged.message ?? '')), stage, error: String(logged.message ?? ''), ...(logged.detail ?? logged.cause ? {detail: String(logged.detail ?? logged.cause)} : {}), evidence: [`${RUN_LOG}#${logged.seq}`]};
  if (report?.status === 'error') return {...classify(undefined, report.reason), stage, error: report.reason, evidence: ['report.yml']};
  return undefined;
}

function unfinishedSignals(evidence: RunEvidence, open: Set<string>): Signal[] {
  const {report, bundle} = evidence; if (!report) return [];
  const signals: Signal[] = [];
  const records = (report.browserEvidence ?? []).filter(record => !record.superseded && record.stage === 'after' && record.round === report.cycles_used && record.criterionIds.some(id => open.has(id)));
  const capture = (id: string) => {const number = /-(\d+)-\d+$/.exec(id)?.[1]; return number ? `browser-capture-${number}.yml` : 'report.yml';};
  if (report.browserBlocker) {const known = classify(undefined, report.browserBlocker); if (known.cause === 'environment') signals.push({...known, error: report.browserBlocker, evidence: ['report.yml']});}
  const webgl = records.find(record => record.outcome === 'blocked' && record.actual.includes(NO_WEBGL));
  if (webgl) signals.push({cause: 'environment', kind: 'webgl', error: NO_WEBGL, evidence: [capture(webgl.id)]});
  const existing = records.find(record => record.outcome === 'blocked' && record.failureKind === 'application');
  if (existing) signals.push({cause: 'environment', kind: 'existing_error', error: existing.actual, evidence: [capture(existing.id)]});
  for (const check of report.checks ?? []) if (!check.passed) signals.push({cause: 'app_defect', kind: `${check.kind}_check`, error: check.reason, ...(check.output ? {detail: check.output.slice(-1500)} : {}), evidence: [check.log ? basename(check.log) : `check-${report.cycles_used}.yml`]});
  const failed = records.filter(record => record.outcome === 'failed' && record.purpose !== 'readiness');
  if (failed.length) signals.push({cause: 'app_defect', kind: failed[0].failureKind === 'application' ? 'application_error' : 'browser_check', error: failed[0].failureKind === 'application' ? failed[0].actual : `${failed[0].action}: expected ${failed[0].expected}, observed ${failed[0].actual}`, evidence: [...new Set(failed.map(record => capture(record.id)))]});
  const {requests} = evidence;
  if (requests && requests.stop !== 'settled' && report.review && lacksSource(report.review)) {
    const {stop, open: lacking} = requests; const file = requestsFile(report.cycles_used); const some = (result: string) => lacking.some(need => need.result === result && !need.repeated);
    if (stop === 'run_limit') signals.push({cause: 'limit', kind: 'run_limit', error: 'The run had too little time, calls or cost allowance left to fetch source the reviewer needed', detail: lacking.map(openLine).join('\n'), evidence: [file]});
    else {
      const kind = stop === 'requests_used' ? 'source_requests_used' : some('did_not_fit') ? 'source_did_not_fit' : some('not_found') ? 'source_not_found' : lacking.length ? 'source_asked_again' : 'source_not_named';
      signals.push({cause: 'missing_context', kind, error: sourceKinds[kind], ...(lacking.length ? {detail: lacking.slice(0, 12).map(openLine).join('\n')} : {}), evidence: [file, ...(bundle ? [bundle.file] : []), `review-${report.cycles_used}.yml`]});
    }
  } else if (bundle && !requests) {
    // The reviewer naming a file is a claim; the bundle's own record of what was left out confirms it.
    const partial = new Set([...(bundle.omitted ?? []).map(entry => entry.path), ...(bundle.included ?? []).filter(entry => entry.ranges).map(entry => entry.path)]);
    const asked = (report.review?.criteria ?? []).filter(criterion => criterion.verdict === 'uncertain' && criterion.gap === 'source').map(criterion => criterion.evidence).join('\n');
    const named = [...partial].filter(path => asked.includes(path));
    // Files whose requested lines stayed missing explain the gap better than every partial file the reviewer mentions.
    const lines = new Map([...bundle.included ?? [], ...bundle.omitted ?? []].filter(entry => entry.missingRanges?.length).map(entry => [entry.path, entry.missingRanges!.map(range => `${range.start}-${range.end}`).join(', ')]));
    const exact = named.filter(path => lines.has(path)); const missing = (exact.length ? exact : named).map(path => lines.has(path) ? `${path} lines ${lines.get(path)}` : path);
    if (missing.length) signals.push({cause: 'missing_context', kind: MIXED_SOURCE_FAILURE, error: 'The reviewer was not given source it needed', detail: missing.slice(0, 12).join('\n'), evidence: [bundle.file, `review-${report.cycles_used}.yml`]});
  }
  const known = classify(undefined, report.reason);
  if (report.status === 'limit_reached') signals.push({cause: 'limit', kind: known.cause === 'limit' ? known.kind : 'run_limit', error: report.reason, evidence: ['report.yml']});
  else signals.push({cause: 'unknown', kind: known.cause === 'unknown' ? known.kind : 'unclassified', error: report.reason, evidence: ['report.yml']});
  return signals;
}

export const undeliveredOutcomes = ['error', 'blocked', 'limit_reached', 'verification_needed'];
/** Facts in, cause out. No model, no files: an agent's statement alone never sets a cause. */
export function diagnose(evidence: RunEvidence): Omit<Failure, 'seen_before' | 'returned'> | undefined {
  const {report, events, feedback, unreadable} = evidence; const crashed = !report && !unreadable;
  const rejected = report?.status === 'agent_reviewed' && feedback !== undefined;
  if (report && !rejected && !undeliveredOutcomes.includes(report.status)) return undefined;
  const reviewed = new Map(report?.review?.criteria.map(criterion => [criterion.id, criterion]));
  const broken = new Set((report?.browserEvidence ?? []).filter(record => !record.superseded && record.stage === 'after' && record.round === report!.cycles_used && record.outcome === 'failed' && record.purpose !== 'readiness').flatMap(record => record.criterionIds));
  // Factory tests name the criterion they cover. One failing test says nothing about the criteria whose own tests passed.
  const tests = (report?.checks ?? []).filter(check => check.kind === 'test' && !check.passed).flatMap(check => failedTests(check.output ?? '')).join('\n');
  const named = new Set((report?.criteria ?? []).map(criterion => criterion.id).filter(id => new RegExp(`\\b${id}\\b`).test(tests)));
  const undelivered = rejected ? [] : (report?.criteria ?? []).flatMap((criterion): Failure['undelivered'] => {
    const review = reviewed.get(criterion.id);
    const proven = broken.has(criterion.id) || (report?.checks ?? []).some(check => !check.passed && check.kind === criterion.verification && (named.size === 0 || check.kind !== 'test' || named.has(criterion.id)));
    if (proven) return [{id: criterion.id, state: 'wrong', basis: 'factory'}];
    // The controller marks every test criterion unmet when the test command fails; that is not a verdict on this one.
    if (review?.verdict === 'met' || (named.size && review?.evidence.startsWith('Factory-observed '))) return [];
    return [{id: criterion.id, state: review?.verdict === 'unmet' ? 'wrong' : 'unproven', basis: review ? 'review' : 'none'}];
  });
  const stopped = terminalSignal(evidence);
  const open = unfinishedSignals(evidence, new Set(undelivered.map(item => item.id)));
  const last = [...events].reverse().find(event => event.step);
  const primary: Signal & {stage: string} = unreadable && !stopped ? {cause: 'unknown', kind: 'old_report', stage: stageOf(evidence.lastPurpose), error: unreadable.reason, evidence: ['report.yml']}
    : crashed && !stopped ? {cause: 'unknown', kind: 'crash', stage: last?.step ?? stageOf(evidence.lastPurpose), error: 'Machina stopped without recording an end', evidence: events.length ? [`${RUN_LOG}#${events.at(-1)!.seq}`] : []}
    : rejected ? {cause: 'unknown', kind: 'operator_rejected', stage: 'result', error: `The operator said this is not what was asked for${feedback ? `: ${feedback}` : ''}`, evidence: ['report.yml']}
    // What stopped the run is judged before what it left unfinished.
    : stopped ?? {...open[0], stage: report!.status === 'verification_needed' ? 'review' : last?.step ?? stageOf(evidence.lastPurpose)};
  const contributing = [...new Set(open.map(signal => signal.cause))].filter(cause => cause !== primary.cause && cause !== 'unknown');
  const error = redact(primary.error).slice(0, 2000);
  return {outcome: report?.status ?? unreadable?.status ?? 'crashed', stage: primary.stage, cause: primary.cause, kind: primary.kind, contributing,
    fingerprint: fingerprint(primary.stage, primary.kind, error), error, ...(primary.detail ? {detail: redact(primary.detail).slice(0, 4000)} : {}),
    undelivered, evidence: [...new Set([primary, ...open.filter(signal => signal.cause !== 'unknown')].flatMap(signal => signal.evidence))].slice(0, 12),
    cost_usd: report?.cost_usd ?? null, next_action: nextAction({...primary, repair: Boolean(report?.selfHeal)}), ...(report?.selfHeal ? {repair: true} : {}), ...(feedback ? {feedback: redact(feedback).slice(0, 400)} : {})};
}

const readYaml = async (directory: string, name: string) => parse(await readRunFile(directory, name));
/** Reads what a run saved. Works for runs older than the log, which simply have less to show. */
export async function loadEvidence(target: string): Promise<RunEvidence> {
  const directory = resolve(target);
  const report = await loadSavedRun(directory).catch(() => undefined);
  const names = await runFileNames(directory);
  const raw = report ? undefined : await readYaml(directory, 'report.yml').catch(() => undefined);
  const unreadable = typeof raw?.status === 'string' ? {status: raw.status as string, reason: String(raw.reason ?? '')} : undefined;
  const events = parseRunLog(await readRunFile(directory, RUN_LOG).catch(() => ''));
  const lines = (await readRunFile(directory, 'messages.jsonl').catch(() => '')).split('\n').filter(Boolean);
  let lastPurpose: string | undefined;
  for (const line of lines) {try {lastPurpose = JSON.parse(line).purpose ?? lastPurpose;} catch { /* A crash can cut the last line. */ }}
  // Only the last call can have stopped the run; earlier failures were already handled by it.
  const call = names.filter(name => /^call-\d+$/.test(name)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))).at(-1);
  let failedCall: FailedCall | undefined;
  if (call) {
    const result = JSON.parse(await readRunFile(join(directory, call), 'result.json').catch(() => 'null'));
    if (result && !['ok', 'interrupted'].includes(result.status)) {
      const failure = JSON.parse(await readRunFile(join(directory, call), 'failure.json').catch(() => 'null'));
      failedCall = {name: call, status: result.status, ...(failure?.kind ? {kind: failure.kind} : {}), reason: String(result.reason ?? '')};
    }
  }
  let bundle: RunEvidence['bundle'];
  for (const file of [`bundle-${report?.cycles_used}-context.yml`, `bundle-${report?.cycles_used}.yml`]) {
    if (bundle || !names.includes(file)) continue;
    const saved = await readYaml(directory, file).catch(() => undefined); if (saved) bundle = {...saved, file};
  }
  const requests = report && names.includes(requestsFile(report.cycles_used)) ? await readYaml(directory, requestsFile(report.cycles_used)).catch(() => undefined) as SourceRequests | undefined : undefined;
  return {directory, ...(requests ? {requests} : {}), ...(report ? {report} : {}), ...(unreadable ? {unreadable} : {}), events, ...(failedCall ? {failedCall} : {}), ...(lastPurpose ? {lastPurpose} : {}), ...(bundle ? {bundle} : {})};
}

const exec = promisify(execFile);
const machina = fileURLToPath(new URL('../../', import.meta.url));
/** Asks the current Python code about saved calls. Starts no agent CLI. An unavailable recheck leaves the diagnosis as saved. */
export async function recheckCalls(calls: string[], root = machina): Promise<Map<string, Recheck>> {
  const results = new Map<string, Recheck>(); if (!calls.length) return results;
  try {
    const {stdout} = await exec(process.env.MACHINA_PYTHON ?? resolve(root, '.venv/bin/python'), ['-m', 'machina_runtime.recheck', ...calls],
      {cwd: root, timeout: 60_000, maxBuffer: 10_000_000, env: {PATH: process.env.PATH, PYTHONPATH: resolve(root, 'python'), PYTHONDONTWRITEBYTECODE: '1'}});
    for (const line of stdout.split('\n').filter(Boolean)) {const {call, ...result} = JSON.parse(line); results.set(call, result);}
  } catch { /* No Python environment. */ }
  return results;
}

/** Adds how often this failure happened before, and whether it came back after a proven fix. */
export async function withHistory(failure: Omit<Failure, 'seen_before' | 'returned'>, base: string, id: string): Promise<Failure> {
  const index = await readIndex(base);
  const seen = [...index.runs.values()].filter(run => run.id !== id && !run.demo && !run.replay && run.fingerprint === failure.fingerprint).length;
  return Failure.parse({...failure, seen_before: seen, ...(index.resolved.has(failure.fingerprint) ? {returned: true} : {})});
}
export async function saveFailure(directory: string, failure: Failure): Promise<void> {
  await writeFile(join(directory, FAILURE), stringify(failure), {mode: 0o600});
}
export async function loadFailure(directory: string): Promise<Failure | undefined> {
  try {
    const failure = Failure.parse(await readYaml(directory, FAILURE)); const unsent = sourceFailure(failure.kind) || failure.kind === 'run_limit';
    return unsent && failure.detail ? {...failure, detail: correctOpenLines(failure.detail)} : failure;
  } catch {return undefined;}
}

/** The line that outlives a run's folder. */
export function runRecord(report: RunReport, title: string, code: {commit: string; code: string}, runtime: string, failure?: Failure): Extract<IndexRecord, {type: 'run'}> {
  const calls = report.usage?.calls ?? []; const before = (call: CallUsage) => call.stage === 'chat' || call.stage === 'contract';
  const built = calls.filter(call => !before(call)); const {known_usd, unknown_calls} = totals(built).spent;
  return {type: 'run', id: basename(report.runDirectory), t: new Date().toISOString(), title: title.split('\n')[0].slice(0, 160), outcome: report.status, reason: report.reason.slice(0, 400),
    ...(failure ? {cause: failure.cause, fingerprint: failure.fingerprint, stage: failure.stage} : {}), cost_usd: report.cost_usd, built_usd: built.length && !unknown_calls ? known_usd : null,
    elapsed_seconds: report.elapsed_seconds, waiting_seconds: report.waiting_seconds ?? 0, contract_seconds: callSeconds(calls.filter(before)), cycles_used: report.cycles_used,
    runtime, ...code, ...(report.demo ? {demo: true} : {}), ...(report.replay ? {replay: true} : {})};
}

/** At startup: give every run that died without an end its diagnosis, once. */
export async function recoverCrashes(base: string): Promise<string[]> {
  const recovered: string[] = [];
  for (const {directory, events} of await unfinishedRuns(base)) {
    const [first] = events; const id = basename(directory); const t = new Date().toISOString();
    const evidence = await loadEvidence(directory); const {report: _report, ...rest} = evidence;
    const failure = await withHistory(diagnose(rest)!, base, id);
    if (!first.replay) await saveFailure(directory, failure);
    await appendFile(join(directory, RUN_LOG), '\n' + JSON.stringify({t, seq: events.at(-1)!.seq + 1, type: 'end', status: 'crashed', recovered: true}) + '\n');
    recordInIndex(base, {type: 'run', id, t, title: String(first.title ?? id), outcome: 'crashed', reason: failure.error, cause: failure.cause, fingerprint: failure.fingerprint, stage: failure.stage,
      cost_usd: null, elapsed_seconds: Math.max(0, (Date.parse(events.at(-1)!.t) - Date.parse(first.t)) / 1000) || 0, waiting_seconds: 0, contract_seconds: 0, cycles_used: 0,
      runtime: String(first.runtime ?? 'unknown'), commit: String(first.commit ?? 'unknown'), code: String(first.code ?? 'unknown'), ...(first.demo ? {demo: true} : {}), ...(first.replay ? {replay: true} : {})});
    recovered.push(directory);
  }
  return recovered;
}
