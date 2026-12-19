import {stat} from 'node:fs/promises';
import {join, basename, dirname, resolve} from 'node:path';
import {parse} from 'yaml';
import {Spec, Submission, BrowserPlan, validateBrowserPlan} from './messages.js';
import {readRunFile, runFileNames} from './run-files.js';
import {listSavedRuns, loadSavedRun} from './saved-run.js';
import {isComplete} from './review-outcome.js';
import type {RunReport} from './controller.js';

export type Recovery = {report: RunReport; spec: Spec; request: string; source: string; initialContext: string; addendum: string; /** Missing when the Builder was stopped before it finished. */ submission?: ReturnType<typeof Submission.parse>; browserPlan?: BrowserPlan};
export type RecoverableRun = {file: string; modified: number; name: string; request: string; reason: string; project: string; browserCollected: boolean};
async function boundedText(path: string, limit: number): Promise<string> {
  const text = await readRunFile(dirname(path), basename(path));
  if (Buffer.byteLength(text) > limit) throw new Error(`Recovery artifact is missing or too large: ${basename(path)}`);
  return text;
}

/** Read-only reconstruction. No calls, commands, or writes to the previous run. */
export async function loadRecovery(target: string): Promise<Recovery> {
  const report = await loadSavedRun(target);
  if (report.selfHeal) throw new Error('A repair of Machina cannot be resumed; discard it and start again');
  if (report.demo || isComplete(report)) throw new Error('Completed and demo runs cannot be resumed');
  if (report.selfReported?.status !== 'ready_for_review') throw new Error('This run has no completed implementation to verify; resume verification is unavailable');
  return reconstruct(report, Submission.parse(report.selfReported));
}
/** A repair that stopped early keeps its approved contract. The Builder goes on from the files in Mirror. */
export async function loadContinuation(target: string): Promise<Recovery> {
  const report = await loadSavedRun(target);
  if (!report.selfHeal) throw new Error('Only a repair of Machina can be continued');
  return reconstruct(report);
}
async function reconstruct(report: RunReport, submission?: Recovery['submission']): Promise<Recovery> {
  const root = report.runDirectory;
  const spec = Spec.parse(parse(await boundedText(join(root, 'spec.yml'), 200_000)));
  const requestFile = parse(await boundedText(join(root, 'request.yml'), 100_000));
  if (typeof requestFile?.request !== 'string' || !requestFile.request.trim()) throw new Error('The saved request is unavailable');
  const unique = new Set(spec.criteria.map(criterion => criterion.id));
  if (unique.size !== spec.criteria.length) throw new Error('The saved contract has duplicate criteria');
  if (report.criteria && JSON.stringify(report.criteria) !== JSON.stringify(spec.criteria)) throw new Error('Saved report and approved contract criteria disagree');
  const source = report.externalProject ?? report.latestWorkspace;
  if (!(await stat(source).catch(() => undefined))?.isDirectory()) throw new Error('The project source is no longer available at its saved path');
  const initialContext = await boundedText(join(root, 'base-context.txt'), 200_000).catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const addendum = await boundedText(join(root, 'addendum.md'), 100_000).catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const ids = spec.criteria.filter(criterion => criterion.verification === 'browser').map(criterion => criterion.id);
  let browserPlan: BrowserPlan | undefined;
  const files = (await runFileNames(root)).filter(name => /^browser-plan-\d+\.yml$/.test(name))
    .sort((a, b) => Number(b.match(/\d+/)?.[0]) - Number(a.match(/\d+/)?.[0]));
  for (const file of files) {
    try {browserPlan = BrowserPlan.parse(parse(await boundedText(join(root, file), 100_000))); validateBrowserPlan(browserPlan, ids); break;}
    catch {browserPlan = undefined;}
  }
  return {report, spec, request: requestFile.request, source, initialContext, addendum, ...(submission ? {submission} : {}), ...(browserPlan ? {browserPlan} : {})};
}

/** Latest attempt per recovery chain; accepted descendants close that chain. */
export async function listRecoverableRuns(): Promise<RecoverableRun[]> {
  const entries = await listSavedRuns();
  const reports = new Map<string, RunReport>();
  const candidates: {report: RunReport; item?: RecoverableRun}[] = [];
  for (const entry of entries) {
    try {
      const report = await loadSavedRun(entry.file);
      reports.set(resolve(report.runDirectory), report);
      if (report.demo || report.selfHeal) continue;
      if (isComplete(report)) {candidates.push({report}); continue;}
      const recovery = await loadRecovery(entry.file);
      candidates.push({report, item: {...entry, name: recovery.spec.overview.title || basename(report.externalProject ?? report.runDirectory),
        request: recovery.request.split('\n')[0], reason: report.reason, project: recovery.source,
        browserCollected: Boolean(report.browserEvidence?.some(record => record.stage === 'after'))}});
    } catch { /* Contract-only cancellations, missing source and malformed records cannot be resumed. */ }
  }
  const seen = new Set<string>(); const result: RecoverableRun[] = [];
  for (const {report, item} of candidates) {
    let root = resolve(report.runDirectory); let current = report; const visited = new Set<string>();
    while (current.resumedFrom && !visited.has(root)) {
      visited.add(root); root = resolve(current.resumedFrom);
      const parent = reports.get(root); if (!parent) break; current = parent;
    }
    if (seen.has(root)) continue;
    seen.add(root); if (item) result.push(item);
  }
  return result;
}
