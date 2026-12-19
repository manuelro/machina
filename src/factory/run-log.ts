import {execFile, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {readdir, readFile, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const machina = fileURLToPath(new URL('../../', import.meta.url));
export const RUN_LOG = 'events.jsonl';
const MESSAGE = 2000; const DETAIL = 4000;
/** Past this size only errors and the final event are still written. */
const LOG_LIMIT = 1_000_000;

const secretNames = /KEY|TOKEN|SECRET|PASSWORD|AUTH/i;
/** Removes credentials before anything is saved. Raw provider output stays in the call folder. */
export function redact(text: string, env: NodeJS.ProcessEnv = process.env): string {
  const values = Object.entries(env).flatMap(([name, value]) => secretNames.test(name) && value && value.length >= 8 ? [value] : []);
  let safe = text;
  for (const value of values.sort((a, b) => b.length - a.length)) safe = safe.split(value).join('[redacted]');
  return safe
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)/g, '[redacted]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1[redacted]');
}
function clean(value: unknown): unknown {
  if (typeof value === 'string') return redact(value).slice(0, DETAIL);
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)]));
  return value;
}

/** When a process started, so that a reused process ID is not mistaken for the same process. */
export function processStart(pid: number): string | undefined {
  try {return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {encoding: 'utf8', timeout: 2000, env: {LC_ALL: 'C'}, stdio: ['ignore', 'pipe', 'ignore']}).trim() || undefined;}
  catch {return undefined;}
}

