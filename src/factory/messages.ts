import {z} from 'zod/v4';
import {ChangePlan} from './change-plan.js';
import {criterionSchema} from './evidence.js';

// Single source for every agent reply: these definitions validate replies and
// generate the JSON Schema sent to the runtime.
const strings = z.array(z.string());
const shared = {
  overview: z.object({title: z.string().default(''), summary: z.string().min(1), stack: strings, reuses_existing_assets: z.boolean(), assets_note: z.string()}).strict(),
  criteria: z.array(criterionSchema).min(1),
  assumptions: strings,
};
/** Specifier: the contract for a new app. */
export const Spec = z.object({...shared, change_plan: ChangePlan.optional()}).strict();
export type Spec = z.infer<typeof Spec>;
/** Specifier: the contract for an existing app, which must include a change plan. */
export const ImprovementSpec = z.object({...shared, change_plan: ChangePlan}).strict();
/** Builder: work ready for review, one question, or a concrete blocker. */
export const Submission = z.object({
  status: z.enum(['ready_for_review', 'question', 'blocked']), summary: z.string(),
  changed_files: strings, commands: strings, outcomes: strings, gaps: strings, question: z.string(), reason: z.string(),
}).strict();
export type SubmissionReply = z.infer<typeof Submission>;
/** Specifier: an answer within the existing scope, or blocked. */
export const Clarification = z.object({status: z.enum(['answered', 'blocked']), answer: z.string(), criteria: strings, reason: z.string()}).strict();
/** One piece of source a reviewer still needs. Unused fields are empty or zero. `path` may be empty for a name whose file is unknown. */
export const SourceNeed = z.object({id: z.string(), want: z.enum(['lines', 'name', 'file']), path: z.string(), name: z.string(), start: z.number().int(), end: z.number().int()}).strict();
export type SourceNeed = z.infer<typeof SourceNeed>;
/** Specifier: one verdict per contract criterion. */
export const Review = z.object({
  status: z.enum(['accepted', 'revise']),
  criteria: z.array(z.object({
    id: z.string(), verdict: z.enum(['met', 'unmet', 'uncertain']), evidence: z.string(),
    gap: z.enum(['none', 'source', 'tests', 'browser']).default('none'),
  }).strict()).min(1),
  issues: strings, /** Exactly which source is missing, for criteria with gap: source. */ needs: z.array(SourceNeed).default([]),
}).strict();

/** Specifier: a review of a repair to Machina. `impact` decides whether an unmet criterion is worth another paid round. */
export const RepairReview = Review.extend({criteria: z.array(Review.shape.criteria.element.extend({impact: z.enum(['none', 'regression', 'realistic', 'rare'])})).min(1)});

