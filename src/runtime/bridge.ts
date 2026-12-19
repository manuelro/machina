import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {z} from 'zod/v4';

export const AgentRequest = z.object({
  version: z.literal(1), runtime: z.enum(['claude', 'codex']),
  role: z.enum(['specifier', 'builder']), prompt: z.string().min(1),
  schema: z.record(z.string(), z.unknown()), workspace: z.string().min(1), artifacts: z.string().min(1),
  images: z.array(z.string().min(1)).max(6).optional(),
  /** The whole call, whoever is working. */
  timeout_seconds: z.number().finite().positive().max(2700),
  /** Only the model's own time: this clock stops while a command runs. */
  model_seconds: z.number().finite().positive().max(600).optional(),
  /** Any one command. */
  command_seconds: z.number().finite().positive().max(600).optional(),
  max_cost_usd: z.number().finite().positive().optional(),
  artifact_limit_bytes: z.number().int().min(65536).max(2 * 1024 * 1024).optional(),
}).strict();
export type AgentRequest = z.infer<typeof AgentRequest>;
const ProcessEvent = z.object({version: z.literal(1), type: z.literal('process'),
  state: z.enum(['started', 'exited']), pid: z.number().int().positive()}).strict();
const ProgressEvent = z.object({version: z.literal(1), type: z.literal('progress'), stage: z.string()}).strict();
/** A command started while none was running, or the last running one ended. */
const ActivityEvent = z.object({version: z.literal(1), type: z.literal('activity'), busy: z.boolean()}).strict();
/** How much of the account's own limits is used, from 0 to 1. Only Claude reports it. `resets_at` is in seconds. */
export const AccountWindows = z.array(z.object({name: z.enum(['session', 'week']), used: z.number().nonnegative(), resets_at: z.number().nonnegative()}));
export type AccountWindows = z.infer<typeof AccountWindows>;
const AccountEvent = z.object({version: z.literal(1), type: z.literal('account'), windows: AccountWindows}).strict();
const Result = z.object({
  version: z.literal(1), type: z.literal('result'),
  status: z.enum(['ok', 'blocked', 'error', 'timeout', 'interrupted', 'limit_reached']),
  exit_code: z.number().int().nullable(), reply: z.unknown(),
  success_terminator: z.enum(['result', 'turn.completed']).nullable(),
  reported_cost_usd: z.number().finite().nonnegative().nullable(),
  usage: z.record(z.string(), z.unknown()), reason: z.string().nullable(), artifacts: z.string(),
  elapsed_seconds: z.number().finite().nonnegative(),
  command_seconds: z.number().finite().nonnegative().nullable().optional(),
  model: z.string().nullable().optional(),
}).strict();
const Probe = z.object({version: z.literal(1), type: z.literal('probe'),
  runtime: z.enum(['claude', 'codex']), executable: z.string().nullable(), version_string: z.string().nullable(),
  authenticated: z.boolean(), blockers: z.array(z.string()), live_call_verified: z.boolean(),
}).strict();
const BridgeError = z.object({version: z.literal(1), type: z.literal('bridge_error'), reason: z.string()}).strict();
const Event = z.discriminatedUnion('type', [ProcessEvent, ProgressEvent, ActivityEvent, AccountEvent, Result, Probe, BridgeError]);
export type RuntimeResult = z.infer<typeof Result>;
export type RuntimeProbe = z.infer<typeof Probe>;
export type BridgeEvent = z.infer<typeof Event>;
export interface BridgeOptions {
  python?: string;
  signal?: AbortSignal;
  onEvent?: (event: BridgeEvent) => void;
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export function groupAlive(pid: number): boolean {
  try {process.kill(-pid, 0); return true;}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      const snapshot = execFileSync('/bin/ps', ['-axo', 'pgid=,stat='], {encoding: 'utf8', timeout: 2000});
      return snapshot.split('\n').some(line => {
        const [group, state] = line.trim().split(/\s+/);
        return group === String(pid) && state && !state.startsWith('Z');
      });
    }
    throw error;
  }
}
export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {process.kill(-pid, signal);}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    if ((error as NodeJS.ErrnoException).code === 'EPERM' && !groupAlive(pid)) return;
    throw error;
  }
}

