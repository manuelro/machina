import {stripVTControlCharacters} from 'node:util';
import type {RunReport} from './controller.js';
import type {FactoryCheck, BrowserObservation} from './evidence.js';
import type {Spent} from './usage.js';
import type {AccountWindows} from '../runtime/bridge.js';
import type {SelfReference} from './self-signals.js';

/** What the controller reports while it works. The terminal draws its progress from these alone. */
export type ProgressEvent =
  | {type: 'advisory'; key: string; rule: string; count: number; references?: SelfReference[]}
  | {type: 'observations_unavailable'}
  | {type: 'contract'; improving: boolean}
  | {type: 'approved'; criteria: number; byOperator: boolean; waited?: number}
  | {type: 'spent'; spent: Spent; allowance_usd: number}
  | {type: 'account'; windows: AccountWindows}
  | {type: 'step'; round: number; limit: number; step: Step; note?: string}
  | {type: 'checked'; round: number; passed: boolean; summary: string; failures: string[]}
  | {type: 'rejected'; round: number; summary: string; failures: string[]};
export type Step = 'build' | 'check' | 'review';
export const steps: Step[] = ['build', 'check', 'review'];

export type RoundOutcome = {result: 'accepted' | 'rejected' | 'pending' | 'stopped'; text: string; failures: string[]};
export type RoundProgress = {
  number: number; limit: number; step: Step; note?: string;
  /** When each step started and, once done, how long it took, in milliseconds. */
  started: number; took: Partial<Record<Step, number>>;
  checked?: {passed: boolean; summary: string; failures: string[]};
  outcome?: RoundOutcome;
};
/** `waited` is the approval time, in milliseconds, left out of the total. */
export type Progress = {advisory?: {key: string; rule: string; count: number}; observationsUnavailable?: boolean; started: number; waited?: number; spent?: Spent; allowance_usd?: number; account?: AccountWindows; improving: boolean; criteria?: number; byOperator: boolean; stopped?: string; rounds: RoundProgress[]};

/** Failing test names from common runners: node:test, Vitest, Jest and TAP. Empty if unrecognized. */
export function failedTests(output: string): string[] {
  const names = new Set<string>();
  for (const line of stripVTControlCharacters(output).split('\n')) {
    const name = /^\s*(?:[✖✕✗×]|not ok \d+ -)\s+(.+?)(?:\s+\(?\d+(?:\.\d+)?\s?m?s\)?)?\s*$/.exec(line)?.[1];
    if (name && name !== 'failing tests:') names.add(name);
  }
  return [...names];
}

/** Small operator-facing description; raw DOM/CSS values stay in browser artifacts. */
export function browserCheckSummary(record: BrowserObservation): string {
  const location = `${record.criterionIds.join(', ')} · ${record.viewport.width}×${record.viewport.height}`;
  if (record.failureKind === 'application') return `${location}: ${record.actual.replace(/\s+/g, ' ').slice(0, 200)}`;
  if (record.outcome === 'blocked') return `${location}: ${record.actual.replace(/\s+/g, ' ').slice(0, 130)}`;
  const property = record.action.split(' ').at(-1) || 'Browser check';
  return `${location}: ${property} ${record.action.startsWith('style_match ') ? 'differs from reference' : 'check failed'}`;
}

