import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile, realpath, access} from 'node:fs/promises';
import {join, sep} from 'node:path';
import {signalGroup, groupAlive} from '../runtime/bridge.js';

const exec = promisify(execFile);
export type Listener = {pid: number; cwd: string; command: string; port: number; pgid?: number; host?: string};
export type ProjectServer = {url: string; pid: number; project: string; owned: boolean; close: () => Promise<void>};
export type ServerOptions = {signal: AbortSignal; seconds: number; note?: (message: string) => void; listeners?: () => Promise<Listener[]>; ready?: (url: string, signal: AbortSignal) => Promise<boolean>};
const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

/** Uses machine-readable lsof output rather than guessing common ports. */
export async function localListeners(): Promise<Listener[]> {
  if (!['darwin', 'linux'].includes(process.platform)) throw new Error('Automatic server discovery currently supports macOS and Linux with lsof');
  const output = await exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], {timeout: 3000, maxBuffer: 1_000_000})
    .catch((error: {code?: number; stdout?: string}) => {
      if (error.code === 1) return {stdout: error.stdout ?? ''};
      throw new Error('Cannot inspect local servers: lsof is unavailable or process access is restricted');
    });
  const raw: {pid: number; command: string; port: number; pgid?: number; host?: string}[] = [];
  let pid = 0; let command = '';
  for (const line of output.stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (line.startsWith('c')) command = line.slice(1);
    if (line.startsWith('n')) {
      const port = Number(line.match(/:(\d+)$/)?.[1]);
      if (pid && port) raw.push({pid, command, port, host: line.slice(1).startsWith('[::1]') ? '[::1]' : '127.0.0.1'});
    }
  }
  const info = new Map<number, {cwd: string; command: string; pgid: number}>();
  await Promise.all([...new Set(raw.map(item => item.pid))].slice(0, 64).map(async pid => {
    try {
      const [{stdout: cwd}, {stdout: command}] = await Promise.all([
        exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {timeout: 2000, maxBuffer: 4096}),
        exec('ps', ['-p', String(pid), '-o', 'pgid=,args='], {timeout: 2000, maxBuffer: 4096}),
      ]);
      const path = cwd.split('\n').find(line => line.startsWith('n'))?.slice(1);
      if (path) info.set(pid, {cwd: await realpath(path), pgid: Number(command.trim().split(/\s+/)[0]), command: command.trim().replace(/^\d+\s+/, '')});
    } catch { /* Inaccessible processes cannot establish project identity. */ }
  }));
  return raw.flatMap(item => info.has(item.pid) ? [{...item, ...info.get(item.pid)!}] : []);
}
export async function httpReady(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, {redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(2500)])});
    await response.body?.cancel();
    return response.status >= 200 && response.status < 400;
  } catch {return false;}
}
export function projectCandidates(root: string, listeners: Listener[]): Listener[] {
  const candidates = listeners.filter(item => inside(root, item.cwd) && !/storybook|decap|sanity|editor|inspect|debug/i.test(item.command));
  const rank = (item: Listener) => /next|vite|webpack|react-scripts|astro|nuxt/i.test(item.command) ? 0 : 1;
  return [...new Map(candidates.map(item => [`${item.pid}:${item.port}`, item])).values()].sort((a, b) => rank(a) - rank(b));
}

