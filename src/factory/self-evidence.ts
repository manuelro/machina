import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readBoundedRunFile} from './run-files.js';
import {redact} from './run-log.js';
import {SELF_DAY, recentSelfSummaries, type SelfRunSummary} from './self-signals.js';
import type {SelfLimits} from './settings.js';
import {fixesAround, type Fix} from './run-index.js';

export const selfSourceRoot = fileURLToPath(new URL('../../', import.meta.url));
export type SelfEvidence = {id: string; kind: 'summary' | 'artifact' | 'source'; run: string | null; path: string;
  hash: string; text: string; start: number | null; end: number | null; truncated: boolean; readBytes: number; identity?: string};
export type SelfBudgets = {reads: number; historyBytes: number; retrievalMs: number; sourceReads: number; sourceBytes: number;
  sourceMs: number; promptCharacters: number; historyCharacters: number; calls: number};
export const emptySelfBudgets = (): SelfBudgets => ({reads: 0, historyBytes: 0, retrievalMs: 0, sourceReads: 0, sourceBytes: 0,
  sourceMs: 0, promptCharacters: 0, historyCharacters: 0, calls: 0});
export const selfHash = (text: string) => createHash('sha256').update(text).digest('hex');
const sourceMap: Record<string, string[]> = {
  review_retrieval: ['src/factory/controller.ts', 'src/factory/review-source.ts', 'src/factory/bundle.ts', 'prompts/external-specifier-review.md'],
  readiness_diagnosis: ['src/factory/browser-readiness.ts', 'src/factory/controller.ts', 'prompts/browser-readiness.md'],
  recurring_failure: ['src/factory/diagnosis.ts', 'src/factory/controller.ts', 'python/machina_runtime/runtime.py'],
  operator_rejection: ['src/factory/review-outcome.ts', 'prompts/specifier-review.md', 'src/factory/run-records.ts'],
  manual: ['src/factory/controller.ts', 'src/factory/self-signals.ts', 'src/factory/self-observer.ts', 'src/factory/self.ts'],
};
export type Fixes = Map<string, Fix[]>;
/** What Machina recorded about repairs of a run's failure. It is written by code, so it is observed, unlike what an agent says. */
function repairRecord(run: SelfRunSummary, fixes: Fixes, all: SelfRunSummary[]): string | undefined {
  if (!run.failure) return undefined;
  const {after, before} = fixesAround(fixes.get(run.failure), run.time); if (!after && !before) return undefined;
  const same = (other: SelfRunSummary) => other.failure === run.failure; const later = after ? all.filter(other => Date.parse(other.time) >= Date.parse(after.t)) : [];
  return JSON.stringify({failure: run.failure, run_started: run.time,
    ...(after ? {status: 'repaired after this run', repaired_at: after.t, proven_by_test: after.test, runs_supplied_since_repair: later.length, same_failure_since_repair: later.filter(same).length} : {status: 'open: it came back after a repair'}),
    ...(before ? {earlier_repair_that_did_not_prevent_this_run: before.t, earlier_test: before.test} : {})});
}
/** The failed run a finding is about, from what it cites. A run whose failure is still open comes before a repaired one. */
export function citedFailure(citations: {id: string}[], evidence: SelfEvidence[], summaries: SelfRunSummary[], fixes: Fixes): {run: string; repaired?: Fix} | undefined {
  const found = citations.flatMap(({id}) => {
    const run = summaries.find(item => item.id === evidence.find(entry => entry.id === id)?.run); if (!run?.failure) return [];
    const {after} = fixesAround(fixes.get(run.failure), run.time); return [{run: run.id, ...(after ? {repaired: after} : {})}];
  });
  return found.find(item => !item.repaired) ?? found[0];
}
/** Every attempted read consumes its counter before I/O; all failures consume elapsed time. */
export class SelfEvidenceReader {
  readonly entries: SelfEvidence[] = []; readonly gaps: string[] = []; readonly selected: {id: string; reason: string}[] = [];
  constructor(readonly limits: SelfLimits, readonly budgets: SelfBudgets, readonly signal: AbortSignal,
    readonly checkpoint: () => Promise<void>, readonly sourceRoot = selfSourceRoot) {}
  private add(entry: Omit<SelfEvidence, 'id'>) {
    this.entries.push({id: `E${this.entries.length + 1}`, ...entry});
  }
  async history(summaries: SelfRunSummary[], cutoff: number, runsRoot: string, trigger?: string, detailSlots = this.limits.detailed_runs, fixes: Fixes = new Map()): Promise<void> {
    const inWindow = summaries.filter(run => Date.parse(run.time) >= cutoff - this.limits.window_days * SELF_DAY);
    const recent = recentSelfSummaries(inWindow, cutoff, this.limits.runs);
    const triggering = trigger && summaries.find(run => run.id === trigger);
    const all = triggering && !recent.some(run => run.id === trigger) ? [triggering, ...recent] : recent;
    for (const summary of all) {
      const text = JSON.stringify(summary); const size = Buffer.byteLength(text);
      if (this.budgets.historyBytes + size > this.limits.history_bytes) {this.gaps.push('Historical decoded-content limit reached while selecting summaries'); break;}
      this.budgets.historyBytes += size;
      this.add({kind: 'summary', run: summary.id, path: 'recent.json', hash: selfHash(text), text, start: null, end: null, truncated: false, readBytes: size});
      const record = repairRecord(summary, fixes, all); const bytes = record ? Buffer.byteLength(record) : 0;
      if (record && this.budgets.historyBytes + bytes <= this.limits.history_bytes) {
        this.budgets.historyBytes += bytes;
        this.add({kind: 'artifact', run: summary.id, path: 'repair-record', hash: selfHash(record), text: record, start: null, end: null, truncated: false, readBytes: bytes});
      } else if (record) this.gaps.push(`Historical decoded-content limit omitted the repair record of ${summary.id}`);
    }
    await this.checkpoint();
    if (trigger && !triggering) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(trigger)) throw new Error('Invalid selected run identifier');
      this.selected.push({id: trigger, reason: 'Explicit current trigger outside the collected comparison cache'});
      this.gaps.push('The explicitly selected trigger is outside collected history; its original date is in the supplied run log. It is not an eligible comparison or an imported summary.');
      for (const path of ['events.jsonl', 'report.yml', 'failure.yml']) {
        const result = await this.read(join(resolve(runsRoot), trigger), path, 'history', 12000);
        if (result) this.add({kind: 'artifact', run: trigger, path, ...result, start: null, end: null});
      }
    }
    // A failure that is already repaired says little about today, so it takes no detailed place from one that is open.
    const repaired = (run: SelfRunSummary) => Boolean(run.failure && fixesAround(fixes.get(run.failure), run.time).after); const open = (run: SelfRunSummary) => Boolean(run.failure) && !repaired(run);
    const detailed = [...all].sort((a, b) => Number(b.id === trigger) - Number(a.id === trigger) ||
      Number(open(b)) - Number(open(a)) || Date.parse(b.time) - Date.parse(a.time) || a.id.localeCompare(b.id))
      .slice(0, detailSlots + (triggering ? 1 : 0));
    for (const summary of detailed) {
      // IDs come from code-owned summaries, never from an agent-supplied filesystem path.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(summary.id)) {this.gaps.push(`Run ${summary.id} has an unsupported saved identifier`); continue;}
      this.selected.push({id: summary.id, reason: summary.id === trigger ? 'Current trigger' : repaired(summary) ? 'Saved failure, repaired since' : summary.failure ? 'Recent saved failure' : 'Recent completed attempt'});
      const paths = [...new Set([...(summary.failure ? ['failure.yml'] : []), ...summary.references.map(ref => ref.artifact)])].slice(0, 8);
      for (const path of paths) {
        const result = await this.read(join(resolve(runsRoot), summary.id), path, 'history', 12000);
        if (result) this.add({kind: 'artifact', run: summary.id, path, ...result, start: null, end: null});
      }
    }
    this.gaps.push('Recent window only; no backfill, recursive history expansion or complete recovery-chain accounting. Agent and operator statements are claims, not independent proof.');
    if (!all.length) this.gaps.push('No eligible history has been collected yet.');
    if (all.some(run => !run.coverageComplete || run.referencesOmitted)) this.gaps.push('Some summaries have incomplete collection or omitted references.');
  }
  async source(rule = 'manual'): Promise<void> {
    const paths = sourceMap[rule] ?? sourceMap.manual;
    const maxFiles = Math.min(this.limits.source_files, Math.floor(this.limits.source_reads / 2), 8);
    if (!maxFiles) this.gaps.push('Source read limit cannot reserve a freshness check');
    for (const path of paths.slice(0, maxFiles)) {
      if (this.budgets.sourceBytes >= Math.floor(this.limits.source_bytes / 2)) {this.gaps.push('Source byte allowance reserved for stale-source rechecks'); break;}
      const cap = Math.min(65536, Math.floor(this.limits.source_bytes / 2) - this.budgets.sourceBytes);
      const result = await this.read(this.sourceRoot, path, 'source', cap);
      if (!result) continue;
      const lines = result.text.split('\n');
      // Exact relevant numbered excerpts; the read prefix hash is retained for freshness checks.
      const anchor = path.endsWith('controller.ts') ? Math.max(0, lines.findIndex(line => line.includes('async function call(')) - 5) : 0;
      let end = anchor; let excerpt = '';
      while (end < lines.length && end - anchor < 90) {
        const next = `${end + 1}: ${lines[end]}\n`; if (excerpt.length + next.length > 6000) break;
        excerpt += next; end++;
      }
      this.add({kind: 'source', run: null, path, hash: result.hash, text: redact(excerpt),
        start: anchor + 1, end, truncated: result.truncated || end < lines.length, readBytes: result.readBytes, identity: result.identity});
    }
  }
  async previousAssessment(root: string, id: string): Promise<void> {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid previous introspection identifier');
    const result = await this.read(join(root, 'sessions', id), 'manifest.json', 'history', 12000);
    if (result) this.add({kind: 'artifact', run: null, path: `previous-introspection/${id}/manifest.json`, ...result, start: null, end: null});
    this.gaps.push('Previous introspection is a dated agent assessment, analyzed separately from production runs. Its references were not recursively expanded and are not current observed evidence.');
  }
  async fresh(): Promise<boolean> {
    let fresh = true;
    for (const entry of this.entries.filter(item => item.kind === 'source')) {
      const result = await this.read(this.sourceRoot, entry.path, 'source', entry.readBytes);
      if (!result || result.hash !== entry.hash || result.identity !== entry.identity) {fresh = false; this.gaps.push(`Current source changed or could not be rechecked: ${entry.path}`);}
    }
    return fresh;
  }
  private async read(root: string, path: string, kind: 'history' | 'source', maximum: number) {
    const source = kind === 'source'; const started = Date.now();
    const readKey = source ? 'sourceReads' : 'reads'; const byteKey = source ? 'sourceBytes' : 'historyBytes'; const timeKey = source ? 'sourceMs' : 'retrievalMs';
    const countLimit = source ? this.limits.source_reads : this.limits.reads;
    const byteLimit = source ? this.limits.source_bytes : this.limits.history_bytes;
    const timeLimit = 1000 * (source ? this.limits.source_seconds : this.limits.retrieval_seconds);
    if (this.budgets[readKey] >= countLimit || this.budgets[byteKey] >= byteLimit || this.budgets[timeKey] >= timeLimit) {
      this.gaps.push(`${kind} evidence read/content/time limit reached: ${path}`); return undefined;
    }
    this.budgets[readKey]++; await this.checkpoint();
    // Failed reads conservatively consume their entire reserved byte allowance.
    const cap = Math.min(maximum, byteLimit - this.budgets[byteKey]); this.budgets[byteKey] += cap;
    try {
      const info = source ? await lstat(join(root, path), {bigint: true}) : undefined;
      const identity = info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : undefined;
      const result = await readBoundedRunFile(root, path, {maxBytes: cap, deadline: started + timeLimit - this.budgets[timeKey], signal: this.signal});
      this.budgets[byteKey] -= cap - result.bytes;
      return {text: source ? result.text : redact(result.text), hash: selfHash(result.text), truncated: result.truncated, readBytes: result.bytes, identity};
    } catch (error) {this.signal.throwIfAborted(); this.gaps.push(`Unavailable ${kind} evidence: ${path} (${error instanceof Error ? error.message.slice(0, 160) : 'read failed'})`); return undefined;}
    finally {this.budgets[timeKey] += Date.now() - started; await this.checkpoint();}
  }
}
