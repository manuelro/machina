import {createHash} from 'node:crypto';
import {basename} from 'node:path';
import type {RuntimeResult} from '../runtime/bridge.js';
import type {RunReport} from './controller.js';
import type {Failure} from './diagnosis.js';
import {SelfRunSummary, type SelfReference} from './self-signals.js';
import {SelfStore, type SelfUpdate} from './self-store.js';

export type SelfObservation = {purpose: string; artifact: string; seconds: number;
  result: Pick<RuntimeResult, 'status' | 'reported_cost_usd' | 'model'> | null};
export type SelfObserver = {attempt(): void; settled(call: SelfObservation): void; finish(report: RunReport, failure?: Failure): Promise<void>};
/** A single coalescing writer per run. Only immutable bounded facts cross the boundary. */
export function observeSelf(options: {store: SelfStore; id: string; code: string; runtime: string; time: string;
  task: 'generated' | 'external'; settings: string;
  recoveryParent?: string; onSuggestion: (suggestion: NonNullable<SelfUpdate['suggestion']>) => void; onUnavailable: () => void}): SelfObserver {
  let attempted = 0; let completed = 0; let seconds = 0; let known = 0; let unknown = 0;
  let review = 0; let readiness = 0; let model: string | null = null; let failed = false; let hinted = false;
  const purposes = new Map<string, {purpose: string; completed: number; seconds: number; statuses: Map<RuntimeResult['status'], number>}>();
  const references: SelfReference[] = []; let omitted = false; let coverage = true;
  let pending: SelfRunSummary | undefined; let writing: Promise<void> | undefined;
  const unavailable = () => {if (failed) return; failed = true; pending = undefined; try {options.onUnavailable();} catch { /* Observer callbacks never affect delivery. */ }};
  function snapshot(report?: RunReport, failure?: Failure): SelfRunSummary {
    const summary: SelfRunSummary = {version: 1, id: options.id, time: options.time, mode: 'production', finalized: Boolean(report),
      code: options.code === 'unknown' ? null : options.code, prompts: report?.prompts ? createHash('sha256').update(JSON.stringify(report.prompts)).digest('hex') : null,
      runtime: options.runtime, model, outcome: report?.status ?? null, recoveryParent: options.recoveryParent ? basename(options.recoveryParent) : null,
      task: options.task, verification: report?.criteria ? report.criteria.some(item => item.verification === 'browser') ? 'browser' : options.task === 'external' ? 'source' : 'factory' : null,
      settings: options.settings, priorChatCalls: report?.usage?.calls.filter(call => call.stage === 'chat').length ?? 0,
      failure: failure?.fingerprint ?? null, feedback: 'none', calls: {review_context: review, browser_diagnosis: readiness, attempted, completed, seconds},
      purposes: [...purposes.values()].map(item => ({...item, statuses: [...item.statuses].map(([status, count]) => ({status, count}))})),
      waitingSeconds: report?.waiting_seconds ?? null, checkSeconds: report?.usage?.checks.reduce((sum, item) => sum + item.seconds, 0) ?? null,
      knownCostUsd: report?.known_cost_usd ?? known, unknownCostCalls: Math.max(report?.unknown_cost_calls ?? unknown, attempted - completed),
      references: [...references], referencesOmitted: omitted, coverageComplete: coverage};
    if (failure) summary.references.unshift({run: options.id, artifact: 'failure.yml', observation: 'failure'});
    // Signal references take priority over generic ones; all omissions remain explicit.
    while (summary.references.length > 8 || Buffer.byteLength(JSON.stringify(summary)) > 2048) {
      summary.referencesOmitted = true;
      if (summary.references.length) summary.references.pop();
      else if (summary.purposes?.length) {summary.purposes.pop(); summary.coverageComplete = false;}
      else throw new Error('Observation metadata exceeds its limit');
    }
    return SelfRunSummary.parse(summary);
  }
  function queue(summary: SelfRunSummary) {
    if (failed) return;
    pending = summary;
    if (writing) return;
    writing = (async () => {
      while (pending && !failed) {
        const next = pending; pending = undefined;
        const result = await options.store.observe(next);
        if (!result.coverageComplete) coverage = false;
        if (!hinted && result.suggestion) {hinted = true; try {options.onSuggestion(result.suggestion);} catch { /* Advisory only. */ }}
      }
    })().catch(unavailable).finally(() => {writing = undefined; if (pending && !failed) queue(pending);});
  }
  return {
    attempt() {if (!failed) attempted++;},
    settled(call) {
      if (failed) return;
      try {
        seconds += call.seconds;
        if (!call.result) {unknown++; return;}
        completed++; model = call.result.model?.slice(0, 160) ?? model;
        if (call.result.reported_cost_usd === null) unknown++; else known += call.result.reported_cost_usd;
        const purpose = call.purpose.slice(0, 40);
        if (!purposes.has(purpose) && purposes.size < 16) purposes.set(purpose, {purpose, completed: 0, seconds: 0, statuses: new Map()});
        const entry = purposes.get(purpose);
        if (entry) {entry.completed++; entry.seconds += call.seconds; entry.statuses.set(call.result.status, (entry.statuses.get(call.result.status) ?? 0) + 1);}
        else coverage = false;
        if (purpose === 'review_context') review++;
        if (purpose === 'browser_diagnosis') readiness++;
        if (purpose === 'review_context' || purpose === 'browser_diagnosis') {
          if (references.length < 8) references.push({run: options.id, artifact: call.artifact, observation: purpose}); else omitted = true;
        }
        // No history, source or raw artifact retrieval is performed by the signal check.
        queue(snapshot());
      } catch {unavailable();}
    },
    async finish(report, failure) {
      if (failed) return;
      try {
        queue(snapshot(report, failure));
        // Slow/unavailable observation storage must not delay cancellation or application delivery.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const drain = async () => {while (writing) await writing;};
        await Promise.race([drain(), new Promise<void>(resolve => {timer = setTimeout(() => {coverage = false; unavailable(); resolve();}, 250);})]);
        if (timer) clearTimeout(timer);
      } catch {unavailable();}
    },
  };
}
