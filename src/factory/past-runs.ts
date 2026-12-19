import {stat} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {parse} from 'yaml';
import type {RunReport} from './controller.js';
import {loadFailure, MIXED_SOURCE_FAILURE, type Cause} from './diagnosis.js';
import {loadRecovery} from './recovery.js';
import {humanVerified, isComplete, isVerificationPending} from './review-outcome.js';
import {readRunFile} from './run-files.js';
import {readIndex} from './run-index.js';
import {loadRepair} from './repair.js';
import {parseRunLog, RUN_LOG} from './run-log.js';
import {appName, listSavedRuns, loadSavedRun} from './saved-run.js';
import {loadSelfHeal} from './self-heal.js';
import {runsDirectory} from './settings.js';
import type {Spent} from './usage.js';

/** What a run needs from the operator now, which is not the same as the status it ended with. */
export type PastState = 'needs_you' | 'failed' | 'stopped' | 'complete' | 'unreadable';
export type PastRun = {
  directory: string; title: string; /** The whole request, to use again. */ request?: string; project: string; ended: number; state: PastState;
  confirmed?: boolean; met?: number; total?: number; seconds?: number; spent?: Spent; cause?: Cause;
  /** What happened after the run: its failure was fixed by a later repair of Machina, or it is itself a repair that was applied. */ since?: 'repaired' | 'applied';
  /** Self heal options that were proposed and are still usable. */ healOptions: number;
  resumable: boolean; /** A later attempt continued this run. */ continued: boolean; /** Resumes that were cancelled before any work; they have no entry of their own. */ cancelledAttempts: number;
  pinned: boolean; hasReport: boolean; /** It has a run log, so a diagnosis, log and pin are available. */ logged: boolean; demo: boolean; repair: boolean;
};
export function pastState(report: RunReport, rejected = false): PastState {
  if (rejected) return 'failed';
  return isComplete(report) ? 'complete' : isVerificationPending(report) ? 'needs_you' : report.status === 'interrupted' ? 'stopped' : 'failed';
}

async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) results.push(...await Promise.all(items.slice(start, start + size).map(work)));
  return results;
}
/** One readable line: without a Markdown heading mark, or the borders of a terminal screen pasted into the request. */
const firstLine = (text: string) => text.trim().split('\n')[0].replace(/[\u2500-\u257f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '');
async function savedRequest(directory: string): Promise<string | undefined> {
  try {const saved = parse(await readRunFile(directory, 'request.yml')); return typeof saved?.request === 'string' && saved.request.trim() ? saved.request.trim() : undefined;} catch {return undefined;}
}

/** Every saved run, newest first. Demo runs are listed only in the demo. Reads only; a run that cannot be read is listed as such. */
export async function listPastRuns(demo = false): Promise<PastRun[]> {
  const base = runsDirectory(); const index = await readIndex(base);
  type Loaded = {run: PastRun; report?: RunReport};
  const load = async (directory: string, ended: number, hasReport: boolean): Promise<Loaded | undefined> => {
    const [report, request, failure, log] = await Promise.all([hasReport ? loadSavedRun(directory).catch(() => undefined) : undefined, savedRequest(directory), loadFailure(directory).catch(() => undefined), readRunFile(directory, RUN_LOG).catch(() => '')]);
    const id = basename(directory); const indexed = index.runs.get(id); const [first] = parseRunLog(log);
    if (first?.replay || first?.chat) return undefined;
    const isDemo = Boolean(report?.demo || first?.demo || indexed?.demo); if (isDemo !== demo) return undefined;
    const heal = failure && !report?.selfHeal ? await loadSelfHeal(directory, failure, index.resolved.get(failure.fingerprint)?.test).catch(() => undefined) : undefined;
    const criteria = report?.review?.criteria;
    const fix = failure && failure.kind !== MIXED_SOURCE_FAILURE ? index.resolved.get(failure.fingerprint) : undefined; const repair = report?.selfHeal ? await loadRepair(report.selfHeal) : undefined;
    const since = repair ? repair.applied?.complete && !repair.undone && basename(repair.run) === id ? 'applied' as const : undefined : fix && Date.parse(fix.t) > ended ? 'repaired' as const : undefined;
    const recoverable = report && !isComplete(report) && !isDemo && await loadRecovery(directory).then(() => true, () => false);
    return {report, run: {directory, title: report?.selfHeal ? 'Machina repair' : firstLine(request ?? indexed?.title ?? id) || id, ...(request ? {request} : {}), project: report ? await appName(report).catch(() => '') : '', ended,
      state: report ? pastState(report, failure?.kind === 'operator_rejected') : hasReport ? 'unreadable' : 'failed',
      ...(report && humanVerified(report) ? {confirmed: true} : {}), ...(criteria?.length ? {met: criteria.filter(item => item.verdict === 'met').length, total: criteria.length} : {}),
      ...(report ? {seconds: Math.max(0, report.elapsed_seconds - (report.waiting_seconds ?? 0)), spent: report.cost_usd !== null ? {known_usd: report.cost_usd, unknown_calls: 0} : {known_usd: report.known_cost_usd, unknown_calls: Math.max(1, report.unknown_cost_calls)}} : {}),
      ...(since ? {since} : {}), ...(failure ? {cause: failure.cause} : {}), healOptions: heal && !heal.fixed ? heal.options?.options.length ?? 0 : 0,
      resumable: Boolean(recoverable), continued: false, cancelledAttempts: 0, pinned: index.pinned.has(id), hasReport, logged: Boolean(first), demo: isDemo, repair: Boolean(report?.selfHeal)}};
  };
  const saved = (await listSavedRuns()).map(({file, modified}) => ({directory: dirname(resolve(file)), modified, hasReport: true}));
  const known = new Set(saved.map(item => item.directory));
  // A run that crashed has a folder and an index entry, but no report.
  const crashed = (await Promise.all([...index.runs.values()].filter(run => !run.evicted && !run.replay).map(async run => ({directory: join(resolve(base), run.id), modified: Date.parse(run.t) || 0, hasReport: false})).map(async found => {
    const item = await found; return !known.has(item.directory) && await stat(item.directory).then(info => info.isDirectory(), () => false) ? item : undefined;
  }))).filter(item => item !== undefined);
  const loaded = (await inBatches([...saved, ...crashed], 12, item => load(item.directory, item.modified, item.hasReport))).filter(item => item !== undefined);
  const byDirectory = new Map(loaded.map(item => [item.run.directory, item]));
  const parentOf = ({report}: Loaded) => report?.resumedFrom ? byDirectory.get(resolve(report.resumedFrom)) : undefined;
  const folded = (item: Loaded) => Boolean(parentOf(item) && item.report!.status === 'interrupted' && item.report!.agent_calls === 0);
  for (const item of loaded) {
    if (!item.report?.resumedFrom) continue;
    const seen = new Set([item]); let parent = parentOf(item);
    if (folded(item)) {
      while (parent && folded(parent) && !seen.has(parent)) {seen.add(parent); parent = parentOf(parent);}
      if (parent && !seen.has(parent)) parent.run.cancelledAttempts++;
    } else for (; parent && !seen.has(parent); parent = parentOf(parent)) {seen.add(parent); parent.run.continued = true; parent.run.resumable = false;}
  }
  return loaded.filter(item => !folded(item)).map(item => item.run).sort((a, b) => b.ended - a.ended || a.directory.localeCompare(b.directory));
}
