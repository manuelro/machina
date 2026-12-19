// Offline check of starting-context selection: makes no model calls and writes nothing.
// For every saved external-project run that is not a resumption, the files that run
// actually needed are its planned paths and the Builder's changed files that existed
// before it (its base-app.yml lists every file then, included or omitted). The script
// rebuilds the contract's starting context from the project as it is now, with the
// previous ordering and the ranked one, and reports how many of those files each found.
import {stat} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {parse} from 'yaml';
import {sourceBundle} from '../src/factory/bundle.js';
import {readRunFile, runFileNames} from '../src/factory/run-files.js';
import {listSavedRuns, loadSavedRun} from '../src/factory/saved-run.js';

type Row = {run: string; truth: number; previous: {found: number; chars: number}; ranked: {found: number; chars: number}; missing: string[]};
const readYaml = async (path: string) => parse(await readRunFile(dirname(path), basename(path)));

async function evaluate(runDirectory: string): Promise<Row | undefined> {
  const report = await loadSavedRun(runDirectory);
  if (report.demo || report.resumedFrom || !report.externalProject) return;
  if (!(await stat(report.externalProject).catch(() => undefined))?.isDirectory()) return;
  let base; let plan; let request;
  try {
    base = await readYaml(join(runDirectory, 'base-app.yml'));
    plan = await readYaml(join(runDirectory, 'change-plan.yml'));
    request = (await readYaml(join(runDirectory, 'request.yml'))).request as string;
  } catch {return;}
  const before = new Set<string>([...(base.included ?? []), ...(base.omitted ?? [])].map((entry: {path: string}) => entry.path));
  const changed: string[] = [];
  for (const name of (await runFileNames(runDirectory)).filter(name => /^builder-self-report-\d+\.yml$/.test(name))) {
    changed.push(...((await readYaml(join(runDirectory, name))).changed_files ?? []));
  }
  const planned: string[] = plan.changes.flatMap((change: {paths: string[]}) => change.paths);
  const truth = [...new Set([...planned, ...changed])].filter(path => before.has(path));
  if (!truth.length) return;
  const measure = async (ordering: 'previous' | 'ranked') => {
    const bundle = await sourceBundle(report.externalProject!, 100_000, [], request, {ordering});
    const included = new Set(bundle.included.map(entry => entry.path));
    return {found: truth.filter(path => included.has(path)).length, chars: bundle.used, included};
  };
  const previous = await measure('previous'); const ranked = await measure('ranked');
  return {run: basename(runDirectory), truth: truth.length, previous: {found: previous.found, chars: previous.chars}, ranked: {found: ranked.found, chars: ranked.chars},
    missing: truth.filter(path => !ranked.included.has(path))};
}

const rows: Row[] = [];
for (const {file} of await listSavedRuns()) {
  const row = await evaluate(join(file, '..')).catch(error => {console.error(`${basename(join(file, '..'))}: ${error instanceof Error ? error.message : error}`); return undefined;});
  if (row) rows.push(row);
}
const pct = (found: number, total: number) => `${found}/${total}`.padStart(5);
const k = (chars: number) => `${(chars / 1000).toFixed(1)}k`.padStart(7);
console.log(`${'run'.padEnd(46)} previous          ranked`);
console.log(`${''.padEnd(46)} recall   chars    recall   chars`);
for (const row of rows) {
  console.log(`${row.run.padEnd(46)} ${pct(row.previous.found, row.truth)}  ${k(row.previous.chars)}    ${pct(row.ranked.found, row.truth)}  ${k(row.ranked.chars)}${row.missing.length ? `   missing: ${row.missing.join(', ')}` : ''}`);
}
const full = rows.filter(row => row.ranked.found === row.truth).length;
const higher = rows.filter(row => row.ranked.chars > row.previous.chars).map(row => row.run);
console.log(`\nRanked recall is complete on ${full} of ${rows.length} runs.${higher.length ? ` Ranked uses more characters on: ${higher.join(', ')}` : ' Ranked never uses more characters than the previous ordering.'}`);
console.log('Both orderings read the project as it is now, with its ignore rules applied.');
