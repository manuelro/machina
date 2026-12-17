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
