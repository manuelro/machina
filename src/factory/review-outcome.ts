import type {RunReport, ReviewSummary} from './controller.js';

export type VerificationCheck = {id: string; description: string; evidence: string};
export function verificationOnly(review: ReviewSummary): boolean {
  return review.criteria.some(criterion => criterion.verdict === 'uncertain')
    && !review.criteria.some(criterion => criterion.verdict === 'unmet');
}
/**
 * For a repair whose free checks pass: the criteria worth another paid round. A rare case never is. Nor is an objection
 * to something the previous review accepted, unless the latest edits broke it. Both are noted for the operator instead.
 */
export function blockingObjections(review: ReviewSummary, earlier?: ReviewSummary): ReviewSummary['criteria'] {
  return review.criteria.filter(({id, verdict, impact}) => verdict === 'unmet' && impact !== 'rare'
    && (impact === 'regression' || earlier?.criteria.find(criterion => criterion.id === id)?.verdict !== 'met'));
}
/** Includes older runs which used the cycle limit for a verification-only stop. */
function stoppedForEvidence(report: RunReport): boolean {
  if (report.externalProject && report.status === 'verification_needed') return !report.checks?.some(check => !check.passed);
  if (!report.buildPassed || report.checks?.some(check => !check.passed) || report.workspaceMatchesBuild === false) return false;
  if (report.status === 'verification_needed') return true;
  return report.workspaceMatchesBuild === true && ['limit_reached', 'blocked'].includes(report.status)
    && Boolean(report.review && verificationOnly(report.review));
}
/** Criteria the operator may confirm: the review could not prove them, and nothing found them wrong. */
export function confirmableChecks(report: RunReport): string[] {
  if (report.selfHeal || !report.review || !verificationOnly(report.review) || !stoppedForEvidence(report)) return [];
  return report.review.criteria.filter(criterion => criterion.verdict === 'uncertain').map(criterion => criterion.id);
}
export const isConfirmed = (report: RunReport, id: string) => Boolean(report.confirmed?.some(item => item.id === id)) && confirmableChecks(report).includes(id);
/** Every criterion the review left open was confirmed by the operator. The agents' verdicts stay as they were. */
export function humanVerified(report: RunReport): boolean {
  const open = confirmableChecks(report);
  return open.length > 0 && open.every(id => isConfirmed(report, id));
}
export const isVerificationPending = (report: RunReport): boolean => stoppedForEvidence(report) && !humanVerified(report);
export const isComplete = (report: RunReport): boolean => report.status === 'agent_reviewed' || humanVerified(report);
/** Pending checks that the operator has not confirmed. */
export const openChecks = (report: RunReport): VerificationCheck[] => pendingChecks(report).filter(check => !isConfirmed(report, check.id));
export function pendingChecks(report: RunReport): VerificationCheck[] {
  return report.verificationNeeded ?? report.review?.criteria.filter(criterion => criterion.verdict === 'uncertain')
    .map(criterion => ({id: criterion.id, description: '', evidence: criterion.evidence})) ?? [];
}