export type CodeIdentity = {commit: string; code: string};
let identity: Promise<CodeIdentity> | undefined;
/** Which Machina code is running. The hash covers uncommitted edits and needs no Git. */
export function codeIdentity(): Promise<CodeIdentity> {
  return identity ??= (async () => {
    const hash = createHash('sha256');
    const add = async (path: string): Promise<void> => {
      for (const entry of (await readdir(join(machina, path), {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
        const child = join(path, entry.name);
        if (entry.isDirectory()) {if (entry.name !== '__pycache__') await add(child);}
        else if (entry.isFile()) hash.update(child).update(await readFile(join(machina, child)));
      }
    };
    let code = 'unknown'; let commit = 'unknown';
    try {for (const path of ['src', 'prompts', 'python/machina_runtime']) await add(path); code = hash.digest('hex').slice(0, 16);} catch { /* Identity is a diagnostic aid, never a requirement. */ }
    try {
      const git = async (...args: string[]) => (await exec('git', ['-C', machina, ...args], {timeout: 3000})).stdout.trim();
      // A copy without its own repository must not report its parent's commit.
      if (await realpath(await git('rev-parse', '--show-toplevel')) === await realpath(machina)) commit = await git('rev-parse', '--verify', 'HEAD');
    } catch { /* Not a Git checkout, or no commit yet. */ }
    return {commit, code};
  })();
}

export type LogEvent = {t: string; seq: number; type: string; step?: string; round?: number; [field: string]: unknown};
export type LoggedError = {kind: string; message: string; stack?: string; cause?: string; detail?: string};
/** An error may carry output that explains it, such as a server's last lines, in `detail`. */
export function describeError(error: unknown): LoggedError {
  if (!(error instanceof Error)) return {kind: 'unknown', message: redact(String(error)).slice(0, MESSAGE)};
  const {kind, code, detail, cause} = error as Error & {kind?: unknown; code?: unknown; detail?: unknown};
  return {kind: typeof kind === 'string' ? kind : typeof code === 'string' ? code : error.name, message: redact(error.message).slice(0, MESSAGE),
    ...(error.stack ? {stack: redact(error.stack).slice(0, DETAIL)} : {}),
    ...(cause ? {cause: redact(cause instanceof Error ? cause.message : String(cause)).slice(0, MESSAGE)} : {}),
    ...(typeof detail === 'string' && detail ? {detail: redact(detail).slice(-DETAIL)} : {})};
}

export type RunLog = {
  file: string;
  /** Where later events belong, until it is set again. */
  at: (step: string, round: number) => void;
  event: (type: string, fields?: Record<string, unknown>) => void;
  error: (error: unknown, fields?: Record<string, unknown>) => void;
  end: (status: string, reason: string) => void;
};
/** Appends each event as it happens, so a crash loses at most the last line. Never throws: logging must not change a run. */
export function openRunLog(directory: string, header: Record<string, unknown>, onFailure: (message: string) => void = () => {}): RunLog {
  const file = join(directory, RUN_LOG); const hash = createHash('sha256');
  let seq = 0; let size = 0; let step: string | undefined; let round: number | undefined;
  let failed = false; let truncated = false; let ended = false;
  const write = (type: string, fields: Record<string, unknown>, required = false) => {
    if (failed || ended) return;
    try {
      if (size > LOG_LIMIT && !required) {if (truncated) return; truncated = true; type = 'truncated'; fields = {limit: LOG_LIMIT};}
      const line = JSON.stringify({t: new Date().toISOString(), seq: ++seq, type, ...(step ? {step} : {}), ...(round === undefined ? {} : {round}), ...clean(fields) as object}) + '\n';
      if (seq === 1) writeFileSync(file, line, {mode: 0o600, flag: 'wx'}); else appendFileSync(file, line);
      hash.update(line); size += Buffer.byteLength(line);
    } catch (error) {failed = true; onFailure(`Run log unavailable: ${error instanceof Error ? error.message : 'write failed'}`);}
  };
  write('run', {...header, pid: process.pid, started: processStart(process.pid) ?? null});
  return {
    file, at(nextStep, nextRound) {step = nextStep; round = nextRound;},
    event: (type, fields = {}) => write(type, fields),
    error: (error, fields = {}) => write('error', {...fields, ...describeError(error)}, true),
    end(status, reason) {
      // The Builder runs with the operator's privileges, so an edited log is possible and must be visible.
      let intact = false; try {intact = createHash('sha256').update(readFileSync(file)).digest('hex') === hash.copy().digest('hex');} catch { /* reported as not intact */ }
      write('end', {status, reason, intact}, true); ended = true;
    },
  };
}

/** A crash can leave a partial last line; every complete line is still evidence. */
export function parseRunLog(text: string): LogEvent[] {
  return text.split('\n').flatMap(line => {
    if (!line) return [];
    try {const event = JSON.parse(line); return event && typeof event.type === 'string' && typeof event.seq === 'number' ? [event as LogEvent] : [];} catch {return [];}
  });
}
/** True while the process that wrote this log is still running. */
export function isLive(events: LogEvent[], started = processStart): boolean {
  const [first] = events;
  if (!first || events.some(event => event.type === 'end') || typeof first.pid !== 'number') return false;
  const now = started(first.pid);
  return now !== undefined && now === first.started;
}
export async function liveRuns(base: string): Promise<string[]> {
  const live: string[] = [];
  for (const entry of await readdir(base, {withFileTypes: true}).catch(() => [])) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && isLive(parseRunLog(await readFile(join(base, entry.name, RUN_LOG), 'utf8').catch(() => '')))) live.push(join(base, entry.name));
  }
  return live;
}
export type UnfinishedRun = {directory: string; events: LogEvent[]};
/** Runs that stopped without a final event and whose process is gone. Folders without a log predate it and are ignored. */
export async function unfinishedRuns(base: string): Promise<UnfinishedRun[]> {
  const result: UnfinishedRun[] = [];
  for (const entry of await readdir(base, {withFileTypes: true}).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const directory = join(base, entry.name);
    const text = await readFile(join(directory, RUN_LOG), 'utf8').catch(() => undefined);
    if (text === undefined) continue;
    const events = parseRunLog(text);
    if (events[0]?.type === 'run' && !events.some(event => event.type === 'end') && !isLive(events)) result.push({directory, events});
  }
  return result;
}