/** Controller-executed browser operations; no agent-supplied JavaScript. */
const browserAction = z.object({
  kind: z.enum(['click', 'hover', 'fill', 'scroll', 'wait', 'reveal']),
  selector: z.string().max(600), value: z.string().max(500),
  amount: z.number().finite().min(0).max(5000),
}).strict();
const browserAssertion = z.object({
  purpose: z.enum(['readiness', 'acceptance']).optional(),
  criterion_ids: z.array(z.string()).min(1).max(24),
  selector: z.string().min(1).max(600),
  kind: z.enum(['inspect', 'visible', 'text', 'style', 'style_match', 'attribute', 'rect']),
  property: z.string().max(100), expected: z.string().max(500),
  comparison: z.enum(['equals', 'contains', 'not_equals', 'greater', 'less']),
}).strict();
export const BrowserPlan = z.object({
  supersedes: z.array(z.string()).max(40).optional(),
  pages: z.array(z.object({
    path: z.string().min(1).max(500).refine(path => path.startsWith('/') && !path.startsWith('//') && !path.includes('\\'), 'Use an app-relative route'),
    width: z.number().int().min(320).max(2560), height: z.number().int().min(400).max(1600),
    reduced_motion: z.boolean(),
    actions: z.array(browserAction).max(20),
    assertions: z.array(browserAssertion).min(1).max(32),
  }).strict()).min(1).max(8),
}).strict();
export const BrowserPlanReply = BrowserPlan.extend({supersedes: z.array(z.string()).max(40), pages: BrowserPlan.shape.pages.element.extend({assertions: z.array(browserAssertion.extend({purpose: z.enum(['readiness', 'acceptance'])})).min(1).max(32)}).array().min(1).max(8)});
/** Constrain the paid reply as well as validating its criterion IDs after receipt. */
export function browserPlanSchema(ids: string[]): Json {
  if (!ids.length) throw new Error('Browser planning requires approved browser criteria');
  const assertion = BrowserPlanReply.shape.pages.element.shape.assertions.element.extend({criterion_ids: z.array(z.enum(ids as [string, ...string[]])).min(1).max(24)});
  return wireSchema(BrowserPlanReply.extend({pages: z.array(BrowserPlanReply.shape.pages.element.extend({assertions: z.array(assertion).min(1).max(32)})).min(1).max(8)}));
}
/** Diagnosis cannot express new acceptance requirements or change viewport coverage. */
export const BrowserReadinessDiagnosis = z.object({
  supersedes: z.array(z.string()).max(40),
  states: z.array(z.object({
    page: z.number().int().min(0).max(7),
    selectors: z.array(z.object({from: z.string().min(1).max(600), to: z.string().min(1).max(600)}).strict()).max(12),
    actions: z.array(browserAction.extend({kind: z.enum(['wait', 'reveal'])})).max(8),
    checks: z.array(browserAssertion.omit({purpose: true}).extend({kind: z.enum(['inspect', 'visible', 'style', 'attribute', 'text', 'rect'])})).max(16),
  }).strict()).max(8),
}).strict();
export type BrowserReadinessDiagnosis = z.infer<typeof BrowserReadinessDiagnosis>;
export type BrowserPlan = z.infer<typeof BrowserPlan>;
export function validateBrowserPlan(plan: BrowserPlan, ids: string[]): void {
  const pages = plan.pages;
  if (new Set(pages.map(page => page.path)).size > 3 || new Set(pages.map(page => `${page.width}x${page.height}`)).size > 4
      || pages.reduce((n, page) => n + page.actions.length, 0) > 20
      || pages.reduce((n, page) => n + page.assertions.length, 0) > 96) throw new Error('Browser plan exceeds route, viewport, action or assertion limits');
  for (const page of pages) {
    const classified = page.assertions.every(assertion => assertion.purpose !== undefined);
    if (classified) for (const assertion of page.assertions) {
      if (assertion.kind === 'style_match' && !page.assertions.some(probe => probe.purpose === 'readiness' && probe.kind === 'visible' && probe.selector === assertion.expected && probe.expected === 'true')) {
        throw new Error('A reference comparison requires a painted-visibility readiness check for its reference selector');
      }
    }
  }
  const covered = new Set<string>();
  for (const page of pages) for (const assertion of page.assertions) for (const id of assertion.criterion_ids) {
    if (!ids.includes(id)) throw new Error(`Unknown browser criterion: ${id}`);
    if (assertion.kind !== 'inspect' && assertion.purpose !== 'readiness') covered.add(id);
  }
  if (ids.some(id => !covered.has(id))) throw new Error('Every browser criterion needs at least one executable assertion');
}

/** Specifier: one chat reply, with the whole brief as it now stands. */
const briefTexts = z.array(z.string().min(1)).max(24);
// Numbers follow the contract's criteria, so "drop 4" means the same to everyone.
const briefItem = z.object({number: z.number().int().positive(), text: z.string().min(1)}).strict();
const briefItems = z.array(briefItem).max(24);
export const ChatReply = z.object({
  message: z.string().min(1),
  brief: z.object({build: z.string().min(1), must: briefItems, keep: briefItems, leave_out: briefTexts, open: briefTexts}).strict(),
}).strict();
export type BriefItem = z.infer<typeof briefItem>;
export type Brief = z.infer<typeof ChatReply>['brief'];

/** Specifier: an approved explanation of one undelivered run. */
const postmortemClaim = z.object({claim: z.string().min(1), basis: z.enum(['observed', 'hypothesis']), evidence: z.array(z.string()).max(6)}).strict();
const postmortemClaims = z.array(postmortemClaim);
export const PostmortemReply = z.object({
  requested: z.string().min(1), delivered: z.string().min(1), causal_chain: postmortemClaims.min(1).max(6), contributing: postmortemClaims.max(5),
  prevention: z.array(z.object({fix: z.string().min(1), regression_test: z.string().min(1)}).strict()).max(4), open_questions: z.array(z.string().min(1)).max(5),
}).strict();
export type PostmortemReply = z.infer<typeof PostmortemReply>;

