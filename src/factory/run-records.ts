import {SelfStore} from './self-store.js';
import {access} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {parse} from 'yaml';
import {cameBack, diagnose, FAILURE, loadEvidence, loadFailure, saveFailure, undeliveredOutcomes, withHistory, type Failure} from './diagnosis.js';
import {createPostmortem, loadPostmortem, postmortemDeclined, postmortemOffered, type Postmortem} from './postmortem.js';
import {CONFIRMED, saveConfirmation, type Confirmation} from './confirmation.js';
import {confirmableChecks, humanVerified} from './review-outcome.js';
import {readRunFile, requestsFile} from './run-files.js';
import {loadRecovery} from './recovery.js';
import {sourceGap, type SourceGap, type SourceRequests} from './review-source.js';
import {readIndex, recordInIndex} from './run-index.js';
import {parseRunLog, RUN_LOG, type LogEvent} from './run-log.js';
import {loadSavedRun} from './saved-run.js';
import {checkAlreadyFixed, createSelfHeal, decideSelfHeal, loadSelfHeal, newSince, type HealRecords} from './self-heal.js';
import {applyRepair, discardRepair, loadRepair, loadRepairDiff, proveRepair, continueRepair, startRepair, undoRepair} from './repair.js';
import {runsDirectory} from './settings.js';

/** What the Logger knows about a finished run, and so what the operator can do with it. */
export type LogLine = {time: string; step: string; text: string; failed: boolean};
export type OpenCriterion = {id: string; state: 'wrong' | 'unproven'; description: string; reviewer: string};
export type RunRecords = {/** The run log as an operator reads it, and what is still open. */ log: LogLine[]; open: OpenCriterion[]; noPostmortem?: string; demo?: boolean; pinned: boolean; outcome: string; failure?: Failure; postmortem?: Postmortem; /** Present only when Machina itself may be at fault. */ heal?: HealRecords; /** Source the last review still lacked. Absent when nothing was missing, and for older runs. */ gap?: SourceGap; /** Its saved work can be verified again. A later attempt is not considered here. */ resumable?: boolean; offerPostmortem: boolean; canReject: boolean};
/** The controller replaces a verdict with its own test output when a check fails. That output is already in the diagnosis. */
const reviewerWords = (evidence = '') => evidence.startsWith('Factory-observed ') ? '' : evidence;
const local = (t: string) => {const date = new Date(t); return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], {hour12: false});};
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
function logLine(event: LogEvent, demo: boolean): LogLine[] {
  const {type} = event; const base = {time: local(event.t), step: `${event.step ?? ''}${event.round ? ` ${event.round}` : ''}`};
  const line = (text: string, failed = false) => [{...base, text, failed}];
  if (type === 'run') return line(`Started with ${demo ? 'scripted demo agents' : clean(event.runtime)}`);
  if (type === 'progress') return line([clean(event.message), ...Array.isArray(event.failures) ? event.failures.map(clean) : []].join(' · '), event.passed === false);
  if (type === 'call') return line(`Sent to the ${clean(event.role)} (${clean(event.purpose).replaceAll('_', ' ')}): ${Number(event.characters).toLocaleString('en-US')} characters${event.images ? `, ${event.images} images` : ''}`);
  if (type === 'reply') return line(`Reply ${clean(event.status)} after ${Math.round(Number(event.seconds) || 0)}s · ${typeof event.cost_usd === 'number' ? `$${event.cost_usd.toFixed(2)}${demo ? ' (sample)' : ''}` : 'cost not reported'}`, event.status !== 'ok');
  if (type === 'decision') return line(event.approved ? event.asked ? 'You approved the contract' : 'Contract accepted without asking' : 'Contract not approved');
  if (type === 'check') return line(`Check ${event.passed ? 'passed' : 'failed'}: ${clean(event.reason)}`, !event.passed);
  if (type === 'browser') return line(`Browser: ${event.passed} passed, ${event.failed} failed, ${event.blocked} blocked · ${clean(event.file)}`, Boolean(event.failed || event.blocked)).concat(...(Array.isArray(event.errors) ? event.errors : []).map(error => line(clean(error), true)));
  if (type === 'error') return [...line(`Error: ${clean(event.message)}`, true), ...event.cause ? line(`Caused by: ${clean(event.cause)}`, true) : [], ...event.detail ? line(`Output: ${clean(event.detail).slice(-600)}`, true) : []];
  if (type === 'cancelled') return line(`Cancelled: ${clean(event.reason)}`, true);
  if (type === 'end') return line(`Ended: ${clean(event.status).replaceAll('_', ' ')}${event.reason ? ` · ${clean(event.reason)}` : ''}${event.intact === false ? ' · this log was changed during the run' : ''}`);
  return line(type);
}
/** Undefined for replays and runs older than the log: nothing is ever written into those. */
export async function loadRunRecords(target: string): Promise<RunRecords | undefined> {
  const directory = resolve(target); const events = parseRunLog(await readRunFile(directory, RUN_LOG).catch(() => '')); const [first] = events;
  if (!first || first.replay || first.chat) return undefined;
  const demo = Boolean(first.demo);
  const [report, failure, postmortem, index] = await Promise.all([loadSavedRun(directory).catch(() => undefined), loadFailure(directory), loadPostmortem(directory), readIndex(runsDirectory())]);
  const settings = parse(await readRunFile(directory, 'settings.yml').catch(() => '{}')); const outcome = report?.status ?? 'crashed';
  const offerPostmortem = Boolean(failure && !postmortem && postmortemOffered(failure, {cycles_used: report?.cycles_used ?? 0, cost_usd: report?.cost_usd ?? null, allowance_usd: settings?.limits?.allowance_usd}));
  // A failed repair of Machina goes back to the operator; it never starts another.
  const fix = failure && index.resolved.get(failure.fingerprint); const found = first.selfHeal ? undefined : await loadSelfHeal(directory, failure, fix?.test); const repair = found && await loadRepair(directory);
  const heal = found && {...found, ...(repair ? {repair} : {}), ...(found.options ? {news: await newSince(found.options, postmortem, repair)} : {}), ...(failure && cameBack(failure) && fix ? {earlier: `${fix.test}${fix.repair ? `, from the repair of ${fix.repair}` : ''}`} : {})};
  const requests = failure && report ? await readRunFile(directory, requestsFile(report.cycles_used)).then(text => parse(text) as SourceRequests, () => undefined) : undefined;
  const resumable = Boolean(heal && !demo) && await loadRecovery(directory).then(() => true, () => false);
  const open = (failure?.undelivered ?? []).map(({id, state}) => ({id, state, description: report?.criteria?.find(criterion => criterion.id === id)?.description ?? '', reviewer: reviewerWords(report?.review?.criteria.find(criterion => criterion.id === id)?.evidence)}));
  return {log: events.flatMap(event => logLine(event, demo)), open, ...(demo ? {demo} : {}), ...(failure && !postmortem && !offerPostmortem ? {noPostmortem: postmortemDeclined(failure)} : {}), pinned: index.pinned.has(basename(directory)), outcome, ...(failure ? {failure} : {}), ...(postmortem ? {postmortem} : {}), ...(heal ? {heal} : {}), ...(requests?.open.length ? {gap: sourceGap(requests)} : {}), ...(resumable ? {resumable} : {}), canReject: outcome === 'agent_reviewed' && !failure,
    offerPostmortem};
}

