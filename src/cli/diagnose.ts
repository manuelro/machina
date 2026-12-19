import {readdir, stat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {cameBack, diagnose, errorLine, loadEvidence, loadFailure, MIXED_SOURCE_FAILURE, recheckCalls, withHistory, type Failure} from '../factory/diagnosis.js';
import {listSavedRuns} from '../factory/saved-run.js';
import {loadSettings, runsDirectory} from '../factory/settings.js';
import {createPostmortem, POSTMORTEM_USD, postmortemLines} from '../factory/postmortem.js';
import {readIndex, recordInIndex} from '../factory/run-index.js';
import {repeatFailure} from '../factory/original-failure.js';
import {loadRunRecords} from '../factory/run-records.js';

const HELP = `Diagnose failed runs · Machina

Usage: npm run diagnose -- <run directory | latest | all>
       npm run diagnose -- <run directory> --postmortem      one paid call, after asking
       npm run diagnose -- --resolve <fingerprint> --test <test file>

Shows why a run did not deliver, from its saved evidence. Rejected agent replies are
checked again with the current code. Without options it calls no model and changes
no files. --resolve runs the test and records the fix only if it passes and no saved
run still repeats the failure with the current code; the failure is then reported as returned if it ever happens again.
`;
export type Diagnosed = {run: string; directory: string; failure: Failure};

/** Folders that hold a run, including those that stopped before writing a report. */
async function runFolders(base: string): Promise<string[]> {
  const folders = new Set((await listSavedRuns()).map(run => dirname(run.file)));
  for (const entry of await readdir(base, {withFileTypes: true}).catch(() => [])) {
    const directory = join(base, entry.name);
    if (entry.isDirectory() && !entry.name.startsWith('.') && await stat(join(directory, 'request.yml')).catch(() => undefined)) folders.add(directory);
  }
  return [...folders];
}
export async function diagnoseRuns(target: string): Promise<Diagnosed[]> {
  const base = runsDirectory();
  const folders = target === 'all' ? await runFolders(base) : target === 'latest' ? (await listSavedRuns()).slice(0, 1).map(run => dirname(run.file))
    : [await stat(resolve(target)).then(info => info.isDirectory() ? resolve(target) : dirname(resolve(target)), () => {throw new Error(`No run found at ${target}`);})];
  const loaded = await Promise.all(folders.map(loadEvidence));
  const calls = loaded.flatMap(evidence => evidence.failedCall ? [join(evidence.directory, evidence.failedCall.name)] : []);
  const rechecked = await recheckCalls(calls); const results: Diagnosed[] = [];
  for (const evidence of loaded) {
    if (evidence.report?.demo || evidence.report?.replay) continue;
    const recheck = evidence.failedCall && rechecked.get(join(evidence.directory, evidence.failedCall.name));
    const found = diagnose({...evidence, ...(recheck ? {recheck} : {})});
    if (found) results.push({run: basename(evidence.directory), directory: evidence.directory, failure: await withHistory(found, base, basename(evidence.directory))});
  }
  return results;
}
const firstLine = (text: string) => errorLine(text).slice(0, 160);
export function formatDiagnosis({run, failure}: Diagnosed): string {
  const lines = [run, `  Outcome     ${failure.outcome} during ${failure.stage}`, `  Cause       ${failure.cause} (${failure.kind})${failure.contributing.length ? ` · also ${failure.contributing.join(', ')}` : ''}`, `  Error       ${firstLine(failure.error)}`];
  if (failure.detail) lines.push(...failure.detail.split('\n').slice(0, 12).map((line, index) => `  ${index ? '           ' : 'Detail     '} ${line}`));
  if (failure.undelivered.length) lines.push(`  Undelivered ${failure.undelivered.map(item => `${item.id} ${item.state}`).join(', ')}`);
  lines.push(`  Evidence    ${failure.evidence.join(', ') || 'none saved'}`, `  Next        ${failure.next_action}`, `  Fingerprint ${failure.fingerprint}${failure.seen_before ? ` · seen ${failure.seen_before} times before` : ''}${cameBack(failure) ? ' · returned after a fix' : ''}`);
  return lines.join('\n');
}
export function formatSummary(results: Diagnosed[]): string {
  const groups = new Map<string, Diagnosed[]>();
  for (const result of results) groups.set(result.failure.fingerprint, [...groups.get(result.failure.fingerprint) ?? [], result]);
  const lines = [`${results.length} undelivered runs, ${groups.size} different failures`, ''];
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length)) {
    const {failure} = group[0];
    lines.push(`${String(group.length).padStart(3)}× ${failure.cause.padEnd(16)} ${failure.stage.padEnd(15)} ${firstLine(failure.error)}`, ...group.map(item => `       ${item.run}`));
  }
  return lines.join('\n');
}

