import {constants} from 'node:fs';
import {chmod, lstat, mkdir, open, rename, unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname, join, parse, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod/v4';
import {processStart, redact} from './run-log.js';
import {readBoundedRunFile} from './run-files.js';
import {SELF_DAY, recentSelfSummaries, SelfReference, SelfRule, SelfRunSummary, selfSignals, type SelfSignal} from './self-signals.js';

const MAX_BYTES = 256 * 1024;
const word = z.string().min(1).max(160);
const Suggestion = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/), rule: SelfRule, issue: word, code: word,
  count: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), runs: z.array(word).max(100),
  references: z.array(SelfReference).max(8), referencesOmitted: z.boolean(), sharedRecovery: z.boolean(),
  disposition: z.enum(['pending', 'deferred', 'dismissed', 'assessed']),
  coveredRuns: z.array(word).max(100), lastHint: z.number().finite(), policyAt: z.number().finite(), quietUntil: z.number().finite(),
  evidenceChanged: z.boolean(),
  coveredCount: z.number().int().nonnegative(),
  assessedRuns: z.array(word).max(24).default([]),
}).strict();
export type SelfSuggestion = z.infer<typeof Suggestion>;
const Recent = z.object({version: z.literal(1), summaries: z.array(SelfRunSummary).max(100)}).strict();
const Suggestions = z.object({version: z.literal(1), suggestions: z.array(Suggestion).max(100), coverageComplete: z.boolean()}).strict();
export type SelfState = z.infer<typeof Recent> & z.infer<typeof Suggestions>;
const Lock = z.object({pid: z.number().int().positive(), started: z.string().min(1), token: z.string().uuid()}).strict();
export type SelfUpdate = {status: 'saved' | 'busy'; coverageComplete: boolean; suggestion?: {key: string; rule: z.infer<typeof SelfRule>; count: number; references: z.infer<typeof SelfReference>[]}};
export type SelfStateReadLimits = {
  signal: AbortSignal;
  before: () => Promise<{maxBytes: number; deadline: number}>;
  after: (bytes: number, milliseconds: number) => Promise<void>;
};

