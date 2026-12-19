import {parseArgs} from 'node:util';
import {replaysDirectory} from '../factory/replay.js';
import {loadSettings, runsDirectory, StorageSettings} from '../factory/settings.js';
import {cleanStorage, freeBytes, GB, groups, planStorage, type StoragePlan} from '../factory/storage.js';

const HELP = `Run storage · Machina

Usage: npm run storage [-- --clean]

Shows what saved runs use and what a cleanup would remove. Only --clean changes anything.
Limits are under storage in settings.yml. Runs saved before the Logger are never removed.
`;
export const size = (bytes: number) => bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;
export function formatPlan(plan: StoragePlan, free: number): string {
  const lines = [`Saved runs   ${size(plan.total)} of ${size(plan.limit)} in ${plan.runs.length} folders`, `Free disk    ${size(free)}`];
  for (const group of groups) {const runs = plan.runs.filter(run => run.group === group && !run.kept); if (runs.length) lines.push(`  ${group.padEnd(17)} ${String(runs.length).padStart(4)}  ${size(runs.reduce((sum, run) => sum + run.bytes, 0))}`);}
  const kept = plan.runs.filter(run => run.kept); if (kept.length) lines.push(`  ${'always kept'.padEnd(17)} ${String(kept.length).padStart(4)}  ${size(kept.reduce((sum, run) => sum + run.bytes, 0))}`);
  if (plan.older.count) lines.push(`Older runs   ${size(plan.older.bytes)} in ${plan.older.count} folders from before the Logger; not counted and never removed`);
  lines.push('', plan.remove.length ? `A cleanup would remove ${plan.remove.length} folders (${size(plan.total - plan.after)}):` : 'Nothing needs to be removed.', ...plan.remove.map(run => `  ${run.group.padEnd(17)} ${size(run.bytes).padStart(9)}  ${run.id}`));
  if (plan.after > plan.limit) lines.push('Kept runs alone are over the limit. Unpin runs or raise storage.max_total_gb.');
  return lines.join('\n');
}
async function main() {
  const {values} = parseArgs({options: {help: {type: 'boolean', short: 'h'}, clean: {type: 'boolean'}}});
  if (values.help) {console.log(HELP); return;}
  const options = {replays: replaysDirectory(), settings: (await loadSettings()).storage ?? StorageSettings.parse({})};
  if (values.clean) {
    const result = await cleanStorage(options);
    console.log(result ? `Removed ${result.removed.length} folders and compressed ${result.compressed}.\n` : 'Another Machina process is cleaning up now.\n');
  }
  console.log(formatPlan(await planStorage(options), await freeBytes(runsDirectory())));
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {await main();} catch (error) {console.error(error instanceof Error ? error.message : 'Storage check failed'); process.exitCode = 2;}
}
