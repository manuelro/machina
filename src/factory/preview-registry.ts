import {mkdir, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod/v4';

const Registration = z.object({id: z.string().uuid(), token: z.string().uuid(), port: z.number().int().min(1).max(65535),
  root: z.string(), pid: z.number().int().positive(), started: z.string()});
export type Registration = z.infer<typeof Registration>;
export type PreviewInfo = Omit<Registration, 'token'> & {url: string; reachable: boolean};
export const CONTROL_PATH = '/.machina-preview';
const directory = () => process.env.MACHINA_PREVIEWS_DIR ?? join(homedir(), '.machina', 'previews');

export async function registerPreview(entry: Registration): Promise<() => Promise<void>> {
  const base = directory(); await mkdir(base, {recursive: true, mode: 0o700});
  const file = join(base, `${entry.id}.json`);
  await writeFile(file, JSON.stringify(entry), {mode: 0o600, flag: 'wx'});
  return async () => {await rm(file, {force: true});};
}
async function registrations(): Promise<{entry: Registration; file: string}[]> {
  const base = directory();
  const names = await readdir(base).catch((error: NodeJS.ErrnoException) => {if (error.code === 'ENOENT') return []; throw error;});
  const rows: {entry: Registration; file: string}[] = [];
  for (const name of names) {
    if (!/^[a-f0-9-]+\.json$/.test(name)) continue;
    const file = join(base, name);
    try {rows.push({entry: Registration.parse(JSON.parse(await readFile(file, 'utf8'))), file});}
    catch { /* Ignore incomplete or obsolete registration files. */ }
  }
  return rows;
}
const url = (entry: Registration) => `http://127.0.0.1:${entry.port}`;
async function probe(entry: Registration): Promise<'running' | 'stale' | 'unreachable'> {
  try {
    const response = await fetch(url(entry) + CONTROL_PATH, {headers: {authorization: `Bearer ${entry.token}`}, signal: AbortSignal.timeout(1500)});
    const body = await response.json().catch(() => null);
    return response.ok && body?.id === entry.id ? 'running' : 'stale';
  } catch (error) {
    return (error as {cause?: {code?: string}}).cause?.code === 'ECONNREFUSED' ? 'stale' : 'unreachable';
  }
}
export async function listPreviewServers(): Promise<PreviewInfo[]> {
  const rows = await registrations();
  const results = await Promise.all(rows.map(async ({entry, file}) => {
    const state = await probe(entry);
    if (state === 'stale') {await rm(file, {force: true}); return null;}
    const {token: _token, ...info} = entry;
    return {...info, url: url(entry), reachable: state === 'running'};
  }));
  return results.filter((entry): entry is PreviewInfo => entry !== null).sort((a, b) => a.port - b.port);
}

/** Stop only a registered, authenticated Machina server; never signal arbitrary PIDs. */
export async function stopPreviewServers(target: number | 'all'): Promise<{stopped: number[]; errors: string[]}> {
  const rows = await registrations(); const stopped: number[] = []; const errors: string[] = [];
  for (const {entry, file} of rows) {
    if (target !== 'all' && entry.port !== target) continue;
    try {
      if (await probe(entry) === 'stale') {await rm(file, {force: true}); continue;}
      const response = await fetch(url(entry) + CONTROL_PATH, {method: 'POST', headers: {authorization: `Bearer ${entry.token}`}, signal: AbortSignal.timeout(3000)});
      const body = await response.json();
      if (!response.ok || body?.id !== entry.id) throw new Error('Server did not acknowledge shutdown');
      // Acknowledgment precedes listener shutdown. Wait until this instance disappears.
      const deadline = Date.now() + 3000;
      while (await probe(entry) !== 'stale') {
        if (Date.now() >= deadline) throw new Error('Server did not stop within the cleanup deadline');
        await new Promise(done => setTimeout(done, 30));
      }
      await rm(file, {force: true}); stopped.push(entry.port);
    } catch (error) {errors.push(`Port ${entry.port}: ${error instanceof Error ? error.message : 'Could not stop preview'}`);}
  }
  return {stopped, errors};
}