const machina = fileURLToPath(new URL('../../', import.meta.url));
/** Links a failure to the test that proves its fix. A test that fails, or that ran nothing, proves nothing. */
export async function resolveFailure(id: string, test: string, base = runsDirectory()): Promise<string> {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error('A fingerprint has 12 characters, as shown by npm run diagnose.');
  const file = resolve(test); const name = relative(machina, file);
  if (name.startsWith('..') || !/\.test\.tsx?$/.test(name) || !(await stat(file).catch(() => undefined))?.isFile()) throw new Error(`Not a test file in this repository: ${test}`);
  // Node marks its test processes; inherited, the mark would turn this into a nested test that reports elsewhere.
  const {NODE_TEST_CONTEXT: _context, ...env} = process.env;
  const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', file], {cwd: machina, env, timeout: 600_000, maxBuffer: 50_000_000}).catch(() => undefined);
  if (!result || !Number(/^# pass (\d+)/m.exec(result.stdout)?.[1])) throw new Error(`${name} did not pass. The failure stays open.`);
  // The test may cover something else: a saved run that still fails with the current code settles it.
  for (const [run, {fingerprint}] of (await readIndex(base)).runs) if (fingerprint === id) {
    const directory = join(base, run); if ((await loadFailure(directory).catch(() => undefined))?.kind === MIXED_SOURCE_FAILURE) throw new Error('This older kind of failure covered several different ones, so one fix cannot settle it.');
    const again = await repeatFailure(directory, machina).catch(() => undefined); if (again?.state === 'failing') throw new Error(`${name} passed, but the failure still happens in ${run}: ${again.text}. It stays open.`);
  }
  if (!recordInIndex(base, {type: 'resolved', id, t: new Date().toISOString(), test: name})) throw new Error('The test passed, but the fix could not be recorded.');
  return name;
}
async function postmortem(target: string): Promise<void> {
  const records = await loadRunRecords(target);
  if (!records) throw new Error('Postmortems need a run saved with a run log; replays have none.');
  if (records.demo && !records.postmortem) throw new Error('A demo run cannot be sent to a model. Create its scripted postmortem in npm run demo.');
  if (records.postmortem) {console.log(postmortemLines(records.postmortem).join('\n')); return;}
  if (!records.offerPostmortem) throw new Error('A postmortem is not offered here: the diagnosis already explains this run.');
  if (!process.stdin.isTTY) throw new Error('A postmortem is a paid call and must be approved in a terminal.');
  const settings = await loadSettings(); const terminal = createInterface({input: process.stdin, output: process.stdout});
  const answer = await terminal.question(`Create a postmortem with one ${settings.runtime} call? ${settings.runtime === 'codex' ? 'Its cost will be unknown.' : `It can cost up to $${POSTMORTEM_USD.toFixed(2)}.`} [y/N] `); terminal.close();
  if (!/^y(es)?$/i.test(answer.trim())) {console.log('No call was made.'); return;}
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort());
  console.log(postmortemLines(await createPostmortem(target, settings, controller.signal)).join('\n'));
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {help: {type: 'boolean', short: 'h'}, postmortem: {type: 'boolean'}, resolve: {type: 'string'}, test: {type: 'string'}}});
  if (values.resolve && values.test && !positionals.length) {console.log(`Recorded. ${await resolveFailure(values.resolve, values.test)} proves the fix.`); return;}
  if (values.resolve || values.test) {console.log(HELP); process.exitCode = 2; return;}
  if (values.postmortem && positionals.length === 1) {await postmortem(positionals[0]); return;}
  if (values.help || positionals.length !== 1) {console.log(HELP); if (!values.help) process.exitCode = 2; return;}
  const results = await diagnoseRuns(positionals[0]);
  console.log(positionals[0] === 'all' ? formatSummary(results) : results.length ? results.map(formatDiagnosis).join('\n\n') : 'This run delivered or was cancelled; there is nothing to diagnose.');
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {await main();} catch (error) {console.error(error instanceof Error ? error.message : 'Diagnosis failed'); process.exitCode = 2;}
}
