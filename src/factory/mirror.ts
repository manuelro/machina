import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {chmod, copyFile, cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {z} from 'zod/v4';
import {runsDirectory} from './settings.js';
import type {SourceChanges} from './source-state.js';

const exec = promisify(execFile);
/** The copy of Machina where repairs happen, and the Machina it was copied from. Tests use small stand-ins. */
export type Workshop = {original: string; mirror: string; /** Where Mirror's state is saved, if not in the runs folder. */ state?: string};
const machina = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
export const workshop: Workshop = {original: machina, mirror: join(machina, 'Mirror')};
const DEPENDENCIES = ['node_modules', '.venv'];

const FileState = z.object({sha: z.string(), mode: z.number().int()});
export type Files = Record<string, z.infer<typeof FileState>>;
/** Kept outside Mirror, where an agent working in Mirror does not write. `settled` means nothing in Mirror is waiting for a decision. */
const MirrorState = z.object({t: z.string(), files: z.record(z.string(), FileState), settled: z.boolean()});
export type MirrorState = z.infer<typeof MirrorState>;
const stateFile = (at: Workshop) => at.state ?? join(runsDirectory(), 'mirror.json');
export async function loadMirror(at = workshop): Promise<MirrorState | undefined> {
  try {return MirrorState.parse(JSON.parse(await readFile(stateFile(at), 'utf8')));} catch {return undefined;}
}
async function saveMirror(state: MirrorState, at: Workshop): Promise<void> {
  await mkdir(dirname(stateFile(at)), {recursive: true}); const temporary = `${stateFile(at)}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state), {mode: 0o600}); await rename(temporary, stateFile(at));
}
export async function settleMirror(at = workshop): Promise<void> {const state = await loadMirror(at); if (state) await saveMirror({...state, settled: true}, at);}

/** Inherited Git variables could point these commands at another repository. */
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
export async function git(root: string, ...args: string[]): Promise<string> {
  return (await exec('git', ['-C', root, ...args], {env: gitEnv(), maxBuffer: 50_000_000, timeout: 60_000})).stdout;
}
export async function fileState(path: string): Promise<z.infer<typeof FileState>> {
  const info = await lstat(path); if (!info.isFile()) throw new Error(`Not a regular file: ${path}`);
  return {sha: createHash('sha256').update(await readFile(path)).digest('hex'), mode: info.mode & 0o777};
}
/** What Git would include, so uncommitted work counts and ignored files never do. */
export async function projectFiles(root: string): Promise<Files> {
  // Without its own repository, Git would silently answer for the parent: the original Machina.
  const top = await git(root, 'rev-parse', '--show-toplevel').catch(() => ''); if (!top || await realpath(top.trim()) !== await realpath(root)) throw new Error(`${root} is not a Git repository of its own`);
  const files: Files = {};
  for (const path of new Set((await git(root, 'ls-files', '-co', '--exclude-standard', '-z')).split('\0').filter(Boolean))) {
    if (await lstat(join(root, path)).then(() => true, () => false)) files[path] = await fileState(join(root, path));
  }
  return files;
}
const same = (a?: Files[string], b?: Files[string]) => a?.sha === b?.sha && a?.mode === b?.mode;
export function compareFiles(before: Files, after: Files): SourceChanges {
  return {added: Object.keys(after).filter(path => !before[path]).sort(), modified: Object.keys(after).filter(path => before[path] && !same(before[path], after[path])).sort(), removed: Object.keys(before).filter(path => !after[path]).sort()};
}
export const changedPaths = (changes: SourceChanges) => [...changes.added, ...changes.modified, ...changes.removed];
export const filesFingerprint = (files: Files) => createHash('sha256').update(JSON.stringify(Object.keys(files).sort().map(path => [path, files[path].sha, files[path].mode]))).digest('hex');

/** Mirror holds work that nobody applied or discarded, or contents SelfHeal did not put there. */
export class MirrorBusyError extends Error {}
export async function mirrorBusy(at = workshop): Promise<string | undefined> {
  const entries = await readdir(at.mirror).catch(() => []); if (!entries.length) return undefined;
  const state = await loadMirror(at); if (!state) return 'Mirror already holds a copy that SelfHeal did not make';
  if (state.settled) return undefined;
  const changed = await projectFiles(at.mirror).then(files => changedPaths(compareFiles(state.files, files)).length, () => -1);
  return changed ? `Mirror holds ${changed < 0 ? 'work that cannot be read' : `${changed} changed ${changed === 1 ? 'file' : 'files'}`} that ${changed === 1 ? 'was' : 'were'} not applied or discarded` : undefined;
}
async function copyProjectFile(from: string, to: string, path: string, mode: number): Promise<void> {
  await mkdir(dirname(join(to, path)), {recursive: true}); await copyFile(join(from, path), join(to, path), constants.COPYFILE_FICLONE); await chmod(join(to, path), mode);
}
export async function copyFiles(from: string, to: string, files: Files, paths = Object.keys(files)): Promise<void> {
  for (const path of paths) await copyProjectFile(from, to, path, files[path].mode);
}
/** Replaces Mirror with the original as it is now. Work waiting in Mirror is never replaced without approval. */
export async function refreshMirror({replace = false, at = workshop}: {replace?: boolean; at?: Workshop} = {}): Promise<MirrorState> {
  const info = await lstat(at.mirror).catch(() => undefined);
  if (info && !info.isDirectory()) throw new Error('Mirror is not a folder; nothing was changed.');
  const busy = await mirrorBusy(at); if (busy && !replace) throw new MirrorBusyError(busy);
  const files = await projectFiles(at.original);
  // Until the copy is complete, a crash leaves a state that no longer matches and must be approved again.
  await saveMirror({t: new Date().toISOString(), files: {}, settled: false}, at);
  await rm(at.mirror, {recursive: true, force: true}); await mkdir(at.mirror);
  await copyFiles(at.original, at.mirror, files);
  for (const name of DEPENDENCIES) if (await lstat(join(at.original, name)).catch(() => undefined)) await cp(join(at.original, name), join(at.mirror, name), {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE});
  await git(at.mirror, 'init', '-q'); await git(at.mirror, 'add', '-A');
  const changes = compareFiles(files, await projectFiles(at.mirror)); if (changedPaths(changes).length) throw new Error(`Mirror does not match the original: ${changedPaths(changes).slice(0, 5).join(', ')}`);
  const state = {t: new Date().toISOString(), files, settled: false}; await saveMirror(state, at); return state;
}
/** Nesting is not a sandbox, so any change to the original since the copy stops the repair. */
export async function assertOriginalUnchanged(state: MirrorState, at = workshop): Promise<void> {
  const changed = changedPaths(compareFiles(state.files, await projectFiles(at.original)));
  if (changed.length) throw new Error(`The original Machina changed since Mirror was made: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}. Nothing more was done. If the changes are yours, start the repair again.`);
}
