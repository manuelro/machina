import type {ReviewSummary} from './controller.js';
import {z} from 'zod/v4';

export const evidenceMethods = ['source', 'test', 'build', 'browser'] as const;
export type EvidenceMethod = typeof evidenceMethods[number];
export const criterionSchema = z.object({
  id: z.string().regex(/^AC-\d+$/), description: z.string().min(1),
  title: z.string().default(''), // short name for lists; empty in runs saved before titles existed
  scope: z.enum(['change', 'preservation']).default('change'),
  verification: z.enum(evidenceMethods).default('source'),
}).strict();
export type ContractCriterion = z.infer<typeof criterionSchema>;
export const factoryCheckSchema = z.object({
  kind: z.enum(['build', 'typecheck', 'test']), passed: z.boolean(),
  command: z.array(z.string()), log: z.string().nullable(), reason: z.string(), output: z.string().optional(),
});
export type FactoryCheck = z.infer<typeof factoryCheckSchema>;
export type RequiredCheck = 'test';

export function assertReviewCoverage(criteria: ContractCriterion[], review: ReviewSummary): void {
  const ids = new Set(criteria.map(criterion => criterion.id));
  if (review.criteria.length !== ids.size || new Set(review.criteria.map(criterion => criterion.id)).size !== ids.size
      || review.criteria.some(criterion => !ids.has(criterion.id))) {
    throw new Error('Review must cover every contract criterion exactly once, with no unknown IDs');
  }
}
export function reviewScopeErrors(criteria: ContractCriterion[], review: ReviewSummary): string[] {
  return review.criteria.flatMap(criterion => {
    const method = criteria.find(expected => expected.id === criterion.id)?.verification;
    const gap = criterion.gap ?? 'none';
    if (criterion.verdict === 'uncertain' && gap === 'none') return [`${criterion.id}: uncertainty must identify the actual missing evidence`];
    if (gap === 'browser' && method !== 'browser') return [`${criterion.id}: browser observations are outside its approved ${method} verification method`];
    if (gap === 'tests' && method !== 'test') return [`${criterion.id}: new automated-test requirements cannot be added to a ${method} criterion`];
    if (criterion.verdict !== 'uncertain' && gap !== 'none') return [`${criterion.id}: met/unmet verdicts must use gap=none`];
    return [];
  });
}

/** Observed by the controller, never inferred from a Builder claim. */
export const browserObservationSchema = z.object({
  id: z.string(), criterionIds: z.array(z.string()), round: z.number().int().nonnegative(),
  stage: z.enum(['before', 'after']), timestamp: z.string(), url: z.string(),
  server: z.object({pid: z.number().int().positive(), project: z.string(), owned: z.boolean()}),
  viewport: z.object({width: z.number(), height: z.number()}), reducedMotion: z.boolean(),
  purpose: z.enum(['readiness', 'acceptance']).optional(),
  failureKind: z.enum(['application', 'environment']).optional(), errorSignature: z.string().optional(),
  state: z.string().optional(), checkKey: z.string().optional(), superseded: z.boolean().optional(),
  action: z.string(), expected: z.string(), actual: z.string(),
  outcome: z.enum(['passed', 'failed', 'blocked', 'observed']), artifact: z.string().optional(),
  /** The original exception, for diagnosis only. It is never part of a prompt. */
  error: z.string().optional(),
});
export type BrowserObservation = z.infer<typeof browserObservationSchema>;

/** Current proof first; verbose DOM inspection must not crowd out other viewports or executable results. */
export function browserEvidenceSummary(records: BrowserObservation[], round: number, stage: 'before' | 'after', blocker?: string): string {
  const current = records.filter(record => !record.superseded && record.round === round && record.stage === stage);
  const compact = (record: BrowserObservation) => ({id: record.id, criterionIds: record.criterionIds, round, stage,
    viewport: record.viewport, reducedMotion: record.reducedMotion, url: record.url, action: record.action,
    purpose: record.purpose, failureKind: record.failureKind, errorSignature: record.errorSignature,
    expected: record.expected, actual: record.actual.slice(0, 2000),
    outcome: record.outcome, artifact: record.artifact});
  // Round-robin through states: a large desktop batch cannot starve mobile or reduced motion.
  const groups = new Map<string, BrowserObservation[]>();
  for (const record of current) {
    const key = record.state ?? JSON.stringify([record.url, record.viewport, record.reducedMotion]);
    const group = groups.get(key) ?? []; group.push(record); groups.set(key, group);
  }
  const balanced: BrowserObservation[] = [];
  for (const outcome of ['blocked', 'failed', 'passed', 'observed']) {
    const queues = [...groups.values()].map(group => group.filter(record => record.outcome === outcome));
    while (queues.some(queue => queue.length)) for (const queue of queues) {const record = queue.shift(); if (record) balanced.push(record);}
  }
  const observations: ReturnType<typeof compact>[] = []; let used = 0;
  for (const record of balanced) {
    const value = compact(record); const size = JSON.stringify(value).length + 1;
    if (used + size > 31_000) continue;
    used += size; observations.push(value);
  }
  return JSON.stringify({blocker: blocker?.slice(0, 500) ?? null, observations, omitted: current.length - observations.length});
}

/** Pick representative images across viewport/media before adding additional states. Newest capture wins within a state. */
export function browserImageEvidence(records: BrowserObservation[]): BrowserObservation[] {
  const newest = [...records].reverse().filter(record => !record.superseded && record.artifact);
  const selected: BrowserObservation[] = []; const seen = new Set<string>(); const artifacts = new Set<string>();
  for (const uniqueViewport of [true, false]) for (const record of newest) {
    const key = JSON.stringify([record.url, record.viewport, record.reducedMotion]);
    if (artifacts.has(record.artifact!) || (uniqueViewport && seen.has(key))) continue;
    selected.push(record); seen.add(key); artifacts.add(record.artifact!);
  }
  return selected;
}