/** Only recognized direct development scripts; never silently bypass lifecycle hooks. */
export async function developmentCommand(root: string): Promise<{command: string; args: string[]}> {
  let pkg: {scripts?: Record<string, string>};
  try {pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));}
  catch {throw new Error('No running project server and no supported package.json development command was found');}
  const scripts = pkg.scripts ?? {};
  if (scripts.predev || scripts.postdev) throw new Error('No running project server. Automatic startup is blocked by dev lifecycle hooks; reuse a running server or provide a direct hook-free dev script. Machina did not execute or skip the hooks.');
  const match = scripts.dev?.match(/^(next|vite)(?:\s+(.*))?$/);
  if (!match || /[;&|`$<>\n]/.test(scripts.dev)) throw new Error('No running project server. Automatic startup supports direct Next.js or Vite dev scripts; this project needs a supported local development command.');
  const tool = match[1]; const args = (match[2] ?? '').trim().split(/\s+/).filter(Boolean);
  if (args.some(arg => /["'\\]/.test(arg)) || (tool === 'next' && args[0] !== 'dev') || (tool === 'vite' && args.some(arg => ['build', 'preview'].includes(arg)))) throw new Error('Development script is not a supported direct dev command');
  const executable = join(root, 'node_modules', '.bin', tool);
  try {await access(executable);} catch {throw new Error('Project development dependencies are not installed; Machina does not install external project dependencies');}
  // Override binding, not the project's chosen port. Frameworks choose the next free port.
  return {command: executable, args: [...args, ...(tool === 'next' ? ['--hostname', '127.0.0.1'] : ['--host', '127.0.0.1'])]};
}

export async function discoverProjectServer(path: string, options: ServerOptions): Promise<ProjectServer> {
  const project = await realpath(path); const inspect = options.listeners ?? localListeners; const ready = options.ready ?? httpReady;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(1, Math.min(60, options.seconds)) * 1000)]);
  signal.throwIfAborted(); options.note?.('Discovering the project web server');
  const candidates = projectCandidates(project, await inspect());
  const responding: (Listener & {url: string})[] = [];
  for (const item of candidates) {
    const host = item.host ?? '127.0.0.1'; const url = `http://${host}:${item.port}`;
    if (await ready(url, signal)) responding.push({...item, url});
  }
  if (responding.length > 1) {
    const web = responding.filter(item => /next|vite|webpack|react-scripts|astro|nuxt/i.test(item.command));
    if (web.length === 1) responding.splice(0, responding.length, web[0]);
    else throw new Error('Several web servers belong to this project; app identity is ambiguous. Machina did not select an arbitrary port.');
  }
  if (responding.length) {
    const item = responding[0]; const url = item.url;
    options.note?.(`Server found at ${url}`);
    return {url, pid: item.pid, project, owned: false, close: async () => {}};
  }
  const command = await developmentCommand(project); signal.throwIfAborted();
  options.note?.('Starting the project development server');
  const omitted = new Set(['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !omitted.has(name)));
  const child = spawn(command.command, command.args, {cwd: project, env, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
  let output = ''; let failure = ''; let exited = false;
  child.on('error', () => {failure = 'Cannot start the local development executable';});
  child.on('exit', () => {exited = true;});
  const capture = (data: Buffer) => {output = (output + data.toString()).slice(-16_000);};
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    if (!child.pid) return;
    signalGroup(child.pid, 'SIGTERM');
    const end = Date.now() + 2000;
    while (groupAlive(child.pid) && Date.now() < end) await new Promise(done => setTimeout(done, 30));
    if (groupAlive(child.pid)) signalGroup(child.pid, 'SIGKILL');
    const killed = Date.now() + 1000;
    while (groupAlive(child.pid) && Date.now() < killed) await new Promise(done => setTimeout(done, 30));
    if (groupAlive(child.pid)) throw new Error('Cleanup failed: owned development server process group is still alive');
  })();
  try {
    while (!signal.aborted) {
      if (failure || exited) throw new Error(failure || 'Project development server exited before becoming ready; check its local startup configuration');
      const urls = [...output.replace(/\x1b\[[0-9;]*m/g, '').matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/g)].map(match => match[0]);
      if (urls.length) {
        const owned = projectCandidates(project, await inspect()).filter(item => item.pid === child.pid || item.pgid === child.pid);
        for (const url of [...new Set(urls)].slice(-3)) {
          const port = Number(new URL(url).port);
          if (owned.some(item => item.port === port) && await ready(url, signal)) {
            options.note?.(`Server started at ${url}`);
            return {url, pid: child.pid!, project, owned: true, close};
          }
        }
      }
      await new Promise(done => setTimeout(done, 200));
    }
    throw new Error('Project server startup timed out or was cancelled');
  } catch (error) {
    await close();
    // The server's own last lines usually say why it stopped; they go to the run log, not the screen.
    throw error instanceof Error && output ? Object.assign(error, {kind: 'project_server', detail: output}) : error;
  }
}