const checkNames = {build: 'build', typecheck: 'types', test: 'tests'};
function list(kinds: FactoryCheck['kind'][]): string {
  const names = kinds.map(kind => checkNames[kind]);
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? 'checks';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
/** "Tests failed", or "Build and tests passed". */
export function describeChecks(checks: FactoryCheck[]): {passed: boolean; summary: string; failures: string[]} {
  const failed = checks.filter(check => !check.passed);
  return {passed: !failed.length, summary: `${list((failed.length ? failed : checks).map(check => check.kind))} ${failed.length ? 'failed' : 'passed'}`,
    failures: failed.flatMap(check => check.kind === 'test' ? failedTests(check.output ?? '') : [])};
}
/** Why a round was not accepted. A failed script counts against every criterion it covers, so name the check instead. */
export function describeProblem(checks: FactoryCheck[], criteria: {id: string; verdict: string}[]): {summary: string; failures: string[]} {
  const checked = describeChecks(checks);
  if (!checked.passed) return checked;
  const ids = (verdict: string) => criteria.filter(criterion => criterion.verdict === verdict).map(criterion => criterion.id);
  const unmet = ids('unmet'); const unproven = ids('uncertain');
  return {failures: [], summary: unmet.length ? `${unmet.join(', ')} not met` : unproven.length ? `${unproven.join(', ')} not proven` : 'Review not accepted'};
}

/** Pure: the same events at the same times always give the same progress. */
export function advance(progress: Progress | undefined, event: ProgressEvent, now: number): Progress {
  if (event.type === 'contract' || !progress) {
    progress = {started: now, improving: event.type === 'contract' && event.improving, byOperator: false, rounds: []};
    if (event.type === 'contract') return progress;
  }
  if (event.type === 'advisory') return {...progress, advisory: progress.advisory ?? {key: event.key, rule: event.rule, count: event.count}};
  if (event.type === 'observations_unavailable') return {...progress, observationsUnavailable: true};
  if (event.type === 'approved') return {...progress, criteria: event.criteria, byOperator: event.byOperator, waited: event.waited};
  if (event.type === 'spent') return {...progress, spent: event.spent, allowance_usd: event.allowance_usd};
  if (event.type === 'account') return {...progress, account: event.windows};
  const round = progress.rounds.find(item => item.number === event.round);
  const replace = (next: RoundProgress): Progress => ({...progress, rounds: [...progress.rounds.filter(item => item.number !== next.number), next]});
  if (event.type === 'step') {
    if (!round) return replace({number: event.round, limit: event.limit, step: event.step, note: event.note, started: now, took: {}});
    if (round.step === event.step) return replace({...round, note: event.note}); // same step, new detail: keep its timer
    return replace({...round, step: event.step, note: event.note, started: now, took: {...round.took, [round.step]: now - round.started}});
  }
  if (!round) return progress;
  if (event.type === 'checked') return replace({...round, checked: {passed: event.passed, summary: event.summary, failures: event.failures}});
  return replace({...round, outcome: {result: 'rejected', text: `${event.summary} → sent back to the Builder`, failures: event.failures}});
}

const during: Record<Step, string> = {build: 'during the build', check: 'during the checks', review: 'during the review'};
/** Close whatever was still open, using the report as the source of truth. */
export function finish(progress: Progress, report: RunReport): Progress {
  const cancelled = report.status === 'interrupted';
  const last = progress.rounds.at(-1);
  if (!last) return {...progress, stopped: cancelled ? 'you cancelled' : 'the run ended before any code was written'};
  if (last.outcome) return progress;
  const checks = last.checked?.summary ?? 'Checks passed';
  const reviewed = report.review && report.cycles_used === last.number;
  let outcome: RoundOutcome;
  if (report.status === 'agent_reviewed') outcome = {result: 'accepted', text: `${checks} → accepted${report.notes?.length ? `, ${report.notes.length} noted for you` : ''}`, failures: []};
  else if (report.status === 'verification_needed') outcome = {result: 'pending', text: `${checks} → waiting for evidence`, failures: []};
  else if (reviewed) {
    const problem = describeProblem(report.checks ?? [], report.review!.criteria);
    outcome = {result: 'rejected', text: `${problem.summary} → ${report.status === 'limit_reached' && report.cycles_used >= report.cycles_limit ? 'round limit reached' : 'stopped'}`, failures: problem.failures};
  } else outcome = {result: 'stopped', text: `Stopped: ${cancelled ? 'you cancelled' : 'the run ended'} ${during[last.step]}`, failures: last.checked?.failures ?? []};
  return {...progress, rounds: [...progress.rounds.slice(0, -1), {...last, outcome}]};
}
