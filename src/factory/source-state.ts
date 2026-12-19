import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {omitSourceEntry} from './source-files.js';

export async function sourceFingerprint(root: string): Promise<string> {
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Source directory unavailable');
  const hash = createHash('sha256');
  async function walk(directory: string, prefix = ''): Promise<void> {
    for (const name of (await readdir(directory)).sort()) {
      if (omitSourceEntry(name)) continue;
      const file = join(directory, name); const info = await lstat(file); const path = prefix + name;
      if (omitSourceEntry(name, info.isDirectory())) continue;
      if (info.isSymbolicLink()) throw new Error('Linked source cannot be compared');
      if (info.isDirectory()) {hash.update(`directory:${path}\0`); await walk(file, path + '/');}
      else if (info.isFile()) {
        hash.update(`file:${path}:${info.mode & 0o777}:${info.size}\0`);
        for await (const chunk of createReadStream(file)) hash.update(chunk);
        hash.update('\0');
      } else throw new Error('Unsupported source entry');
    }
  }
  await walk(root); return hash.digest('hex');
}

/** Compare source and assets, excluding generated builds, dependencies and secrets. */
export async function workspaceMatchesBuild(workspace: string, checkedSource: string | null): Promise<boolean | null> {
  if (!checkedSource) return null;
  try {const [latest, checked] = await Promise.all([sourceFingerprint(workspace), sourceFingerprint(checkedSource)]); return latest === checked;}
  catch {return null;} // Missing source must never be presented as a confirmed match.
}


export type SourceChanges = {added: string[]; modified: string[]; removed: string[]};
export async function sourceChanges(before: string, after: string): Promise<SourceChanges> {
  async function inventory(root: string): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    async function walk(directory: string, prefix = ''): Promise<void> {
      for (const name of (await readdir(directory)).sort()) {
        if (omitSourceEntry(name)) continue;
        const full = join(directory, name); const info = await lstat(full); const path = prefix + name;
        if (omitSourceEntry(name, info.isDirectory())) continue;
        if (info.isDirectory() && !info.isSymbolicLink()) await walk(full, path + '/');
        else if (info.isFile() && !info.isSymbolicLink()) {
          const hash = createHash('sha256').update(String(info.mode & 0o777));
          for await (const chunk of createReadStream(full)) hash.update(chunk);
          files.set(path, hash.digest('hex'));
        } else throw new Error(`Unsupported source comparison entry: ${path}`);
      }
    }
    await walk(root); return files;
  }
  const [oldFiles, newFiles] = await Promise.all([inventory(before), inventory(after)]);
  return {added: [...newFiles.keys()].filter(path => !oldFiles.has(path)),
    modified: [...newFiles.keys()].filter(path => oldFiles.has(path) && oldFiles.get(path) !== newFiles.get(path)),
    removed: [...oldFiles.keys()].filter(path => !newFiles.has(path))};
}
