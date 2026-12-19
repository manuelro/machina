import {createHash} from 'node:crypto';
import {z} from 'zod/v4';
import {MAX_SOURCE_RETRIEVALS} from './run-files.js';

export const SELF_DAY = 86_400_000;
export const SELF_WINDOW = 30 * SELF_DAY;
const text = z.string().min(1).max(160);
const amount = z.number().finite().nonnegative();
const count = amount.int();
export const SelfCallStatus = z.enum(['ok', 'blocked', 'error', 'timeout', 'interrupted', 'limit_reached']);
export const SelfReference = z.object({
  run: text, artifact: z.string().min(1).max(160).refine(path =>
    !path.startsWith('/') && !path.includes('\\') && path.split('/').every(part => part !== '.' && part !== '..' && part !== '')),
  observation: z.enum(['review_context', 'browser_diagnosis', 'failure', 'rejection', 'other']),
}).strict();
export const SelfRunSummary = z.object({
  version: z.literal(1), id: text, time: z.iso.datetime(), finalized: z.boolean(),
  mode: z.enum(['production', 'demo', 'replay', 'repair', 'self']),
  code: text.nullable(), prompts: text.nullable(), runtime: text.nullable(), model: text.nullable(),
  task: z.enum(['generated', 'external']).nullable().default(null),
  verification: z.enum(['source', 'browser', 'factory', 'mixed']).nullable().default(null),
  settings: z.string().max(64).nullable().default(null), priorChatCalls: count.default(0),
  outcome: text.nullable(), recoveryParent: text.nullable(), failure: text.nullable(),
  feedback: z.enum(['none', 'rejected', 'other', 'unknown']),
  calls: z.object({
    review_context: count, browser_diagnosis: count, attempted: count, completed: count,
    seconds: amount.nullable(),
  }).strict().refine(calls => calls.completed <= calls.attempted &&
    calls.review_context + calls.browser_diagnosis <= calls.completed, 'Invalid completed-call counts'),
  waitingSeconds: amount.nullable(), checkSeconds: amount.nullable(), knownCostUsd: amount.nullable(), unknownCostCalls: count,
  purposes: z.array(z.object({purpose: z.string().min(1).max(40), completed: count, seconds: amount,
    statuses: z.array(z.object({status: SelfCallStatus, count}).strict()).max(6),
  }).strict()).max(16).nullable().default(null),
  references: z.array(SelfReference).max(8), referencesOmitted: z.boolean(), coverageComplete: z.boolean(),
}).strict().refine(summary => summary.references.every(reference => reference.run === summary.id), 'Reference belongs to another run')
  .refine(summary => Buffer.byteLength(JSON.stringify(summary)) <= 2048, 'Summary exceeds 2 KiB');
export type SelfRunSummary = z.infer<typeof SelfRunSummary>;
export type SelfReference = z.infer<typeof SelfReference>;
export const SelfRule = z.enum(['review_retrieval', 'readiness_diagnosis', 'recurring_failure', 'operator_rejection']);
export type SelfRule = z.infer<typeof SelfRule>;
export type SelfSignal = {
  key: string; rule: SelfRule; issue: string; code: string; count: number;
  runs: string[]; references: SelfReference[]; referencesOmitted: boolean; sharedRecovery: boolean;
};
export function selfSignalKey(rule: SelfRule, issue: string, code: string): string {
  return createHash('sha256').update(JSON.stringify([1, rule, issue, code])).digest('hex');
}
/** Deterministic recent-window selection; never reads the run index or run folders. */
export function recentSelfSummaries(summaries: SelfRunSummary[], cutoff: number, limit = 100): SelfRunSummary[] {
  if (!Number.isFinite(cutoff) || !Number.isInteger(limit) || limit < 0 || limit > 100) throw new Error('Invalid observation selection limits');
  const unique = new Map<string, SelfRunSummary>();
  for (const summary of summaries) {
    const time = Date.parse(summary.time);
    if (summary.mode !== 'production' || time > cutoff || time < cutoff - SELF_WINDOW) continue;
    const previous = unique.get(summary.id);
    if (!previous?.finalized || summary.finalized) unique.set(summary.id, summary);
  }
  return [...unique.values()].sort((a, b) => Date.parse(b.time) - Date.parse(a.time) || a.id.localeCompare(b.id)).slice(0, limit);
}
/** Inputs contain only calls whose terminal replies passed controller integrity checks.
 * Failed terminal statuses count; transport throws do not. Unknown code disables comparisons. */
export function selfSignals(summaries: SelfRunSummary[], cutoff: number): SelfSignal[] {
  const recent = recentSelfSummaries(summaries, cutoff); const signals = new Map<string, SelfSignal>();
  const add = (rule: SelfRule, issue: string, runs: SelfRunSummary[], count: number, observation: SelfReference['observation']) => {
    const code = runs[0].code!; const key = selfSignalKey(rule, issue, code);
    const previous = signals.get(key);
    const merged = recent.filter(run => runs.some(item => item.id === run.id) || previous?.runs.includes(run.id));
    const references = merged.flatMap(run => run.references.filter(ref => ref.observation === observation));
    const parents = merged.map(run => {
      const visited = new Set<string>(); let id = run.id;
      while (!visited.has(id)) {
        visited.add(id); const parent = recent.find(item => item.id === id)?.recoveryParent;
        if (!parent) break;
        id = parent;
      }
      return id;
    });
    signals.set(key, {key, rule, issue, code, count: previous ? previous.count + count : count,
      runs: merged.map(run => run.id), references: references.slice(0, 8),
      referencesOmitted: references.length > 8 || merged.some(run => run.referencesOmitted || !run.references.some(ref => ref.observation === observation)),
      sharedRecovery: new Set(parents).size < parents.length});
  };
  for (const run of recent) {
    if (!run.code || run.code === 'unknown') continue;
    // One or two requests are normal; a run that needed this many had a reviewer searching for its source.
    if (run.calls.review_context >= MAX_SOURCE_RETRIEVALS) add('review_retrieval', 'review_context', [run], run.calls.review_context, 'review_context');
    if (run.calls.browser_diagnosis >= 2) add('readiness_diagnosis', 'browser_diagnosis', [run], run.calls.browser_diagnosis, 'browser_diagnosis');
    if (run.feedback === 'rejected' && run.outcome === 'agent_reviewed') add('operator_rejection', 'accepted_result', [run], 1, 'rejection');
  }
  const failures = new Map<string, SelfRunSummary[]>();
  for (const run of recent) {
    if (!run.finalized || !run.failure || !run.code || run.code === 'unknown') continue;
    const key = JSON.stringify([run.failure, run.code]);
    failures.set(key, [...(failures.get(key) ?? []), run]);
  }
  for (const runs of failures.values()) if (runs.length >= 3) add('recurring_failure', runs[0].failure!, runs, runs.length, 'failure');
  return [...signals.values()].sort((a, b) => a.key.localeCompare(b.key));
}
