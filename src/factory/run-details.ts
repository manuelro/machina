import {basename} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import type {RunReport} from './controller.js';
import {failedTests} from './progress.js';
import {readRunFile} from './run-files.js';
import {appName} from './saved-run.js';
import {loadUsage, type RunUsage} from './usage.js';

export type RoundCheck = {kind: 'build' | 'typecheck' | 'test'; passed: boolean; log: string | null; failures: string[]};
/** One Builder attempt as the factory saw it. `unmet` is null when no review finished. */
export type Round = {number: number; checks: RoundCheck[]; unmet: string[] | null; unproven: number};
export type RunDetails = {name: string; usage?: RunUsage; rounds: Round[]; criteria: {id: string; title?: string; description: string; method: string}[]};

const Check = z.object({kind: z.enum(['build', 'typecheck', 'test']), passed: z.boolean(), log: z.string().nullish(), output: z.string().nullish()});
// Runs saved before focused checks existed only recorded one overall result.
const CheckFile = z.object({passed: z.boolean(), checks: z.array(Check).optional()});
const ReviewFile = z.object({criteria: z.array(z.object({id: z.string(), verdict: z.string()}))});
const SpecFile = z.object({criteria: z.array(z.object({id: z.string(), title: z.string().optional(), description: z.string(), verification: z.string().optional()}))});

const roundChecks = (checks: z.infer<typeof Check>[]): RoundCheck[] => checks.map(check => ({
  kind: check.kind, passed: check.passed, log: check.log ? basename(check.log) : null,
  failures: check.kind === 'test' && !check.passed ? failedTests(check.output ?? '') : [],
}));
const unmetIds = (criteria: {id: string; verdict: string}[]) => criteria.filter(c => c.verdict === 'unmet').map(c => c.id);
const unproven = (criteria: {verdict: string}[] = []) => criteria.filter(c => c.verdict === 'uncertain').length;

/** What the report alone can say, shown until the saved files are read. */
export function detailsFromReport(report: RunReport): RunDetails {
  const checks = report.checks ?? (report.buildPassed === null ? [] : [{kind: 'build' as const, passed: report.buildPassed, log: null}]);
  return {name: '', usage: report.usage, criteria: (report.criteria ?? []).map(c => ({id: c.id, title: c.title, description: c.description, method: c.verification})),
    rounds: checks.length || (report.externalProject && report.cycles_used > 0) ? [{number: Math.max(1, report.cycles_used), checks: roundChecks(checks), unmet: report.review && unmetIds(report.review.criteria), unproven: unproven(report.review?.criteria)}] : []};
}

/** Read the saved evidence for every round. Missing or unreadable files never hide the report itself. */
export async function loadRunDetails(report: RunReport): Promise<RunDetails> {
  const details = detailsFromReport(report);
  const read = async <T>(name: string, schema: z.ZodType<T>): Promise<T | undefined> => {
    try {return schema.parse(parse(await readRunFile(report.runDirectory, name)));} catch {return undefined;}
  };
  const rounds: Round[] = [];
  for (let number = 1; number <= report.cycles_limit; number++) {
    const saved = await read(`check-${number}.yml`, CheckFile);
    if (!saved) break;
    const review = await read(`review-${number}.yml`, ReviewFile);
    rounds.push({number, checks: roundChecks(saved.checks ?? [{kind: 'build', passed: saved.passed}]), unmet: review ? unmetIds(review.criteria) : null, unproven: unproven(review?.criteria)});
  }
  if (rounds.length) details.rounds = rounds;
  const spec = await read('spec.yml', SpecFile);
  if (spec) details.criteria = spec.criteria.map(c => ({id: c.id, title: c.title, description: c.description, method: c.verification ?? ''}));
  details.usage ??= await loadUsage(report.runDirectory);
  details.name = await appName(report).catch(() => '');
  return details;
}