const selfHealOption = z.object({
  kind: z.enum(['fix', 'capture_evidence']), title: z.string().min(1), cause: postmortemClaim, confidence: z.enum(['low', 'medium', 'high']), disproved_by: z.string().min(1),
  change: z.string().min(1), files: z.array(z.string().min(1)).min(1).max(8), size: z.enum(['small', 'medium', 'large']), risk: z.string().min(1),
  test: z.object({level: z.enum(['offline', 'small_live_call', 'full_run']), description: z.string().min(1)}).strict(),
}).strict();
export const SelfHealReply = z.object({options: z.array(selfHealOption).min(1).max(3), open_questions: z.array(z.string().min(1)).max(5)}).strict();
export type SelfHealReply = z.infer<typeof SelfHealReply>;
const selfText = z.string().min(1).max(1200);
const selfCitation = z.object({id: z.string().min(1).max(32), start: z.number().int().positive().nullable(), end: z.number().int().positive().nullable()}).strict();
export const SelfAssessmentReply = z.object({
  outcome: z.enum(['findings', 'no_change', 'more_evidence']), message: z.string().min(1).max(1600),
  /** The answer in labelled parts. Introspections saved before there were any have none. The prompt asks for short texts; the limits here are wide, because a reply that breaks one is lost after it was paid for. */
  points: z.array(z.object({about: z.enum(['next', 'seen', 'repaired', 'unknown']), text: selfText}).strict()).max(8).default([]),
  findings: z.array(z.object({
    title: z.string().min(1).max(160), basis: z.enum(['observed', 'hypothesis']), evidence: z.array(selfCitation).max(8),
    current_cause: z.enum(['present', 'absent', 'unknown']), confidence: z.enum(['low', 'medium', 'high']),
    alternatives: z.array(selfText).max(4), disproved_by: selfText,
    recommendation: z.object({action: z.enum(['no_change', 'collect_evidence', 'propose_experiment', 'self_heal']), description: selfText}).strict(),
    experiment: z.object({change: selfText, expected_benefit: selfText, quality_constraints: selfText,
      cheapest_proof: selfText, comparison: selfText, accept: selfText, reject: selfText}).strict().nullable(),
  }).strict()).max(3),
  open_questions: z.array(selfText).max(5),
}).strict();
export type SelfAssessmentReply = z.infer<typeof SelfAssessmentReply>;
/** When the evidence does not settle the cause, only better evidence can be proposed. */
export const SelfHealEvidenceReply = SelfHealReply.extend({options: z.array(selfHealOption.extend({kind: z.enum(['capture_evidence'])})).min(1).max(3)});

type Json = {[key: string]: unknown};
/**
 * JSON Schema for a runtime's structured output. Strict providers need every
 * property required, so optional ones are left out: a new app is never asked
 * for a change plan. Keywords providers may reject stay as local checks only.
 */
export function wireSchema(schema: z.ZodType): Json {
  const json = z.toJSONSchema(schema, {override: ({jsonSchema}) => {
    const node = jsonSchema as Json;
    delete node.default; delete node.pattern;
    if (node.type !== 'object') return;
    const required = new Set(node.required as string[] | undefined);
    node.properties = Object.fromEntries(Object.entries(node.properties as Json).filter(([name]) => required.has(name)));
  }}) as Json;
  delete json.$schema;
  return json;
}

/** Contract-driven responsive coverage; does not silently raise source-only criteria. */
export function requiredBrowserWidths(criteria: {verification: string; description: string; title?: string}[]): number[] {
  const text = criteria.filter(criterion => criterion.verification === 'browser').map(criterion => `${criterion.title ?? ''} ${criterion.description}`).join(' ').toLowerCase();
  const widths = new Set<number>();
  if (/\b(mobile|phone|small|narrow)\b/.test(text)) widths.add(390);
  if (/\b(tablet|medium|md)\b/.test(text)) widths.add(800);
  if (/\b(desktop|large|wide|lg)\b/.test(text)) widths.add(1440);
  if (/responsive|breakpoint/.test(text) && widths.size === 0) {widths.add(390); widths.add(1440);}
  for (const match of text.matchAll(/\b(\d{3,4})\s*(?:px|pixels)\b/g)) {
    const width = Number(match[1]); if (width >= 320 && width <= 2560) widths.add(width);
  }
  return [...widths].sort((a,b) => a-b);
}