async function exchange(request: unknown, timeoutMs: number, options: BridgeOptions): Promise<BridgeEvent> {
  options.signal?.throwIfAborted();
  // Use stored account login; do not let an inherited per-call API key silently
  // replace that account. Never inspect or log the credential values.
  const externalAuth = new Set(['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']);
  const environment = Object.fromEntries(Object.keys(process.env).filter(key => !externalAuth.has(key)).map(key => [key, process.env[key]]));
  const child = spawn(options.python ?? process.env.MACHINA_PYTHON ?? resolve(root, '.venv/bin/python'),
    ['-m', 'machina_runtime'], {
      cwd: root, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {...environment, PYTHONPATH: resolve(root, 'python'), PYTHONUNBUFFERED: '1'},
    });
  let owned: number | undefined;
  let buffer = '';
  let stderr = '';
  let terminal: BridgeEvent | undefined;
  // Stderr may contain account details: it is never part of the message, only of `detail`, which the run log redacts.
  const explained = (error: Error) => stderr ? Object.assign(error, {detail: stderr}) : error;
  let failure: Error | undefined;
  let stopTimer: NodeJS.Timeout | undefined;
  const ownedGroups = new Set<number>();
  if (child.pid) ownedGroups.add(child.pid);
  const fail = (error: Error) => {
    failure ??= error;
    if (stopTimer) return;
    if (child.pid) signalGroup(child.pid, 'SIGTERM');
    // A stuck/crashed bridge may be unable to clean up its separate runtime group.
    stopTimer = setTimeout(() => {
      for (const pid of ownedGroups) signalGroup(pid, 'SIGKILL');
    }, 2500);
  };
  const abort = () => fail(new Error('Runtime bridge cancelled'));
  options.signal?.addEventListener('abort', abort, {once: true});
  if (options.signal?.aborted) abort();
  const watchdog = setTimeout(() => fail(new Error('Runtime bridge timed out')), timeoutMs);
  const consume = (line: string) => {
    if (!line.trim()) return;
    if (terminal) throw new Error('Bridge emitted data after its terminal event');
    const event = Event.parse(JSON.parse(line));
    if (event.type === 'process') {
      if (event.state === 'started') {
        if (owned) throw new Error('Bridge started overlapping runtime processes');
        owned = event.pid;
        ownedGroups.add(event.pid);
      } else {
        if (owned !== event.pid) throw new Error('Bridge released an unowned runtime process');
        // Retain the group until liveness has been independently checked on close.
        owned = undefined;
      }
    }
    if (event.type === 'result' || event.type === 'probe' || event.type === 'bridge_error') terminal = event;
    options.onEvent?.(event);
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    try {
      buffer += chunk;
      // Prompts and raw logs are artifacts, never unbounded bridge envelopes.
      if (buffer.length > 2_000_000) throw new Error('Bridge protocol buffer limit exceeded');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1); consume(line);
      }
    } catch (error) {fail(error instanceof Error ? error : new Error('Malformed bridge protocol'));}
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {stderr = (stderr + chunk).slice(-4000);});
  child.stdin.on('error', () => fail(new Error('Bridge stdin closed unexpectedly')));
  const closed = new Promise<number | null>((done) => {
    child.once('error', () => {failure ??= new Error('Cannot start Python bridge; check Python setup');});
    child.once('close', code => done(code));
  });
  child.stdin.end(JSON.stringify(request));
  const code = await closed;
  clearTimeout(watchdog);
  if (stopTimer) clearTimeout(stopTimer);
  options.signal?.removeEventListener('abort', abort);
  if (buffer.trim()) failure ??= new Error('Bridge ended with an incomplete JSONL event');
  // Always reclaim remaining groups, including after a seemingly successful result.
  const survivors = [...ownedGroups].filter(groupAlive);
  for (const pid of survivors) signalGroup(pid, 'SIGTERM');
  const deadline = Date.now() + 2500;
  while (survivors.some(groupAlive) && Date.now() < deadline) await delay(25);
  for (const pid of survivors.filter(groupAlive)) signalGroup(pid, 'SIGKILL');
  const killDeadline = Date.now() + 1000;
  while (survivors.some(groupAlive) && Date.now() < killDeadline) await delay(25);
  if (survivors.some(groupAlive)) throw new Error('Cleanup failed: a tracked process group remains alive');
  if (survivors.length || owned) failure ??= new Error('Bridge exited before releasing its runtime process group');
  if (failure) throw explained(failure);
  if (code !== 0 || !terminal || terminal.type === 'bridge_error') {
    throw explained(new Error('Python bridge failed or omitted its terminal result'));
  }
  return terminal;
}

export async function runAgent(request: AgentRequest, options: BridgeOptions = {}): Promise<RuntimeResult> {
  const parsed = AgentRequest.parse(request);
  const event = await exchange(parsed, parsed.timeout_seconds * 1000 + 30_000, options);
  if (event.type !== 'result') throw new Error('Expected a runtime result');
  if (event.status === 'ok' && (event.exit_code !== 0 || event.success_terminator !==
      (parsed.runtime === 'claude' ? 'result' : 'turn.completed'))) {
    throw new Error('Successful result lacks runtime success evidence');
  }
  return event;
}

export async function probeRuntime(runtime: 'claude' | 'codex', options: BridgeOptions = {}): Promise<RuntimeProbe> {
  const event = await exchange({version: 1, operation: 'probe', runtime}, 25_000, options);
  if (event.type !== 'probe' || event.runtime !== runtime) throw new Error('Expected matching runtime probe');
  return event;
}

export function accountingNotice(result: RuntimeResult): string | null {
  return result.reported_cost_usd === null ? 'Dollar cost is unknown; call and time limits remain active. No dollar ceiling can be established.' : null;
}
