import {appendFileSync, mkdirSync} from 'node:fs';
import {readFile, rename, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod/v4';
import {redact} from './run-log.js';

export const RUN_INDEX = 'index.jsonl';
const amount = z.number().nonnegative();
const RunRecord = z.object({
  type: z.literal('run'), id: z.string().min(1), t: z.string(), title: z.string(), outcome: z.string(), reason: z.string(),
  cause: z.string().optional(), fingerprint: z.string().optional(), stage: z.string().optional(),
  cost_usd: amount.nullable(), /** The part spent after the contract, which is what an estimate predicts. */ built_usd: amount.nullable().optional(), elapsed_seconds: amount, waiting_seconds: amount, contract_seconds: amount, cycles_used: z.number().int().nonnegative(),
  runtime: z.string(), commit: z.string(), code: z.string(), demo: z.boolean().optional(), replay: z.boolean().optional(),
});
const Record = z.discriminatedUnion('type', [RunRecord,
  z.object({type: z.literal('feedback'), id: z.string(), t: z.string(), text: z.string()}),
  z.object({type: z.literal('pin'), id: z.string(), t: z.string(), pinned: z.boolean()}),
  z.object({type: z.literal('evicted'), id: z.string(), t: z.string()}),
  z.object({type: z.literal('resolved'), id: z.string(), t: z.string(), test: z.string(), /** The failed run whose self heal repair this was. */ repair: z.string().optional()}),
  z.object({type: z.literal('reopened'), id: z.string(), t: z.string()}),
]);
export type IndexRecord = z.infer<typeof Record>;
export type IndexedRun = z.infer<typeof RunRecord> & {feedback?: string; pinned?: boolean; evicted?: boolean};
export type Fix = {t: string; test: string; repair?: string};
/** Both are keyed by failure fingerprint. `resolved` is the last proven fix and when it was recorded; `fixes` has every one, oldest first, because a failure can return after a fix. */
export type RunIndex = {runs: Map<string, IndexedRun>; pinned: Set<string>; resolved: Map<string, Fix>; fixes: Map<string, Fix[]>; bytes: number};
/** The fixes of one failure, seen from a run: the last one recorded after it started, and the last one it already had. */
export function fixesAround(fixes: Fix[] = [], time: string): {after?: Fix; before?: Fix} {
  const started = Date.parse(time); const after = fixes.filter(fix => Date.parse(fix.t) > started).at(-1); const before = fixes.filter(fix => Date.parse(fix.t) <= started).at(-1);
  return {...(after ? {after} : {}), ...(before ? {before} : {})};
}

/** One append per record, so two Machina processes can share the file. Best effort, like the run log. */
export function recordInIndex(base: string, record: IndexRecord): boolean {
  try {
    const safe = Object.fromEntries(Object.entries(record).map(([key, value]) => [key, typeof value === 'string' ? redact(value).slice(0, 400) : value]));
    mkdirSync(base, {recursive: true}); appendFileSync(join(base, RUN_INDEX), JSON.stringify(safe) + '\n', {mode: 0o600}); return true;
  } catch {return false;}
}
export async function readIndex(base: string): Promise<RunIndex> {
  const text = await readFile(join(base, RUN_INDEX), 'utf8').catch(() => '');
  const index: RunIndex = {runs: new Map(), pinned: new Set(), resolved: new Map(), fixes: new Map(), bytes: Buffer.byteLength(text)};
  const feedback = new Map<string, string>(); const evicted = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line) continue;
    let value: unknown; try {value = JSON.parse(line);} catch {continue;}
    const parsed = Record.safeParse(value); if (!parsed.success) continue;
    const record = parsed.data;
    if (record.type === 'run') index.runs.set(record.id, record);
    else if (record.type === 'feedback') feedback.set(record.id, record.text);
    else if (record.type === 'evicted') evicted.add(record.id);
    else if (record.type === 'resolved') {const fix: Fix = {t: record.t, test: record.test, ...(record.repair ? {repair: record.repair} : {})}; index.resolved.set(record.id, fix); index.fixes.set(record.id, [...(index.fixes.get(record.id) ?? []), fix]);}
    else if (record.type === 'reopened') {index.resolved.delete(record.id); index.fixes.delete(record.id);}
    else if (record.pinned) index.pinned.add(record.id); else index.pinned.delete(record.id);
  }
  for (const [id, run] of index.runs) Object.assign(run, feedback.has(id) ? {feedback: feedback.get(id)} : {}, index.pinned.has(id) ? {pinned: true} : {}, evicted.has(id) ? {evicted: true} : {});
  return index;
}
/** Rewrites a large index with one set of records per run. The caller holds the storage lock. */
export async function compactIndex(base: string, limit = 5_000_000): Promise<boolean> {
  const file = join(base, RUN_INDEX);
  if (((await stat(file).catch(() => undefined))?.size ?? 0) <= limit) return false;
  const index = await readIndex(base); const t = new Date().toISOString(); const records: IndexRecord[] = [];
  for (const {feedback, pinned: _pinned, evicted, ...run} of index.runs.values()) {
    records.push(run);
    if (feedback) records.push({type: 'feedback', id: run.id, t, text: feedback});
    if (evicted) records.push({type: 'evicted', id: run.id, t});
  }
  for (const id of index.pinned) records.push({type: 'pin', id, t, pinned: true});
  for (const [id, fixes] of index.fixes) for (const fix of fixes) records.push({type: 'resolved', id, ...fix});
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, records.map(record => JSON.stringify(record) + '\n').join(''), {mode: 0o600}); await rename(temporary, file);
  return true;
}
