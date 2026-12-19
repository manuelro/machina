import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {loadSettings, runsDirectory, type Settings} from '../factory/settings.js';
import {loadPrompts} from '../factory/prompts.js';
import {replaysDirectory} from '../factory/replay.js';
import {requireDiskSpace} from '../factory/storage.js';
import {probeRuntime} from '../runtime/bridge.js';

export type Check = {name: string; state: 'checking' | 'ready' | 'blocked'; detail: string};
export type Runtime = Settings['runtime'];
export type Readiness = {ready: boolean; checks: Check[]; settings?: Settings; runtime?: Runtime};
// Node validation adapted from thesis-cli/src/core/preflight.ts.
export function nodeSupported(version = process.versions.node): boolean {
  const [major, minor] = version.split('.').map(Number);
  return major === 24 && minor >= 24;
}
type OnCheck = (check: Check) => void;
function recorder(signal: AbortSignal, onCheck: OnCheck) {
  const checks: Check[] = [];
  return {checks, check: async (name: string, fn: () => Promise<string>) => {
    signal.throwIfAborted(); onCheck({name, state: 'checking', detail: ''});
    let value: Check;
    try {value = {name, state: 'ready', detail: await fn()};}
    catch (error) {signal.throwIfAborted(); value = {name, state: 'blocked', detail: error instanceof Error ? error.message : 'Check failed'};}
    checks.push(value); onCheck(value);
  }};
}
async function nodeAndNpm(signal: AbortSignal): Promise<string> {
  if (!nodeSupported()) throw new Error('Use Node >=24.24.0 <25. Run nvm use after normal Node setup.');
  const npm = await new Promise<string>((done, reject) => {
    execFile('npm', ['--version'], {timeout: 5000, signal}, (error, stdout) => error ? reject(new Error('npm is unavailable on PATH')) : done(stdout.trim()));
  });
  return `Node ${process.versions.node} · npm ${npm}`;
}
async function writableRuns(): Promise<string> {
  const base = runsDirectory(); await mkdir(base, {recursive: true});
  const temporary = await mkdtemp(join(base, '.readiness-')); await rm(temporary, {recursive: true});
  return base;
}

/** The demo needs no settings.yml, Python, agent CLI or login. */
export async function checkDemoReadiness(signal: AbortSignal, onCheck: OnCheck = () => {}): Promise<Readiness> {
  const {checks, check} = recorder(signal, onCheck);
  await check('Node/npm', () => nodeAndNpm(signal));
  await check('Prompts', async () => {await loadPrompts(); return 'templates ready';});
  await check('Runs location', writableRuns);
  return {ready: checks.every(c => c.state === 'ready'), checks};
}

// `selected` overrides settings.yml for this session without rewriting the file;
// readiness probes only the selected runtime, never silently switching accounts.
export async function checkReadiness(signal: AbortSignal, onCheck: OnCheck = () => {}, selected?: Runtime): Promise<Readiness> {
  const {checks, check} = recorder(signal, onCheck);
  let settings: Settings | undefined;
  let runtime: Runtime | undefined;
  await check('Configuration', async () => {
    try {settings = await loadSettings();} catch {throw new Error('Fix settings.yml: runtime must be claude or codex, with positive finite limits; time, round and chat limits must stay within their supported bounds.');}
    await loadPrompts();
    runtime = selected ?? settings.runtime;
    return `settings.yml${selected && selected !== settings.runtime ? ` · ${runtime} chosen for this session` : ''}`;
  });
  await check('Node/npm', () => nodeAndNpm(signal));
  await check('Python/runtime/account', async () => {
    if (!runtime) throw new Error('Fix configuration before checking the selected runtime.');
    let probe;
    try {probe = await probeRuntime(runtime, {signal});}
    catch {signal.throwIfAborted(); throw new Error('Check Python setup: python3 -m venv .venv; .venv/bin/python -m pip install -r requirements.txt');}
    if (probe.blockers.length) throw new Error(probe.blockers.join(' '));
    return `${String(probe.version_string).replace(/ \(.*\)$/, '')} · logged in`;
  });
  await check('Runs location', async () => {const base = await writableRuns(); await requireDiskSpace({settings: settings?.storage, replays: replaysDirectory()}); return base;});
  return {ready: checks.every(c => c.state === 'ready'), checks, settings, runtime};
}