const now = () => new Date().toISOString();
export async function pinRun(target: string, pinned: boolean): Promise<void> {
  if (!recordInIndex(runsDirectory(), {type: 'pin', id: basename(resolve(target)), t: now(), pinned})) throw new Error('Could not save the pin');
}
/** The operator's own words about a run. Rejecting an accepted result also gives it a diagnosis. */
export async function recordFeedback(target: string, text: string, selfEnabled = true): Promise<void> {
  const directory = resolve(target); const base = runsDirectory(); const id = basename(directory);
  const evidence = await loadEvidence(directory); const rejected = evidence.report?.status === 'agent_reviewed';
  if (text.trim() && !recordInIndex(base, {type: 'feedback', id, t: now(), text: text.trim()})) throw new Error('Could not save the feedback');
  const collect = selfEnabled && !evidence.report?.demo && !evidence.report?.replay && !evidence.report?.selfHeal;
  if (!rejected) {if (collect) await new SelfStore().feedback(id, false).catch(() => {}); return;}
  const failure = await withHistory(diagnose({...evidence, feedback: text.trim()})!, base, id);
  await saveFailure(directory, failure);
  if (collect) await new SelfStore().feedback(id, true).catch(() => {});
  const run = (await readIndex(base)).runs.get(id);
  if (run) {const {feedback: _feedback, pinned: _pinned, evicted: _evicted, ...record} = run; recordInIndex(base, {...record, cause: failure.cause, fingerprint: failure.fingerprint, stage: failure.stage});}
}

/** The operator checked one open criterion themselves. An undefined note withdraws that. */
export async function confirmCheck(target: string, id: string, note: string | undefined): Promise<Confirmation[]> {
  const report = await loadSavedRun(resolve(target));
  if (note !== undefined && !confirmableChecks(report).includes(id)) throw new Error(`${id} cannot be confirmed: only checks that lack evidence can be, on source that has not changed`);
  return saveConfirmation(report, id, note);
}

/** Grouped so that the terminal app can be tested without touching saved runs. */
export const runRecords = {load: loadRunRecords, pin: pinRun, feedback: recordFeedback, confirm: confirmCheck, postmortem: createPostmortem,
  alreadyFixed: checkAlreadyFixed, selfHeal: createSelfHeal, decideHeal: decideSelfHeal,
  loadRepair, loadRepairDiff, startRepair, continueRepair, proveRepair, applyRepair, undoRepair, discardRepair};
export type RunRecordActions = typeof runRecords;
