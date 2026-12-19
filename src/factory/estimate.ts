import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {callSeconds, loadUsage, RunUsage, totals, type CallUsage} from './usage.js';
import {readIndex} from './run-index.js';
import {runsDirectory, type Settings} from './settings.js';

// A local, no-model-call estimate of how long a run may take, shown before the
// operator proceeds. It is an approximation, not a guarantee: agent latency and
// the number of clarifications/revisions are not known in advance, so the result
// is a range bounded by the slice limits and refined by prior-run durations.
export type RunEstimate = {low: number; typical: number; high: number; samples: number; basis: string; cost_usd?: number};
/** A past run after its contract was approved: the part an estimate at the approval screen is about. */
export type HistorySample = {elapsed_seconds: number; cycles_used: number; cost_usd?: number | null; runtime?: string};
// Scope derived from the Specifier's contract (the model's analysis of the request).
export type Scope = {criteria: number; assumptions: number};

// Seconds. Seeded from the plan's first real runs; blended toward observed data.
const PRIOR = {perCycle: 120, perClarification: 45};

/** Cheap text heuristic (never a model call): longer, multi-feature requests scale up. */
export function requestComplexity(request: string): number {
  const words = request.trim().split(/\s+/).filter(Boolean).length;
  const features = (request.match(/,|;|\band\b|\bthen\b|\balso\b|\bwith\b/gi) ?? []).length + 1;
  return Math.min(1.6, Math.max(0.75, 0.7 + words / 40 + features * 0.08));
}

/** Complexity from the model-produced contract: more criteria/assumptions → more effort. */
export function scopeComplexity(scope: Scope): number {
  return Math.min(1.8, Math.max(0.75, 0.6 + scope.criteria * 0.12 + scope.assumptions * 0.03));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function estimateRun(request: string, settings: Settings, history: HistorySample[], scope?: Scope): RunEstimate {
  const complexity = scope ? scopeComplexity(scope) : requestComplexity(request);
  const usable = history.filter(h => h.elapsed_seconds > 0 && h.cycles_used >= 1);
  let perCycle = PRIOR.perCycle;
  let basis: string;
  if (usable.length) {
    const observed = median(usable.map(h => h.elapsed_seconds / h.cycles_used));
    // Weight observed data by sample count (capped), blended with the seeded prior.
    const weight = Math.min(usable.length, 5);
    perCycle = (PRIOR.perCycle + observed * weight) / (1 + weight);
    basis = `based on ${usable.length} prior run${usable.length > 1 ? 's' : ''}`;
  } else {
    basis = 'seeded defaults (no comparable prior runs yet)';
  }
  // Prices differ between runtimes, so only runs on the same one say anything about cost.
  const costs = usable.filter(h => h.runtime === settings.runtime).flatMap(h => h.cost_usd ?? []);
  const {cycles, questions, run_seconds} = settings.limits;
  const typical = Math.round(perCycle * complexity);
  const low = Math.round(perCycle * complexity * 0.6);
  // Worst case: every cycle and clarification used, never exceeding the run budget.
  const high = Math.min(run_seconds, Math.round(PRIOR.perClarification * questions + perCycle * cycles * complexity));
  return {low, typical, high: Math.max(high, typical), samples: usable.length, basis, ...(costs.length ? {cost_usd: median(costs)} : {})};
}

async function collect(dir: string, depth: number, out: HistorySample[]): Promise<void> {
  let entries: {name: string; isDirectory: () => boolean}[];
  try {entries = await readdir(dir, {withFileTypes: true});} catch {return;}
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const child = join(dir, entry.name);
    try {
      const report = parse(await readFile(join(child, 'report.yml'), 'utf8'));
      if (report && !report.demo && typeof report.elapsed_seconds === 'number' && typeof report.cycles_used === 'number') {
        const saved = await loadUsage(child); const recorded = RunUsage.safeParse(report.usage);
        const calls = recorded.success ? recorded.data.calls : saved?.calls ?? [];
        const before = (call: CallUsage) => call.stage === 'chat' || call.stage === 'contract';
        const contract = callSeconds(calls.filter(before)); const built = calls.filter(call => !before(call));
        const spent = totals(built).spent;
        out.push({cycles_used: report.cycles_used, runtime: saved?.runtime, cost_usd: built.length && !spent.unknown_calls ? spent.known_usd : null,
          // Older totals include time spent reading the contract, so use the agents' own time for those.
          elapsed_seconds: typeof report.waiting_seconds === 'number' ? report.elapsed_seconds - report.waiting_seconds - contract : built.length ? callSeconds(built) : report.elapsed_seconds});
      }
    } catch { /* not a run directory with a readable report */ }
    if (depth > 0) await collect(child, depth - 1, out);
  }
}

/** Read prior-run durations from the runs directory (shallow, best-effort). */
export async function loadHistory(): Promise<HistorySample[]> {
  const samples: HistorySample[] = [];
  await collect(runsDirectory(), 1, samples);
  // Runs that storage has removed still count, through their index line.
  for (const run of (await readIndex(runsDirectory())).runs.values()) {
    if (run.evicted && !run.demo && !run.replay) samples.push({cycles_used: run.cycles_used, runtime: run.runtime, cost_usd: run.built_usd ?? null, elapsed_seconds: run.elapsed_seconds - run.waiting_seconds - run.contract_seconds});
  }
  return samples;
}

export async function estimate(request: string, settings: Settings, scope?: Scope): Promise<RunEstimate> {
  return estimateRun(request, settings, await loadHistory(), scope);
}
