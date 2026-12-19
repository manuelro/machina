import {loadRepair, repairOpen} from './repair.js';
import {CONFIRMED} from './confirmation.js';
import {isComplete} from './review-outcome.js';
import {lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, statfs, utimes, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';
import {recoverCrashes, runRecord} from './diagnosis.js';
import {listRecoverableRuns} from './recovery.js';
import {compactIndex, readIndex, recordInIndex, type RunIndex} from './run-index.js';
import {isLive, parseRunLog, processStart, RUN_LOG} from './run-log.js';
import {listSavedApps, loadSavedRun} from './saved-run.js';
import {runsDirectory, StorageSettings} from './settings.js';

export const GB = 1_000_000_000;
const rebuildable = new Set(['node_modules', '.next', '.cache', '.npm', '.vite', '.turbo']);
/** Deletes installed packages and framework caches from one generated source tree. Source, lockfile and `dist/` stay. */
async function removeRebuildable(directory: string): Promise<void> {
  for (const entry of await readdir(directory, {withFileTypes: true}).catch(() => [])) {
    // Dirent types describe links themselves, so a link is never followed.
    if (!entry.isDirectory() || entry.name === 'dist' || entry.name === '.git') continue;
    const path = join(directory, entry.name);
    if (rebuildable.has(entry.name)) await rm(path, {recursive: true, force: true, maxRetries: 2});
    else await removeRebuildable(path);
  }
}
/** Runs after a run ends. It only enters the run's own `workspace/` and `check-N/`, never an external project. */
export async function cleanFinishedRun(run: string): Promise<void> {
  for (const name of await readdir(run).catch(() => [] as string[])) {
    if (name !== 'workspace' && !/^check-\d+$/.test(name)) continue;
    const path = join(run, name);
    if ((await lstat(path)).isDirectory()) await removeRebuildable(path);
  }
}

async function diskSize(path: string): Promise<number> {
  const info = await lstat(path).catch(() => undefined); if (!info) return 0;
  if (!info.isDirectory()) return info.blocks * 512;
  let total = info.blocks * 512;
  for (const name of await readdir(path).catch(() => [] as string[])) total += await diskSize(join(path, name));
  return total;
}

/** Why a folder may be removed, in the order it happens. */
export const groups = ['disposable', 'successful', 'repeated failure', 'failure', 'resumable'] as const;
export type Group = typeof groups[number];
export type StoredRun = {directory: string; id: string; kind: 'run' | 'chat' | 'replay'; bytes: number; ended: number; group: Group; kept?: string};
export type StoragePlan = {limit: number; total: number; runs: StoredRun[]; remove: StoredRun[]; after: number; older: {count: number; bytes: number}};
export type StorageOptions = {base?: string; replays?: string; settings?: StorageSettings; /** Runs on screen now. */ keep?: string[]};

async function folders(base: string, kind: StoredRun['kind']): Promise<{directory: string; kind: StoredRun['kind']}[]> {
  return (await readdir(base, {withFileTypes: true}).catch(() => [])).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => ({directory: join(base, entry.name), kind}));
}
/** Reads only. Folders without a run log predate the Logger and are reported, never planned for removal. */
export async function planStorage(options: StorageOptions = {}): Promise<StoragePlan> {
  const base = resolve(options.base ?? runsDirectory()); const settings = options.settings ?? StorageSettings.parse({});
  const index = await readIndex(base);
  const found = [...await folders(base, 'run'), ...await folders(join(base, '.chats'), 'chat'), ...options.replays ? await folders(resolve(options.replays), 'replay') : []];
  const older = {count: 0, bytes: 0}; const runs: StoredRun[] = [];
  const parents = new Map<string, string[]>();
  const resumable = new Set((await listRecoverableRuns().catch(() => [])).map(run => dirname(resolve(run.file))));
  for (const {directory, kind} of found) {
    const bytes = await diskSize(directory);
    const text = await readFile(join(directory, RUN_LOG), 'utf8').catch(() => undefined);
    if (text === undefined) {older.count++; older.bytes += bytes; continue;}
    const events = parseRunLog(text); const id = basename(directory);
    const report = kind === 'run' ? await loadSavedRun(directory).catch(() => undefined) : undefined;
    const outcome = report?.status ?? index.runs.get(id)?.outcome;
    parents.set(directory, [report?.baseApp?.runDirectory, report?.resumedFrom, events[0]?.baseApp, events[0]?.resumedFrom].flatMap(path => typeof path === 'string' ? [resolve(path)] : []));
    const group: Group = kind !== 'run' || events[0]?.demo || report?.demo ? 'disposable' : resumable.has(directory) ? 'resumable'
      : outcome === 'interrupted' ? 'disposable' : outcome === 'agent_reviewed' || (report && isComplete(report)) ? 'successful' : 'failure';
    runs.push({directory, id, kind, bytes, ended: Date.parse(events.at(-1)?.t ?? '') || 0, group, ...(isLive(events) ? {kept: 'running'} : index.pinned.has(id) ? {kept: 'pinned'} : {})});
  }
  // Of a repeated failure, the first example and the latest two are worth keeping.
  const repeats = new Map<string, StoredRun[]>();
  for (const run of runs) {const print = index.runs.get(run.id)?.fingerprint; if (run.group === 'failure' && print) repeats.set(print, [...repeats.get(print) ?? [], run]);}
  for (const same of repeats.values()) for (const run of same.sort((a, b) => a.ended - b.ended).slice(1, -2)) run.group = 'repeated failure';
  const byDirectory = new Map(runs.map(run => [run.directory, run]));
  const keep = (directory: string, reason: string) => {const run = byDirectory.get(directory); if (run && !run.kept) run.kept = reason;};
  for (const directory of options.keep ?? []) keep(resolve(directory), 'open');
  // Without its evidence and backup, a repair could be neither proven nor undone.
  for (const run of runs) if (repairOpen(await loadRepair(run.directory))) keep(run.directory, 'repair of Machina');
  for (const app of await listSavedApps().catch(() => [])) {keep(dirname(resolve(app.file)), 'saved app'); keep(resolve(app.projectDirectory), 'saved app');}
  // A kept run needs the runs it was built from or resumed.
  const queue = runs.filter(run => run.kept).map(run => run.directory); const seen = new Set<string>();
  while (queue.length) {
    const directory = queue.pop()!; if (seen.has(directory)) continue; seen.add(directory);
    for (const parent of parents.get(directory) ?? []) {keep(parent, 'needed by a kept run'); queue.push(parent);}
  }
  const limit = settings.max_total_gb * GB; const total = runs.reduce((sum, run) => sum + run.bytes, 0); let after = total;
  const remove: StoredRun[] = [];
  for (const run of runs.filter(run => !run.kept).sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || a.ended - b.ended)) {
    if (after <= limit) break;
    remove.push(run); after -= run.bytes;
  }
  return {limit, total, runs, remove, after, older};
}