export function selfDirectory(): string {
  return resolve(process.env.MACHINA_SELF_DIR ?? fileURLToPath(new URL('../../.machina/self/', import.meta.url)));
}
/** Reject links in managed paths, including ancestor directories. */
async function privateDirectory(directory: string): Promise<void> {
  const parent = dirname(directory);
  if (parent !== directory) await privateDirectory(parent);
  try {await mkdir(directory, {mode: 0o700});} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;}
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Machina observation store must use real directories');
}
async function atomicJson(directory: string, name: string, value: unknown): Promise<void> {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('Machina observation state exceeds 256 KiB');
  const target = join(directory, name);
  const info = await lstat(target).catch(error => {if (error.code !== 'ENOENT') throw error; return undefined;});
  if (info && !info.isFile()) throw new Error('Machina observation state must be a regular file');
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {await handle.writeFile(data); await handle.sync();} finally {await handle.close();}
    await rename(temporary, target);
  } finally {await unlink(temporary).catch(() => {});}
}
async function readJson<T>(directory: string, name: string, schema: z.ZodType<T>, empty: T, limits?: SelfStateReadLimits): Promise<T> {
  const started = Date.now(); const allowance = limits ? await limits.before() : {maxBytes: MAX_BYTES, deadline: Date.now() + 2000};
  let bytes = allowance.maxBytes;
  try {
    const result = await readBoundedRunFile(directory, name, {...allowance, signal: limits?.signal, compressed: false});
    bytes = result.bytes;
    if (result.truncated) throw new Error(limits ? 'Historical content limit reached while loading bounded state' : 'State exceeds 256 KiB');
    return schema.parse(JSON.parse(result.text));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {bytes = 0; return empty;}
    if (limits && error instanceof Error && error.message.startsWith('Historical')) throw error;
    throw new Error(`Machina observations unavailable: invalid ${name}`, {cause: error});
  } finally {await limits?.after(bytes, Date.now() - started);}
}
/** Nonblocking, process-owned lock. A recovery guard serializes stale-lock reclamation. */
async function lockStore(directory: string): Promise<(() => Promise<void>) | undefined> {
  const file = join(directory, '.lock');
  const started = processStart(process.pid);
  if (!started) throw new Error('Machina observations unavailable: cannot identify store owner');
  const owner = {pid: process.pid, started, token: randomUUID()};
  const acquire = async () => {
    try {
      const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {await handle.writeFile(JSON.stringify(owner));} finally {await handle.close();}
      return true;
    } catch (error) {if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error;}
  };
  if (!await acquire()) {
    // Contention never waits for another writer. An incomplete/corrupt lock is not reclaimed.
    const guardPath = join(directory, '.reclaim');
    const guard = await open(guardPath, 'wx', 0o600).catch(error => {if (error.code === 'EEXIST') return undefined; throw error;});
    if (!guard) return undefined;
    try {
      let holder: z.infer<typeof Lock> | null;
      try {holder = await readJson(directory, '.lock', Lock.nullable(), null);}
      catch {return undefined;} // A writer may still be filling its exclusively created lock.
      if (holder) {
        let alive = true;
        try {process.kill(holder.pid, 0);}
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return undefined;
          alive = false;
        }
        // A live PID whose start identity cannot be read must be treated as busy.
        const actualStart = alive ? processStart(holder.pid) : undefined;
        if (!alive || (actualStart && actualStart !== holder.started)) await unlink(file);
      }
      if (!await acquire()) return undefined;
    } finally {await guard.close(); await unlink(guardPath);}
  }
  return async () => {
    const holder = await readJson(directory, '.lock', Lock.nullable(), null);
    if (holder?.token === owner.token) await unlink(file);
  };
}
function fits(value: unknown): boolean {return Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES;}
function updateSuggestions(state: SelfState, signals: SelfSignal[], now: number): void {
  const eligible = new Set(state.summaries.map(run => run.id));
  state.suggestions = state.suggestions.filter(item => item.runs.some(id => eligible.has(id)));
  for (const signal of signals) {
    const previous = state.suggestions.find(item => item.key === signal.key);
    const related = state.suggestions.filter(item => item.rule === signal.rule && item.issue === signal.issue);
    const latestHint = related.length ? Math.max(...related.map(item => item.lastHint)) : -Infinity;
    const covered = new Set(related.flatMap(item => item.coveredRuns));
    const newRun = signal.runs.some(id => !covered.has(id));
    const quietUntil = Math.max(0, ...related.map(item => item.quietUntil));
    const controlling = [...related].sort((a, b) => b.policyAt - a.policyAt)[0];
    const suppressed = controlling !== undefined && controlling.disposition !== 'pending';
    const newEvidence = controlling?.disposition === 'assessed'
      ? newRun || signal.count > controlling.coveredCount : newRun;
    const renew = newEvidence && now >= quietUntil && now - latestHint >= 7 * SELF_DAY;
    const disposition = suppressed && !renew ? controlling!.disposition : 'pending';
    const next: SelfSuggestion = {...signal, disposition,
      coveredRuns: [...covered].filter(id => eligible.has(id)),
      lastHint: ((!previous && !suppressed) || (suppressed && renew)) ? now : previous?.lastHint ?? latestHint,
      policyAt: (!controlling || (suppressed && renew)) ? now : controlling.policyAt,
      quietUntil, evidenceChanged: suppressed && renew,
      coveredCount: previous?.coveredCount ?? controlling?.coveredCount ?? 0,
      assessedRuns: previous?.assessedRuns ?? []};
    // Keep suppression records at capacity; do not turn eviction into another notification.
    if (!previous && state.suggestions.length >= 100) {state.coverageComplete = false; continue;}
    const candidates = state.suggestions.filter(item => item.key !== signal.key).concat(next);
    if (!fits({version: 1, suggestions: candidates, coverageComplete: state.coverageComplete})) {state.coverageComplete = false; continue;}
    state.suggestions = candidates;
  }
}

