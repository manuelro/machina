import {mkdir, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {BridgeEvent} from '../runtime/bridge.js';
import {changedPaths, compareFiles, copyFiles, filesFingerprint, projectFiles, type Files} from './mirror.js';

/** In the failed run's folder: one numbered copy of the changed files after each step of the Builder that changed something. */
export const SAVED_WORK = 'self-heal-work';
const KEEP = 30;
type Copy = {files: Files; folder: string; changed: string[]};

/**
 * Keeps the Builder's work while it works. A call can be cut off in the middle of a command, and a command may have
 * moved the project's files aside, so what is in the folder at that moment can be worse than what was there before.
 *
 * `original` still holds the files as they were in `base`, so only the changed ones are copied.
 */
export async function keepWork(root: string, original: string, base: Files, folder: string) {
  await mkdir(folder, {recursive: true, mode: 0o700});
  let next = Math.max(0, ...(await readdir(folder)).map(name => Number.parseInt(name, 10) || 0)) + 1;
  let busy = false; let commands = 0; let queue: Promise<unknown> = Promise.resolve();
  /** The last complete copy, and how many commands had started when it was made. */
  let last: Copy & {commands: number} | undefined;

  async function save(label = ''): Promise<Copy> {
    const files = await projectFiles(root); const changes = compareFiles(base, files); const changed = [...changes.added, ...changes.modified];
    if (last && !label && filesFingerprint(last.files) === filesFingerprint(files)) return last;
    const name = `${next++}${label}`; const target = join(folder, name); const temporary = `${target}.tmp`;
    await rm(temporary, {recursive: true, force: true}); await mkdir(temporary, {recursive: true});
    await copyFiles(root, temporary, files, changed);
    if (changes.removed.length) await writeFile(join(temporary, 'removed-files.json'), JSON.stringify(changes.removed, null, 2));
    await rename(temporary, target); return {files, folder: target, changed};
  }
  /** A copy made while a command was already changing files again is not a state the Builder ever left behind. */
  const saveIdle = async () => {
    const started = commands; if (busy) return;
    const copy = await save(); if (commands !== started) {if (copy !== last) await rm(copy.folder, {recursive: true, force: true}); return;}
    last = {...copy, commands};
    const old = (await readdir(folder)).filter(name => /^\d+/.test(name)).sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10)).slice(0, -KEEP);
    for (const name of old) if (join(folder, name) !== last.folder) await rm(join(folder, name), {recursive: true, force: true});
  };
  // Keeping copies is a safety net: it must never be what ends a run.
  const later = (work: () => Promise<void>) => {queue = queue.then(work).catch(() => {}); return queue;};
  await later(saveIdle);

  return {
    event(event: BridgeEvent) {
      if (event.type !== 'activity') return;
      if (event.busy) {busy = true; commands++;} else {busy = false; void later(saveIdle);}
    },
    /** After a call that was cut off. Returns the files put back as they were before the command that never finished. */
    async settle(): Promise<string[]> {
      await queue;
      if (!busy) {await later(saveIdle); return [];}
      // Without a copy from right before this command, going back further could lose finished work.
      if (!last || last.commands !== commands - 1) {await save('-unfinished').catch(() => {}); return [];}
      const before = last; const current = await projectFiles(root); const changes = compareFiles(before.files, current); const paths = changedPaths(changes).sort();
      if (!paths.length) return [];
      await save('-unfinished'); // nothing is thrown away, not even this
      for (const path of changes.added) await rm(join(root, path), {force: true});
      const lost = [...changes.modified, ...changes.removed];
      await copyFiles(before.folder, root, before.files, lost.filter(path => before.changed.includes(path)));
      await copyFiles(original, root, before.files, lost.filter(path => !before.changed.includes(path)));
      if (filesFingerprint(await projectFiles(root)) !== filesFingerprint(before.files)) throw new Error(`The files could not be put back; the Builder's work is in ${before.folder}`);
      busy = false; return paths;
    },
  };
}