const LOCK = '.storage.lock';
/** One cleanup at a time across Machina processes. Returns undefined when another one is already cleaning. */
async function locked<T>(base: string, work: () => Promise<T>): Promise<T | undefined> {
  const file = join(base, LOCK); await mkdir(base, {recursive: true});
  for (let attempt = 0; attempt < 2; attempt++) {
    try {await writeFile(file, JSON.stringify({pid: process.pid, started: processStart(process.pid)}), {flag: 'wx', mode: 0o600});}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let holder: {pid?: number; started?: string} = {}; try {holder = JSON.parse(await readFile(file, 'utf8'));} catch { /* A cut-off lock has no live holder. */ }
      if (holder.pid && holder.started && processStart(holder.pid) === holder.started) return undefined;
      await rm(file, {force: true}); continue;
    }
    try {return await work();} finally {await rm(file, {force: true});}
  }
  return undefined;
}
/** True only for a real folder directly inside `parent`, so neither a link nor a crafted name can point elsewhere. */
async function directlyInside(directory: string, parent: string): Promise<boolean> {
  const info = await lstat(directory).catch(() => undefined);
  return Boolean(info?.isDirectory()) && await realpath(directory) === join(await realpath(parent), basename(directory));
}
async function ensureIndexed(base: string, run: StoredRun, index: RunIndex): Promise<boolean> {
  if (run.kind !== 'run' || index.runs.has(run.id)) return true;
  const report = await loadSavedRun(run.directory).catch(() => undefined); if (!report) return false;
  return recordInIndex(base, runRecord(report, run.id, {commit: 'unknown', code: 'unknown'}, 'unknown'));
}

