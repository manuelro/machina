import type {FactoryCheck, RequiredCheck} from './evidence.js';
import {spawn} from 'node:child_process';
import {mkdir, readdir, lstat, copyFile, chmod, writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {groupAlive, signalGroup} from '../runtime/bridge.js';

import {omitSourceEntry} from './source-files.js';
export async function snapshot(from: string, to: string): Promise<void> {
  const root = await lstat(from);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new Error('Unsupported source directory');
  // A snapshot/check destination must be fresh, never an existing linked path.
  await mkdir(to);
  for (const name of await readdir(from)) {
    if (omitSourceEntry(name)) continue;
    const source = join(from, name); const info = await lstat(source);
    if (omitSourceEntry(name, info.isDirectory())) continue;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error(`Unsupported source entry: ${name}`);
    if (info.isDirectory()) await snapshot(source, join(to, name));
    else {await copyFile(source, join(to, name)); await chmod(join(to, name), info.mode & 0o777);}
  }
}
export type CommandResult = {command: string[]; exit_code: number | null; timed_out: boolean; log: string};
export async function checkedCommand(command: string[], cwd: string, log: string, timeout: number, signal: AbortSignal, /** Added last; `undefined` removes a variable. */ extra: Record<string, string | undefined> = {}): Promise<CommandResult> {
  signal.throwIfAborted();
  // Do not deliberately forward model credential environment variables to builds.
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));
  const child = spawn(command[0], command.slice(1), {cwd, env: {...env, CI: '1', ...extra}, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
  let output = ''; let timedOut = false; let force: NodeJS.Timeout | undefined;
  const collect = (chunk: Buffer) => {output = (output + chunk.toString()).slice(-50_000);};
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  const stop = () => {
    if (!child.pid || force) return;
    signalGroup(child.pid, 'SIGTERM');
    force = setTimeout(() => {if (child.pid) signalGroup(child.pid, 'SIGKILL');}, 1000);
  };
  signal.addEventListener('abort', stop, {once: true});
  if (signal.aborted) stop();
  const timer = setTimeout(() => {timedOut = true; stop();}, Math.max(1, timeout * 1000));
  let spawnError: Error | undefined;
  const code = await new Promise<number | null>(done => {
    child.once('error', error => {spawnError = error;}); child.once('close', done);
  });
  clearTimeout(timer); if (force) clearTimeout(force); signal.removeEventListener('abort', stop);
  if (child.pid && groupAlive(child.pid)) {
    signalGroup(child.pid, 'SIGKILL');
    const deadline = Date.now()+1500;
    while (groupAlive(child.pid) && Date.now() < deadline) await new Promise(done => setTimeout(done, 25));
    if (groupAlive(child.pid)) throw new Error('Build cleanup failed: tracked process group remains alive');
  }
  await writeFile(log, output);
  if (spawnError) throw new Error(`Cannot launch ${command[0]}`);
  signal.throwIfAborted();
  return {command, exit_code: code, timed_out: timedOut, log};
}
export async function checkBuild(workspace: string, run: string, seconds: number, signal: AbortSignal, cycle = 1, required: RequiredCheck[] = []) {
  const source = join(run, `source-${cycle}`); const check = join(run, `check-${cycle}`);
  await snapshot(workspace, source); await snapshot(source, check);
  const commands: CommandResult[] = [];
  const checks: FactoryCheck[] = [];
  const result = {passed: false, buildPassed: false, checks, reason: '', snapshot: source, directory: check, dist: null as string | null, commands};
  const started = Date.now();
  let manifest: {scripts?: Record<string, unknown>};
  try {
    manifest = JSON.parse(await readFile(join(check, 'package.json'), 'utf8'));
    await lstat(join(check, 'package-lock.json'));
    if (typeof manifest.scripts?.build !== 'string') throw new Error('Missing npm run build contract');
  } catch {result.reason = 'Missing/invalid package.json, package-lock.json or build script'; checks.push({kind: 'build', passed: false, command: ['npm', 'run', 'build'], log: null, reason: result.reason}); return result;}
  for (const command of [['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], ['npm', 'run', 'build']]) {
    const remaining = seconds-(Date.now()-started)/1000;
    if (remaining <= 0) {result.reason = 'Install/build timeout'; return result;}
    const observed = await checkedCommand(command, check, join(run, `check-${cycle}-${commands.length+1}.log`), remaining, signal);
    commands.push(observed);
    if (observed.timed_out || observed.exit_code !== 0) {
      result.reason = observed.timed_out ? 'Install/build timeout' : 'App install/build command failed';
      checks.push({kind: 'build', passed: false, command, log: observed.log, reason: result.reason, output: (await readFile(observed.log, 'utf8')).slice(-6000)}); return result;
    }
  }
  try {
    const dist = join(check, 'dist'); const info = await lstat(dist);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Missing dist');
    const entry = await lstat(join(dist, 'index.html'));
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Missing static entry point');
    result.dist = dist; result.buildPassed = true; result.reason = 'Factory-observed install and build passed';
  } catch {result.reason = 'Build did not emit a static dist/index.html entry point';}
  checks.push({kind: 'build', passed: result.buildPassed, command: ['npm', 'run', 'build'], log: commands.at(-1)?.log ?? null, reason: result.reason});
  if (!result.buildPassed) return result;
  for (const [kind, script] of [['typecheck', 'typecheck'], ['test', 'test:factory']] as const) {
    const present = typeof manifest.scripts?.[script] === 'string' && String(manifest.scripts[script]).trim().length > 0;
    if (!present && !(kind === 'test' && required.includes('test'))) continue;
    if (!present) {
      checks.push({kind, passed: false, command: ['npm', 'run', script], log: null, reason: `Required npm run ${script} script is missing`});
      continue;
    }
    const remaining = seconds - (Date.now() - started) / 1000;
    if (remaining <= 0) {checks.push({kind, passed: false, command: ['npm', 'run', script], log: null, reason: 'Factory check time budget exhausted'}); break;}
    const observed = await checkedCommand(['npm', 'run', script], check, join(run, `check-${cycle}-${script.replace(':', '-')}.log`), remaining, signal);
    commands.push(observed);
    checks.push({kind, passed: observed.exit_code === 0 && !observed.timed_out, command: observed.command, log: observed.log,
      output: (await readFile(observed.log, 'utf8')).slice(-6000),
      reason: observed.timed_out ? `${script} timed out` : observed.exit_code === 0 ? `${script} passed` : `${script} failed`});
  }
  result.passed = checks.every(check => check.passed);
  if (!result.passed) result.reason = checks.filter(check => !check.passed).map(check => check.reason).join('; ');
  return result;
}

