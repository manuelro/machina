import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';

/** Optional, so settings saved by older runs still load. */
export const StorageSettings = z.object({
  max_total_gb: z.number().finite().positive().default(2), compress_after_days: z.number().finite().nonnegative().default(2),
  min_free_disk_gb: z.number().finite().nonnegative().default(5),
}).strict();
export type StorageSettings = z.infer<typeof StorageSettings>;
export const SelfLimits = z.object({
  window_days: z.number().int().positive().max(30).default(30), runs: z.number().int().positive().max(20).default(20),
  detailed_runs: z.number().int().positive().max(3).default(3), reads: z.number().int().positive().max(40).default(40),
  history_bytes: z.number().int().positive().max(1048576).default(1048576), history_characters: z.number().int().positive().max(48000).default(48000),
  retrieval_seconds: z.number().finite().positive().max(15).default(15), calls: z.number().int().positive().max(2).default(2),
  seconds: z.number().finite().positive().max(180).default(180), source_files: z.number().int().positive().max(16).default(16),
  source_reads: z.number().int().positive().max(24).default(24), source_bytes: z.number().int().positive().max(262144).default(262144),
  source_seconds: z.number().finite().positive().max(15).default(15), prompt_characters: z.number().int().positive().max(80000).default(80000),
}).strict();
export type SelfLimits = z.infer<typeof SelfLimits>;
export const SelfSettings = z.object({
  enabled: z.boolean().default(true), runtime: z.enum(['claude', 'codex']).optional(),
  allowance_usd: z.number().finite().positive().default(.5),
  limits: SelfLimits.optional(),
}).strict();
/** The one call that proposes how to repair Machina. Its limit is apart from any run's allowance. */
export const SelfHealSettings = z.object({allowance_usd: z.number().finite().positive().default(1)}).strict();
export const selfHealUsd = (settings?: Settings) => settings?.self_heal?.allowance_usd ?? 1;
export const Settings = z.object({
  storage: StorageSettings.optional(),
  self: SelfSettings.optional(),
  self_heal: SelfHealSettings.optional(),
  runtime: z.enum(['claude', 'codex']),
  limits: z.object({
    cycles: z.number().int().positive().max(3), questions: z.number().int().positive().max(2),
    agent_seconds: z.number().positive().max(600), run_seconds: z.number().positive().max(2700),
    check_seconds: z.number().positive().max(300), allowance_usd: z.number().finite().positive(),
    minimum_call_usd: z.number().positive().min(.25),
    chat_messages: z.number().int().positive().max(20).default(10),
    /** Optional without a default, so that runs saved before them still compare as having the same limits. */
    command_seconds: z.number().positive().max(600).optional(), session_ask_percent: z.number().positive().max(100).optional(),
  }).strict(),
}).strict();
export type Settings = z.infer<typeof Settings>;
/** One command of the Builder. `agent_seconds` counts only the model's own time. */
export const commandSeconds = (settings: Settings) => settings.limits.command_seconds ?? 300;
/** How much of the account may be used before Machina asks whether to start another call. */
export const sessionAskPercent = (settings: Settings) => settings.limits.session_ask_percent ?? 85;
export async function loadSettings(path = resolve('settings.yml')): Promise<Settings> {
  return Settings.parse(parse(await readFile(path, 'utf8')));
}
export function runsDirectory(): string {return resolve(process.env.FACTORY_RUNS_DIR ?? 'runs');}