const zip = promisify(gzip);
const readable = new Set(['report.yml', 'request.yml', 'settings.yml', 'spec.yml', 'failure.yml', 'postmortem.yml', 'self-heal.yml', 'self-heal-history.yml', 'self-heal-decision.yml', 'self-heal-request.md', 'self-heal-repair.yml', CONFIRMED, RUN_LOG]);
const trees = /^(self-heal-source|self-heal-backup|self-heal-work|workspace|specifier-workspace|base-source|(source|check)-\d+)$/;
async function compressFiles(directory: string, top = true): Promise<void> {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {if (!top || !trees.test(entry.name)) await compressFiles(path, false); continue;}
    if (!entry.isFile() || readable.has(entry.name) || /\.(gz|png|tmp)$/.test(entry.name)) continue;
    const info = await stat(path); if (info.size <= 4096) continue; // one disk block: nothing to gain
    const temporary = `${path}.gz.tmp`;
    await writeFile(temporary, await zip(await readFile(path)), {mode: info.mode & 0o777}); await utimes(temporary, info.atime, info.mtime);
    await rename(temporary, `${path}.gz`); await rm(path);
  }
}

export type StorageResult = {removed: StoredRun[]; compressed: number; plan: StoragePlan; /** Kept data alone is over the limit. */ over: boolean};
/** Compresses older evidence, then removes runs until the total fits. Undefined when another process is cleaning. */
export async function cleanStorage(options: StorageOptions = {}): Promise<StorageResult | undefined> {
  const base = resolve(options.base ?? runsDirectory()); const settings = options.settings ?? StorageSettings.parse({});
  return locked(base, async () => {
    const parents = {run: base, chat: join(base, '.chats'), replay: resolve(options.replays ?? base)};
    const limit = Date.now() - settings.compress_after_days * 86_400_000; let compressed = 0;
    for (const run of (await planStorage(options)).runs) {
      if (run.kept === 'running' || run.kept === 'open' || run.ended > limit || !await directlyInside(run.directory, parents[run.kind])) continue;
      await compressFiles(run.directory); compressed++;
    }
    const plan = await planStorage(options); const index = await readIndex(base); const removed: StoredRun[] = [];
    for (const run of plan.remove) {
      if (!await directlyInside(run.directory, parents[run.kind]) || !await ensureIndexed(base, run, index)) continue;
      if (run.kind === 'run' && !recordInIndex(base, {type: 'evicted', id: run.id, t: new Date().toISOString()})) continue;
      await rm(run.directory, {recursive: true, force: true, maxRetries: 2}); removed.push(run);
    }
    await compactIndex(base);
    return {removed, compressed, plan, over: plan.total - removed.reduce((sum, run) => sum + run.bytes, 0) > plan.limit};
  });
}

/** At startup and after each run: diagnose crashed runs, then keep the saved runs within their limits. */
export async function maintainStorage(options: StorageOptions = {}): Promise<void> {
  const base = resolve(options.base ?? runsDirectory());
  if (!(await stat(base).catch(() => undefined))?.isDirectory()) return; // nothing saved yet, and looking must not create it
  await locked(base, () => recoverCrashes(base));
  await cleanStorage(options);
}

export async function freeBytes(path: string): Promise<number> {const info = await statfs(path); return info.bavail * info.bsize;}
/** Cleans up once if the disk is short, and refuses a run that could fill it. */
export async function requireDiskSpace(options: StorageOptions = {}, free: (path: string) => Promise<number> = freeBytes): Promise<void> {
  const base = resolve(options.base ?? runsDirectory()); const minimum = (options.settings ?? StorageSettings.parse({})).min_free_disk_gb * GB;
  if (await free(base) >= minimum) return;
  await cleanStorage(options);
  const available = await free(base);
  if (available < minimum) throw new Error(`Only ${(available / GB).toFixed(1)} GB is free; Machina needs ${(minimum / GB).toFixed(1)} GB. Free disk space, or change storage.min_free_disk_gb in settings.yml. npm run storage shows what runs use.`);
}
