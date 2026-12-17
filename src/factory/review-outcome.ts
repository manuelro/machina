import type {RunReport, ReviewSummary} from './controller.js';

export type VerificationCheck = {id: string; description: string; evidence: string};
export function verificationOnly(review: ReviewSummary): boolean {
  return review.criteria.some(criterion => criterion.verdict === 'uncertain')
    && !review.criteria.some(criterion => criterion.verdict === 'unmet');
}
/** Includes older runs which used the cycle limit for a verification-only stop. */
export function isVerificationPending(report: RunReport): boolean {
  if (!report.buildPassed || report.checks?.some(check => !check.passed) || report.workspaceMatchesBuild === false) return false;
  if (report.status === 'verification_needed') return true;
  return report.workspaceMatchesBuild === true && ['limit_reached', 'blocked'].includes(report.status)
    && Boolean(report.review && verificationOnly(report.review));
}
export function pendingChecks(report: RunReport): VerificationCheck[] {
  return report.verificationNeeded ?? report.review?.criteria.filter(criterion => criterion.verdict === 'uncertain')
    .map(criterion => ({id: criterion.id, description: '', evidence: criterion.evidence})) ?? [];
}
