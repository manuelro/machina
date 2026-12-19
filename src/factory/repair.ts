import {execFile} from 'node:child_process';
import {chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import {runAgent} from '../runtime/bridge.js';
import {checkedCommand} from './check.js';
import {createApp, type AgentFn, type ControllerDeps, type FactoryEvent, type RunReport, type Trial} from './controller.js';
import {loadFailure, sourceFailure} from './diagnosis.js';
import {assertOriginalUnchanged, changedPaths, compareFiles, copyFiles, fileState, filesFingerprint, loadMirror, projectFiles, refreshMirror, settleMirror, workshop, type Files, type MirrorState, type Workshop} from './mirror.js';
import {freezeSource, repeatFailure, type Observed} from './original-failure.js';
import {readRunFile} from './run-files.js';
import {recordInIndex} from './run-index.js';
import {liveRuns, parseRunLog, redact, RUN_LOG} from './run-log.js';
import {keepWork, SAVED_WORK} from './saved-work.js';
import {loadSavedRun} from './saved-run.js';
import {loadSelfHeal, SELF_HEAL_BRIEF} from './self-heal.js';
import {runsDirectory, type Settings} from './settings.js';

const exec = promisify(execFile);
export const REPAIR = 'self-heal-repair.yml';
const BACKUP = 'self-heal-backup';
const SUITE_SECONDS = 900;
const paths = z.array(z.string());
const Changes = z.object({added: paths, modified: paths, removed: paths});
const Suite = z.object({name: z.string(), passed: z.boolean(), log: z.string()});
const Proof = z.object({
  t: z.string(), /** Exactly the files that were tested; anything else must be tested again. */ tested: z.string(), changes: Changes,
  /** `not_loaded` before the repair shows only that new code was missing, so it proves nothing. */
  tests: z.array(z.object({file: z.string(), before: z.enum(['failed', 'passed', 'not_loaded']), after: z.enum(['failed', 'passed', 'not_loaded']), failing: paths})),
  suites: z.array(Suite), /** Never applied by SelfHeal. */ blocked: paths, /** These judge repairs, so they need an approval of their own. */ restricted: paths.default([]), /** Needs its own yes from the operator. */ attention: paths,
  /** The failed run's own step, repeated without and with the repair. */
  original: z.object({result: z.enum(['fixed', 'improved', 'same', 'unavailable']), before: z.string(), after: z.string()}),
  /** `test_only`: the new test passes, but the original failure could not be repeated. */ verdict: z.enum(['proven', 'test_only', 'unproven', 'failed']),
});
export type Proof = z.infer<typeof Proof>;
const Repair = z.object({t: z.string(), run: z.string(), outcome: z.string(), /** What the reviewer left open without asking for another round. */ notes: paths.optional(), /** Why it stopped early, and the files put back because a command was still changing them. */ stopped: z.object({reason: z.string(), restored: paths}).optional(), proof: Proof.optional(), discarded: z.string().optional(),
  applied: z.object({t: z.string(), complete: z.boolean(), changes: Changes, before: z.record(z.string(), z.string()), after: z.record(z.string(), z.string()), suites: z.array(Suite).optional()}).optional(), undone: z.string().optional()});
export type Repair = z.infer<typeof Repair>;
export async function loadRepair(target: string): Promise<Repair | undefined> {
  try {return Repair.parse(parse(await readRunFile(resolve(target), REPAIR)));} catch {return undefined;}
}
/** The change as it was tested, or as it is in Mirror before that. */
export async function loadRepairDiff(target: string): Promise<string> {return readRunFile(resolve(target), 'self-heal.diff').catch(() => '');}
const save = async (directory: string, repair: Repair) => writeFile(join(resolve(directory), REPAIR), stringify(repair), {mode: 0o600});
const now = () => new Date().toISOString();
/** A demo repair works on a stand-in, and leaves no trace in the history of real failures. */
async function isDemo(directory: string, at: Workshop): Promise<boolean> {
  const demo = Boolean(parseRunLog(await readRunFile(directory, RUN_LOG).catch(() => ''))[0]?.demo);
  if (demo && at.original === workshop.original) throw new Error('A demo run cannot repair Machina.');
  return demo;
}
/** The part of a diff that touches the given files. */
export const diffOf = (diff: string, paths: string[]) => diff.split(/^(?=diff --git )/m).filter(part => paths.some(path => part.split('\n', 1)[0].includes(path))).join('');
/** A repair the operator still has to decide about. */
export const repairOpen = (repair?: Repair) => Boolean(repair && !repair.discarded && !repair.undone);
/** The agents never finished it, and nothing has shown that it already works. */
export const canContinue = (repair?: Repair) => Boolean(repair && repairOpen(repair) && !repair.applied && repair.outcome && repair.outcome !== 'agent_reviewed' && !['proven', 'test_only'].includes(repair.proof?.verdict ?? ''));

/** SelfHeal's own rules and the diagnosis it relies on. Applied only after the operator has seen and approved exactly these. */
const restrictedPath = (path: string) => /^(src\/factory\/(self-heal|self-heal-evidence|mirror|repair|saved-work|diagnosis|original-failure)\.ts|python\/machina_runtime\/recheck\.py|prompts\/self-heal(-review)?\.md)$/.test(path);
/** What decides how code is installed or checked. Mirror shares Machina's installed packages, so testing there proves nothing about these. */
const blockedPath = (path: string) => /^(package(-lock)?\.json|requirements\.txt|tsconfig\.json|\.gitignore|\.nvmrc|\.github\/.*)$/.test(path);
const testPath = (path: string) => /^(tests|python\/tests)\//.test(path);
const testFile = (path: string) => /^tests\/[^/]+\.test\.tsx?$/.test(path) || /^python\/tests\/test_[^/]+\.py$/.test(path);
const sensitive = /permission|sandbox|allowed.?tools|dangerously|max_cost|allowance|minimum_call/i;

type Progress = (message: string) => void;
type Command = {name: string; command: string[]};
export type Bench = Workshop & {/** The whole suite, for a copy of Machina at `root`. */ suites: (root: string) => Promise<Command[]>; /** Repeats the failed run's own step with the Machina in `root`. */ repeat: (directory: string, root: string, signal: AbortSignal) => Promise<Observed>};
export const bench: Bench = {...workshop, repeat: repeatFailure, suites: async root => {
  const tests = (await readdir(join(root, 'tests'))).filter(name => /\.test\.tsx?$/.test(name)).map(name => `tests/${name}`);
  return [{name: 'typecheck', command: [process.execPath, 'node_modules/typescript/bin/tsc', '--noEmit']}, {name: 'TypeScript tests', command: [process.execPath, '--import', 'tsx', '--test', ...tests]},
    {name: 'Python and terminal tests', command: ['.venv/bin/python', '-m', 'unittest', 'discover', '-s', 'python/tests']}];
}};
/** Direct commands, not npm scripts, so an edited package.json cannot change what is checked. This process's Node comes first.
 * `CI` is removed because Ink draws no screens when it is set, which fails Machina's own terminal tests. */
const run = (command: string[], cwd: string, log: string, signal: AbortSignal) =>
  checkedCommand(command, cwd, log, SUITE_SECONDS, signal, {PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, PYTHONDONTWRITEBYTECODE: '1', CI: undefined});
/** One at a time: the terminal tests depend on timing. */
async function runSuites(root: string, directory: string, label: string, at: Bench, signal: AbortSignal, progress: Progress): Promise<z.infer<typeof Suite>[]> {
  const results: z.infer<typeof Suite>[] = [];
  for (const {name, command} of await at.suites(root)) {
    progress(`Running ${name} in ${label === 'original' ? 'Machina' : 'Mirror'}`);
    const log = join(directory, `self-heal-${label}-${name.toLowerCase().replace(/[^a-z]+/g, '-')}.log`); const result = await run(command, root, log, signal);
    results.push({name, passed: result.exit_code === 0 && !result.timed_out, log: basename(log)});
  }
  return results;
}
async function runTest(root: string, file: string, log: string, signal: AbortSignal): Promise<{state: 'failed' | 'passed' | 'not_loaded'; failing: string[]}> {
  const python = file.endsWith('.py');
  const result = await run(python ? ['.venv/bin/python', '-m', 'unittest', 'discover', '-s', 'python/tests', '-p', basename(file)] : [process.execPath, '--import', 'tsx', '--test', '--test-reporter=tap', file], root, log, signal);
  const output = await readFile(log, 'utf8'); const ran = python ? Number(/^Ran (\d+) test/m.exec(output)?.[1] ?? 0) : Number(/^# pass (\d+)/m.exec(output)?.[1] ?? 0) + Number(/^# fail (\d+)/m.exec(output)?.[1] ?? 0);
  if (result.exit_code === 0 && !result.timed_out && ran) return {state: 'passed', failing: []};
  if (/ERR_MODULE_NOT_FOUND|does not provide an export named|Transform failed|SyntaxError|Failed to import test module/.test(output) || !ran) return {state: 'not_loaded', failing: []};
  const names = [...output.matchAll(python ? /^(?:FAIL|ERROR): (\S+)/gm : /^not ok \d+ - (.+)$/gm)].map(match => match[1]).filter(name => !name.endsWith(file));
  return {state: 'failed', failing: [...new Set(names)].slice(0, 8)};
}

const EDITS_LIMIT = 40_000;
/**
 * The free part of the proof that can be known after every round: is the original failure gone, and do the new tests
 * pass? Without it, paid reviews argue about code whose effect nobody has observed.
 */
function repairTrial(directory: string, state: MirrorState, at: Bench, previous: string): NonNullable<ControllerDeps['trial']> {
  let before: Observed | undefined; let last: Files | undefined;
  return async (round, signal, note): Promise<Trial> => {
    note('Repeating the original failure');
    before ??= await at.repeat(directory, at.original, signal); const original = compareObserved(before, await at.repeat(directory, at.mirror, signal));
    const files = await projectFiles(at.mirror); const changes = compareFiles(state.files, files); const tests = [...changes.added, ...changes.modified].filter(testFile);
    const failures: string[] = []; const details: string[] = []; const results: string[] = [];
    if (original.result === 'unavailable') results.push('The original failure could not be repeated, so only the tests below were observed.');
    else {
      results.push(`Original failure repeated: ${original.before} without the change, ${original.after} with it.`);
      if (original.result !== 'fixed') {failures.push(`the original failure: ${original.after}`); details.push(`The original failure still happens with this change: ${original.after} (${original.before} without it).`);}
    }
    if (!tests.length) {failures.push('no new test'); details.push('No test file in tests/ or python/tests/ was added or changed. Add one that shows the failure.');}
    for (const [index, file] of tests.entries()) {
      note(`Running ${file}`); const log = join(directory, `self-heal-round-${round}-${index + 1}.log`); const {state: result, failing} = await runTest(at.mirror, file, log, signal);
      results.push(`${file}: ${result === 'not_loaded' ? 'could not load' : result} with the change.`); if (result === 'passed') continue;
      const output = await readFile(log, 'utf8'); const start = output.search(/^\s*(?:not ok|FAIL:|ERROR:)/m);
      failures.push(...(failing.length ? failing : [`${file} ${result === 'not_loaded' ? 'could not load' : 'failed'}`]));
      details.push(`${file} ${result === 'not_loaded' ? 'could not load' : 'failed'}. Its output:\n${redact(start < 0 ? output.slice(-2500) : output.slice(start, start + 2500))}`);
    }
    await assertOriginalUnchanged(state, at);
    const diff = await repairDiff(last ? compareFiles(last, files) : changes, last ? {original: previous, mirror: at.mirror} : at);
    await rm(previous, {recursive: true, force: true}); await mkdir(previous, {recursive: true}); await copyFiles(at.mirror, previous, files); last = files;
    const gone = original.result === 'fixed' ? 'The original failure is gone' : original.result === 'unavailable' ? 'The original failure could not be repeated' : 'The original failure still happens';
    return {passed: !failures.length, failures, details, results: results.map(line => `- ${line}`).join('\n'), summary: `${gone} and ${!tests.length ? 'there is no new test' : failures.some(name => !name.startsWith('the original failure')) ? 'the new tests fail' : 'the new tests pass'}`,
      edits: diff.length > EDITS_LIMIT ? `${diff.slice(0, EDITS_LIMIT)}\n[cut here; the rest is in the source bundle]` : diff};
  };
}
type RepairDeps = Pick<ControllerDeps, 'confirm' | 'check' | 'confirmAccount'> & {agent?: AgentFn};
/** Runs the operator's chosen request through the normal flow, with Mirror as the project. */
export async function startRepair(target: string, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: RepairDeps & {replace?: boolean} = {}, at: Bench = bench): Promise<RunReport> {
  const directory = resolve(target); const demo = await isDemo(directory, at);
  const heal = await loadSelfHeal(directory, await loadFailure(directory)); if (!heal?.decision || heal.decision.choice === 'declined') throw new Error('Choose a self heal option first.');
  if (repairOpen(await loadRepair(directory))) throw new Error('This failure already has a repair. Apply, undo or discard it first.');
  const request = `${(await readRunFile(directory, SELF_HEAL_BRIEF)).trim()}\n\nAdd or extend a test file in tests/ (or python/tests/) that shows the failure. Machina repeats the failure and runs that test itself after each round, so verify every criterion from source.\n`;
  if (sourceFailure((await loadFailure(directory))?.kind ?? '')) await freezeSource(directory).catch(() => {}); // runs from before this was saved automatically
  emit({message: 'Copying Machina into Mirror'}); const state = await refreshMirror({replace: deps.replace, at});
  await rm(join(directory, SAVED_WORK), {recursive: true, force: true});
  return buildRepair(directory, request, state, settings, signal, emit, deps, at, demo);
}
/** Goes on with a repair that a limit, an error or the operator stopped: same contract, same files, new limits. */
export async function continueRepair(target: string, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: RepairDeps = {}, at: Bench = bench): Promise<RunReport> {
  const directory = resolve(target); const demo = await isDemo(directory, at); const {repair, state} = await opened(directory, at);
  if (!canContinue(repair)) throw new Error('This repair is finished. Prove it, or discard it and start again.');
  await assertOriginalUnchanged(state, at); emit({message: 'Continuing the repair from the files in Mirror'});
  const work = await earlierWork(repair, state, at);
  return buildRepair(directory, '', state, settings, signal, emit, deps, at, demo, {run: repair.run, work});
}
/** What the next Builder call needs to know about the one that was stopped. Only observations, never the Builder's claims. */
async function earlierWork(repair: Repair, state: MirrorState, at: Bench): Promise<string> {
  const report = await loadSavedRun(repair.run); const diff = redact(await repairDiff(compareFiles(state.files, await projectFiles(at.mirror)), at));
  return [`Why it stopped: ${repair.stopped?.reason ?? report.reason}`,
    ...(repair.stopped?.restored.length ? [`A command was still running, so these files were put back as they were before it: ${repair.stopped.restored.join(', ')}`] : []),
    ...(report.trial ? [`Machina's free checks after the last complete round: ${report.trial.summary}`] : []),
    ...(report.review?.issues.length ? [`Open points from the last checks or review:\n${report.review.issues.map(issue => `- ${issue}`).join('\n')}`] : []),
    `The changes so far:\n${diff.length > EDITS_LIMIT ? `${diff.slice(0, EDITS_LIMIT)}\n[cut here; read the files for the rest]` : diff}`].join('\n\n');
}
async function buildRepair(directory: string, request: string, state: MirrorState, settings: Settings, signal: AbortSignal, emit: (event: FactoryEvent) => void, deps: RepairDeps, at: Bench, demo: boolean, continued?: {run: string; work: string}): Promise<RunReport> {
  const agent = deps.agent ?? runAgent; const {confirm, check, confirmAccount} = deps; let restored: string[] = [];
  const guarded: AgentFn = async (request, options) => {
    if (request.role !== 'builder') try {return await agent(request, options);} finally {await assertOriginalUnchanged(state, at);}
    const work = await keepWork(at.mirror, at.original, state.files, join(directory, SAVED_WORK)); let finished = false;
    try {
      const reply = await agent(request, {...options, onEvent: event => {work.event(event); options?.onEvent?.(event);}});
      finished = reply.status === 'ok'; return reply;
    } finally {
      await assertOriginalUnchanged(state, at); // also what unchanged files are put back from
      restored = finished ? [] : await work.settle();
      if (restored.length) emit({message: `The Builder was stopped during a command, so ${restored.length} ${restored.length === 1 ? 'file was' : 'files were'} put back as before it`});
    }
  };
  const previous = await mkdtemp(join(tmpdir(), 'machina-round-'));
  const report = await createApp(request, settings, signal, emit, {...(continued ? {continueFrom: continued} : confirm ? {confirm} : {}), ...(confirmAccount ? {confirmAccount} : {}), ...(check ? {check} : {}), agent: guarded, externalProject: at.mirror, selfHeal: directory, trial: repairTrial(directory, state, at, previous), ...(demo ? {demo} : {})})
    .finally(() => rm(previous, {recursive: true, force: true}));
  const changed = changedPaths(compareFiles(state.files, await projectFiles(at.mirror))).length;
  // Evidence from an earlier attempt must never be shown for this one.
  await rm(join(directory, 'self-heal.diff'), {force: true});
  if (changed) await save(directory, {t: now(), run: report.runDirectory, outcome: report.status, ...(report.notes?.length ? {notes: report.notes} : {}), ...(report.status === 'agent_reviewed' ? {} : {stopped: {reason: report.reason, restored}})}); else await settleMirror(at);
  return report;
}

async function opened(directory: string, at: Workshop): Promise<{repair: Repair; state: MirrorState}> {
  const repair = await loadRepair(directory); const state = await loadMirror(at);
  if (!repair || !repairOpen(repair) || repair.applied) throw new Error('There is no repair waiting for a decision.');
  if (!state || state.settled) throw new Error('Mirror no longer holds this repair. Discard it and start again.');
  return {repair, state};
}
/** The exact difference, always taken against the original and never against Mirror's own Git. */
export async function repairDiff(changes: Proof['changes'], at: Workshop = workshop): Promise<string> {
  let text = '';
  for (const path of changedPaths(changes).sort()) {
    const [before, after] = [changes.added.includes(path) ? '/dev/null' : join(at.original, path), changes.removed.includes(path) ? '/dev/null' : join(at.mirror, path)];
    // Exit code 1 only means that the files differ.
    const {stdout} = await exec('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', before, after], {maxBuffer: 50_000_000}).catch((error: {code?: number; stdout?: string}) => {if (error.code !== 1) throw error; return {stdout: error.stdout ?? ''};});
    text += stdout.replaceAll(at.mirror, '').replaceAll(at.original, '');
  }
  return text;
}
/** Only a step that still fails with today's code can show that the repair fixed it. */
export function compareObserved(before: Observed, after: Observed): Proof['original'] {
  const result = before.state !== 'failing' || after.state === 'unavailable' ? 'unavailable' : after.state === 'passing' ? 'fixed' : (after.size ?? 0) < (before.size ?? 0) ? 'improved' : 'same';
  return {result, before: before.text, after: after.text};
}
/** Free: repeats the original failure, shows that a test fails without the repair and passes with it, then runs the whole suite in Mirror. */
export async function proveRepair(target: string, signal: AbortSignal, progress: Progress = () => {}, at: Bench = bench): Promise<Proof> {
  const directory = resolve(target); const {repair, state} = await opened(directory, at);
  await assertOriginalUnchanged(state, at); const files = await projectFiles(at.mirror); const changes = compareFiles(state.files, files); const tested = filesFingerprint(files);
  if (!changedPaths(changes).length) throw new Error('The repair changed nothing. Discard it.');
  progress('Repeating the original failure without and with the repair');
  const original = compareObserved(await at.repeat(directory, at.original, signal), await at.repeat(directory, at.mirror, signal));
  const tests: Proof['tests'] = []; const present = [...changes.added, ...changes.modified];
  const room = await mkdtemp(join(tmpdir(), 'machina-proof-'));
  try {
    // One folder for both halves, so that the repair is the only difference between them.
    await copyFiles(at.original, room, state.files);
    for (const name of ['node_modules', '.venv']) if (await lstat(join(at.mirror, name)).catch(() => undefined)) await symlink(join(at.mirror, name), join(room, name));
    const support = present.filter(testPath); await copyFiles(at.mirror, room, files, support);
    const targets = support.filter(testFile); const before = new Map<string, Awaited<ReturnType<typeof runTest>>>();
    for (const [index, file] of targets.entries()) {progress(`Checking that ${file} fails without the repair`); before.set(file, await runTest(room, file, join(directory, `self-heal-before-${index + 1}.log`), signal));}
    await copyFiles(at.mirror, room, files, present.filter(path => !testPath(path))); for (const path of changes.removed) await rm(join(room, path), {force: true});
    for (const [index, file] of targets.entries()) {
      progress(`Checking that ${file} passes with the repair`); const after = await runTest(room, file, join(directory, `self-heal-after-${index + 1}.log`), signal); const first = before.get(file)!;
      tests.push({file, before: first.state, after: after.state, failing: after.state === 'passed' ? first.failing : after.failing});
    }
  } finally {await rm(room, {recursive: true, force: true});}
  const suites = await runSuites(at.mirror, directory, 'mirror', at, signal, progress);
  await assertOriginalUnchanged(state, at);
  if (filesFingerprint(await projectFiles(at.mirror)) !== tested) throw new Error('Mirror changed while it was being tested. Prove the repair again.');
  const diff = await repairDiff(changes, at); await writeFile(join(directory, 'self-heal.diff'), diff, {mode: 0o600});
  const attention = await needsApproval(changes, at);
  const proof: Proof = {t: now(), tested, changes, tests, suites, blocked: changedPaths(changes).filter(blockedPath), restricted: changedPaths(changes).filter(restrictedPath), attention, original,
    verdict: suites.some(suite => !suite.passed) || tests.some(test => test.after !== 'passed') || original.result === 'same' ? 'failed'
      : !tests.some(test => test.before === 'failed') ? 'unproven' : original.result === 'fixed' ? 'proven' : original.result === 'unavailable' ? 'test_only' : 'unproven'};
  await save(directory, {...repair, proof}); return proof;
}
/** Adding tests is fine. Taking lines out of one, or touching permissions, limits or the working agreement, is the operator's decision. */
async function needsApproval(changes: Proof['changes'], at: Workshop): Promise<string[]> {
  const found: string[] = [];
  for (const path of changedPaths(changes)) {
    const only = (list: string[]) => list.filter(item => item === path); const lines = (await repairDiff({added: only(changes.added), modified: only(changes.modified), removed: only(changes.removed)}, at)).split('\n');
    const removed = lines.filter(line => /^-(?!--)/.test(line)).length;
    if (path === 'prompts/working-agreement.md' || (path === 'src/factory/prompts.ts' && lines.some(line => /^([+](?![+]{2})|-(?!--))/.test(line) && /agreement/i.test(line)))) found.push(`Changes the working agreement every agent follows, in ${path}`);
    if (!testPath(path)) {if (lines.some(line => /^([+](?![+]{2})|-(?!--))/.test(line) && sensitive.test(line))) found.push(`Touches permissions or spending limits in ${path}`);}
    else if (changes.removed.includes(path)) found.push(`Deletes the test file ${path}`);
    else if (removed) found.push(`Changes or removes ${removed} existing ${removed === 1 ? 'line' : 'lines'} in ${path}`);
  }
  return found;
}

/** Copies the tested files into the original, after a backup. It never commits. */
export async function applyRepair(target: string, {accepted = false, restricted = false}: {accepted?: boolean; /** The operator approved the restricted changes separately. */ restricted?: boolean}, signal: AbortSignal, progress: Progress = () => {}, at: Bench = bench): Promise<Repair> {
  const directory = resolve(target); const {repair, state} = await opened(directory, at); const {proof} = repair; const demo = await isDemo(directory, at);
  if (!proof) throw new Error('Prove the repair first.');
  if (proof.verdict === 'failed') throw new Error(proof.original.result === 'same' ? 'The original failure still happens with this repair.' : 'The repair did not pass its tests.');
  if (proof.blocked.length) throw new Error(`A person must make these changes: ${proof.blocked.join(', ')}`);
  if (proof.restricted.length && !restricted) throw new Error(`Approve the restricted changes first: ${proof.restricted.join(', ')}`);
  if (proof.attention.length && !accepted) throw new Error('Approve the listed changes first.');
  const live = demo ? [] : await liveRuns(runsDirectory()); if (live.length) throw new Error(`Another Machina run is active: ${basename(live[0])}. Try again when it ends.`);
  await assertOriginalUnchanged(state, at); const files = await projectFiles(at.mirror);
  if (filesFingerprint(files) !== proof.tested) throw new Error('Mirror changed after it was tested. Prove the repair again.');
  const {changes} = proof; const replaced = [...changes.modified, ...changes.removed]; const copied = [...changes.added, ...changes.modified];
  await rm(join(directory, BACKUP), {recursive: true, force: true}); await mkdir(join(directory, BACKUP)); await copyFiles(at.original, join(directory, BACKUP), state.files, replaced);
  const applied: NonNullable<Repair['applied']> = {t: now(), complete: false, changes, before: Object.fromEntries(replaced.map(path => [path, state.files[path].sha])), after: Object.fromEntries(copied.map(path => [path, files[path].sha]))};
  await save(directory, {...repair, applied}); // saved first, so that an interrupted copy can be undone
  progress('Copying the repair into Machina'); await copyFiles(at.mirror, at.original, files, copied); for (const path of changes.removed) await rm(join(at.original, path), {force: true});
  let result: Repair = {...repair, applied: {...applied, complete: true}}; await save(directory, result); await settleMirror(at);
  const suites = await runSuites(at.original, directory, 'original', at, signal, progress); result = {...result, applied: {...result.applied!, suites}}; await save(directory, result);
  const failure = await loadFailure(directory); const test = proof.tests.find(item => item.before === 'failed' && item.after === 'passed')?.file;
  // A passing test alone does not show that the recorded failure is gone.
  if (!demo && failure && test && proof.verdict === 'proven' && suites.every(suite => suite.passed)) recordInIndex(runsDirectory(), {type: 'resolved', id: failure.fingerprint, t: now(), test, repair: basename(directory)});
  return result;
}
/** Restores the previous files, unless someone has edited the applied ones since. */
export async function undoRepair(target: string, at: Workshop = workshop): Promise<Repair> {
  const directory = resolve(target); const repair = await loadRepair(directory); const applied = repair?.applied;
  if (!repair || !applied || repair.undone) throw new Error('There is no applied repair to undo.');
  const {changes, before, after} = applied; const edited: string[] = [];
  for (const path of changedPaths(changes)) {
    const current = await fileState(join(at.original, path)).then(state => state.sha, () => undefined);
    if (current !== after[path] && !(current === before[path] && !applied.complete)) edited.push(path);
  }
  if (edited.length) throw new Error(`These files changed after the repair, so nothing was undone: ${edited.join(', ')}`);
  const backup = join(directory, BACKUP);
  for (const path of [...changes.modified, ...changes.removed]) {
    const saved = await fileState(join(backup, path)); if (saved.sha !== before[path]) throw new Error(`The backup of ${path} is damaged, so nothing was undone.`);
  }
  for (const path of [...changes.modified, ...changes.removed]) {const {mode} = await fileState(join(backup, path)); await copyFiles(backup, at.original, {[path]: {sha: before[path], mode}}); await chmod(join(at.original, path), mode);}
  for (const path of changes.added) await rm(join(at.original, path), {force: true});
  const result = {...repair, undone: now()}; await save(directory, result);
  const failure = await loadFailure(directory); if (failure && !await isDemo(directory, at)) recordInIndex(runsDirectory(), {type: 'reopened', id: failure.fingerprint, t: now()});
  return result;
}
export async function discardRepair(target: string, at: Workshop = workshop): Promise<void> {
  const directory = resolve(target); const repair = await loadRepair(directory);
  if (!repair || !repairOpen(repair)) throw new Error('There is no repair to discard.');
  if (repair.applied) throw new Error('This repair was applied. Undo it instead.');
  await save(directory, {...repair, discarded: now()}); await settleMirror(at);
}
