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
/** Specifier: one verdict per contract criterion. */
export const Review = z.object({
  status: z.enum(['accepted', 'revise']),
  criteria: z.array(z.object({
    id: z.string(), verdict: z.enum(['met', 'unmet', 'uncertain']), evidence: z.string(),
    gap: z.enum(['none', 'source', 'tests', 'browser']).default('none'),
  }).strict()).min(1),
  issues: strings,
}).strict();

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
