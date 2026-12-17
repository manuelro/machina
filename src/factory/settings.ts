import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';

export const Settings = z.object({
  runtime: z.enum(['claude', 'codex']),
  limits: z.object({
    cycles: z.number().int().positive().max(3), questions: z.number().int().positive().max(2),
    agent_seconds: z.number().positive().max(600), run_seconds: z.number().positive().max(2700),
    check_seconds: z.number().positive().max(300), allowance_usd: z.number().positive().max(5),
    minimum_call_usd: z.number().positive().min(.25),
    chat_messages: z.number().int().positive().max(20).default(10),
  }).strict(),
}).strict();
export type Settings = z.infer<typeof Settings>;
export async function loadSettings(path = resolve('settings.yml')): Promise<Settings> {
  return Settings.parse(parse(await readFile(path, 'utf8')));
}
export function runsDirectory(): string {return resolve(process.env.FACTORY_RUNS_DIR ?? 'runs');}
