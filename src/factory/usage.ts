import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import {readRunFile} from './run-files.js';

const amount = z.number().nonnegative();
/** Input counts everything the model read, including `cached`, the part reused from the provider's cache. */
const Tokens = z.object({input: amount, cached: amount, output: amount});
const stages = ['chat', 'contract', 'build', 'question', 'review'] as const;
export const CallUsage = z.object({
  stage: z.enum(stages), purpose: z.string().optional(), round: z.number().int().nonnegative(), // the chat and contract are round 0
  seconds: amount, cost_usd: amount.nullable(), tokens: Tokens.nullable(), model: z.string().nullable(),
});
export type CallUsage = z.infer<typeof CallUsage>;
export const RunUsage = z.object({
  allowance_usd: amount.nullable(),
  calls: z.array(CallUsage),
  checks: z.array(z.object({round: z.number().int().positive(), seconds: amount})),
});
export type RunUsage = z.infer<typeof RunUsage>;
export type Spent = {known_usd: number; unknown_calls: number};

const stageOf: Record<string, typeof stages[number]> = {contract: 'contract', implementation: 'build', revision: 'build', clarification: 'question', review: 'review', review_correction: 'review', review_context: 'review', browser_plan: 'review', browser_diagnosis: 'review', review_browser: 'review'};
export const callStage = (purpose: string) => stageOf[purpose] ?? 'build';

/** Claude reports cached input separately; Codex includes it in the input count. Unreported values stay unknown. */
export function readTokens(usage: Record<string, unknown>, runtime: string): z.infer<typeof Tokens> | null {
  const value = (name: string) => typeof usage[name] === 'number' ? usage[name] : null;
  const input = value('input_tokens'); const output = value('output_tokens');
  if (input === null || output === null) return null;
  const cached = value('cache_read_tokens') ?? 0;
  return {input: runtime === 'codex' ? input : input + cached + (value('cache_write_tokens') ?? 0), cached, output};
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
export const callSeconds = (calls: CallUsage[]) => sum(calls.map(call => call.seconds));
export function totals(calls: CallUsage[]): {seconds: number; spent: Spent; tokens: z.infer<typeof Tokens> | null} {
  const tokens = calls.flatMap(call => call.tokens ?? []);
  return {seconds: callSeconds(calls),
    spent: {known_usd: sum(calls.map(call => call.cost_usd ?? 0)), unknown_calls: calls.filter(call => call.cost_usd === null).length},
    // One unreported call makes the total unknown, not smaller.
    tokens: calls.length && tokens.length === calls.length ? {input: sum(tokens.map(t => t.input)), cached: sum(tokens.map(t => t.cached)), output: sum(tokens.map(t => t.output))} : null};
}

const Message = z.object({purpose: z.string().optional(), reply: z.object({
  elapsed_seconds: amount, reported_cost_usd: amount.nullable(), usage: z.record(z.string(), z.unknown()), model: z.string().nullish(),
}).optional()});
const SavedSettings = z.object({runtime: z.string(), limits: z.object({allowance_usd: amount})});
/** Rebuild usage for runs saved before reports included it. Their checks and waiting time were never recorded. */
export async function loadUsage(runDirectory: string): Promise<(RunUsage & {runtime: string}) | undefined> {
  try {
    const settings = SavedSettings.parse(parse(await readFile(join(runDirectory, 'settings.yml'), 'utf8')));
    const calls: CallUsage[] = []; let purpose = ''; let round = 0;
    for (const line of (await readRunFile(runDirectory, 'messages.jsonl')).split('\n').filter(Boolean)) {
      const message = Message.parse(JSON.parse(line));
      if (message.purpose) {
        if (callStage(message.purpose) === 'build' && (round === 0 || callStage(purpose) === 'review')) round++;
        purpose = message.purpose;
      } else if (message.reply) {
        const {reply} = message;
        calls.push({stage: callStage(purpose), purpose, round, seconds: reply.elapsed_seconds, cost_usd: reply.reported_cost_usd, tokens: readTokens(reply.usage, settings.runtime), model: reply.model ?? null});
      }
    }
    return {runtime: settings.runtime, allowance_usd: settings.limits.allowance_usd, calls, checks: []};
  } catch {return undefined;}
}