/** Stage-one persistence only. Application observation and paid sessions are wired separately. */
export class SelfStore {
  readonly directory: string;
  constructor(directory = selfDirectory()) {this.directory = resolve(directory);}
  /** Paid sessions hold the same lock; collection skips rather than waiting. */
  async session<T>(work: () => Promise<T>): Promise<T> {
    await privateDirectory(this.directory); await chmod(this.directory, 0o700);
    const release = await lockStore(this.directory);
    if (!release) throw new Error('Machina introspection is already active or its store is busy');
    try {return await work();} finally {await release();}
  }
  async read(cutoff = Date.now(), limits?: SelfStateReadLimits): Promise<SelfState> {
    // Check the path without creating a store on read/cold start.
    let path = this.directory;
    while (true) {
      const info = await lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error; return undefined;});
      if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new Error('Machina observation store must use real directories');
      if (path === parse(path).root) break;
      path = dirname(path);
    }
    const savedRecent = await readJson(this.directory, 'recent.json', Recent.nullable(), null, limits);
    const savedSuggestions = await readJson(this.directory, 'suggestions.json', Suggestions.nullable(), null, limits);
    if (Boolean(savedRecent) !== Boolean(savedSuggestions)) throw new Error('Machina observations unavailable: incomplete store state');
    const recent = savedRecent ?? {version: 1 as const, summaries: []};
    const suggestions = savedSuggestions ?? {version: 1 as const, suggestions: [], coverageComplete: true};
    const summaries = recentSelfSummaries(recent.summaries, cutoff);
    const eligible = new Set(summaries.map(run => run.id));
    return {...recent, ...suggestions, summaries, suggestions: suggestions.suggestions.filter(item => item.runs.some(id => eligible.has(id)))};
  }
  private async change(work: (state: SelfState) => void, now: number): Promise<SelfUpdate> {
    await privateDirectory(this.directory);
    await chmod(this.directory, 0o700);
    const release = await lockStore(this.directory);
    if (!release) return {status: 'busy', coverageComplete: false};
    try {
      const state = await this.read(now); work(state);
      // Save suppression first: interruption may lose observations but must not revive a hint.
      await atomicJson(this.directory, 'suggestions.json', {version: 1, suggestions: state.suggestions, coverageComplete: state.coverageComplete});
      await atomicJson(this.directory, 'recent.json', {version: 1, summaries: state.summaries});
      return {status: 'saved', coverageComplete: state.coverageComplete};
    } finally {await release();}
  }
  async observe(input: SelfRunSummary, now = Date.now()): Promise<SelfUpdate> {
    const summary = SelfRunSummary.parse(JSON.parse(redact(JSON.stringify(input))));
    let suggestion: SelfUpdate['suggestion'];
    const update = await this.change(state => {
      const previous = state.summaries.find(item => item.id === summary.id);
      if (previous && previous.feedback !== 'none' && summary.feedback === 'none') {
        summary.feedback = previous.feedback;
        const retained = previous.references.filter(item => item.observation === 'rejection');
        const combined = [...retained, ...summary.references]; summary.references = combined.slice(0, 8);
        if (retained.length) summary.referencesOmitted ||= previous.referencesOmitted || combined.length > 8;
      }
      SelfRunSummary.parse(summary);
      state.summaries = recentSelfSummaries([...state.summaries, summary], now);
      updateSuggestions(state, selfSignals(state.summaries, now), now);
      const found = state.suggestions.find(item => item.disposition === 'pending' && item.runs.includes(summary.id));
      if (found) suggestion = {key: found.key, rule: found.rule, count: found.count, references: found.references};
    }, now);
    return {...update, ...(suggestion ? {suggestion} : {})};
  }
  async feedback(id: string, rejected: boolean, now = Date.now()): Promise<SelfUpdate> {
    const existing = await this.read(now);
    if (!existing.summaries.some(item => item.id === id)) return {status: 'saved', coverageComplete: existing.coverageComplete};
    return this.change(state => {
      const summary = state.summaries.find(item => item.id === id);
      if (!summary) return; // Cold start never imports an old run just because feedback was saved.
      summary.feedback = rejected ? 'rejected' : 'other';
      if (rejected) summary.outcome = 'agent_reviewed'; // The caller observed the saved accepted report.
      const reference = {run: id, artifact: 'failure.yml', observation: 'rejection' as const};
      if (rejected && !summary.references.some(item => item.observation === 'rejection')) {
        if (summary.references.length === 8) {summary.references.pop(); summary.referencesOmitted = true;}
        summary.references.unshift(reference);
      }
      while (Buffer.byteLength(JSON.stringify(summary)) > 2048 && summary.references.length > 1) {summary.references.pop(); summary.referencesOmitted = true;}
      SelfRunSummary.parse(summary);
      updateSuggestions(state, selfSignals(state.summaries, now), now);
    }, now);
  }
  async disposition(key: string, action: 'deferred' | 'dismissed' | 'assessed', now = Date.now(), examinedRuns?: string[]): Promise<SelfUpdate> {
    return this.change(state => {
      const suggestion = state.suggestions.find(item => item.key === key);
      if (!suggestion) throw new Error('Machina suggestion is unavailable');
      suggestion.disposition = action; suggestion.coveredRuns = [...suggestion.runs]; suggestion.evidenceChanged = false;
      suggestion.policyAt = now;
      suggestion.coveredCount = suggestion.count;
      if (action === 'assessed') suggestion.assessedRuns = suggestion.runs.filter(id => !examinedRuns || examinedRuns.includes(id)).slice(0, 24);
      suggestion.quietUntil = action === 'deferred' ? now + 7 * SELF_DAY : suggestion.quietUntil;
    }, now);
  }
}
