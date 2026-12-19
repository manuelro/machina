import {copyFile, mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parse, stringify} from 'yaml';
import {createApp, resumeApp, type AgentFn, type BrowserCapture, type FactoryEvent, type FinalStatus, type ReplayMarker, type RunReport} from './controller.js';
import {runAgent, type RuntimeResult} from '../runtime/bridge.js';
import {Settings} from './settings.js';
import {readRunFile, runFileNames} from './run-files.js';
import {listSavedRuns, loadSavedRun} from './saved-run.js';
import {discoverProjectServer, type ProjectServer} from './project-server.js';
import {openBrowserSession, type BrowserSession, type OpenBrowser} from './browser.js';
import {readTokens} from './usage.js';
import type {PromptSet} from './prompts.js';

/**
 * Offline replay reruns the current controller against a saved external-project run.
 * Each model call is answered with the recorded reply when its role and exact prompt
 * match the recorded call at the same position; the first call that differs stops the
 * replay. Nothing is written to `runs/`, and no call reaches a model unless the
 * operator confirms continuing live, which never includes a Builder call.
 */
export const replaysDirectory = () => resolve(fileURLToPath(new URL('../../replays/', import.meta.url)));

export type RecordedCall = {call: number; role: 'specifier' | 'builder'; purpose: string; round?: number; prompt: string; promptFile: string; reply?: RuntimeResult};
export type Recording = {
  directory: string; report: RunReport; request: string; settings: Settings; project: string;
  initialContext: string; previousContract?: string; calls: RecordedCall[];
  /** The run this one resumed; replay resumes it too, so the reused contract is the same. */
  resumedFrom?: string;
};
export type ReplayableRun = {directory: string; name: string; request: string; status: FinalStatus; reason: string; project: string; calls: number; modified: number};

export type ReplayStop = {
  call: number; purpose: string; cause: string;
  /** Set when the stop came from a browser capture rather than a model call. */
  capture?: number;
  recordedChars?: number; currentChars?: number;
  line?: number; recordedLine?: string; currentLine?: string;
  recordedPrompt?: string; currentPrompt?: string;
  changedFiles?: string[];
  /** False for stops that continuing live cannot get past, such as a Builder call. */
  liveAllowed: boolean;
};
export class ReplayStopped extends Error {
  constructor(readonly stop: ReplayStop) {
    super(`Offline replay stopped at ${stop.capture ? `browser capture ${stop.capture}` : `call ${stop.call} (${stop.purpose})`}: ${stop.cause}`);
    this.name = 'ReplayStopped';
  }
}
export type ReplayRow = {
  call: number; role: 'specifier' | 'builder'; purpose: string;
  recordedChars: number | null; currentChars: number;
  status: 'same' | 'differs' | 'live' | 'stopped';
  tokens: ReturnType<typeof readTokens>; cost_usd: number | null;
};
export type LiveRequest = {call: number; purpose: string; chars: number; cause: string; allowance_usd: number; spent_usd: number};
export type ReplayOutcome = {
  source: string; report: RunReport; recorded: {status: FinalStatus; reason: string};
  rows: ReplayRow[]; stop?: ReplayStop; unused: {call: number; purpose: string}[]; liveFrom?: number; summary: string;
};
export type ReplayOptions = {
  emit?: (event: FactoryEvent) => void;
  /** Asked at the first difference; yes continues with real Specifier calls from there. */
  confirmLive?: (request: LiveRequest) => Promise<boolean>;
  signal?: AbortSignal;
  /** Where replay runs are created. Default `<repo>/replays`. */
  directory?: string;
  liveAgent?: AgentFn; liveServer?: typeof discoverProjectServer; liveBrowser?: OpenBrowser;
  /** Templates to render with instead of `prompts/`, as `createApp` accepts. */
  prompts?: PromptSet;
};
type Session = {live: boolean; liveFrom?: number; calls: number; captures: number; rows: ReplayRow[]; stop?: ReplayStop};

/** Calls whose prompts include source read from the project during the run; every other prompt is built from recorded inputs. */
const projectReading = new Set(['review', 'review_correction', 'review_context', 'review_browser', 'browser_plan']);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const exists = async (path: string) => Boolean(await stat(path).catch(() => undefined));
const clip = (line: string) => line.length > 240 ? line.slice(0, 240) + '…' : line;

function refuse(reason: string): never {throw new Error(`This run can't be replayed: ${reason}`);}

/** Saved external-project runs that can still be replayed, newest first. Reads no prompts. */
export async function listReplayableRuns(): Promise<ReplayableRun[]> {
  const result: ReplayableRun[] = [];
  for (const entry of await listSavedRuns()) {
    try {
      const report = await loadSavedRun(entry.file);
      if (report.demo || !report.externalProject || !await exists(report.externalProject)) continue;
      const messages = await readRunFile(report.runDirectory, 'messages.jsonl');
      const calls = messages.split('\n').filter(line => line.includes('"sender":"controller"')).length;
      if (!calls) continue;
      const saved = parse(await readFile(join(report.runDirectory, 'request.yml'), 'utf8'));
      const request = typeof saved?.request === 'string' ? saved.request : '';
      result.push({directory: report.runDirectory, name: basename(report.runDirectory), request: request.split('\n')[0], status: report.status, reason: report.reason, project: report.externalProject, calls, modified: entry.modified});
    } catch { /* Malformed or partial runs are not offered. */ }
  }
  return result;
}

/** Everything a replay needs from a saved run; refuses runs it can't replay, with the reason. */
export async function loadRecording(runDirectory: string): Promise<Recording> {
  const directory = resolve(runDirectory);
  let report: RunReport;
  try {report = await loadSavedRun(directory);} catch {refuse('its report.yml is missing or invalid.');}
  if (report.demo || !report.externalProject) refuse('it is a generated-app run. Its Builder edits a per-run workspace copy that is not saved round by round.');
  if (!await exists(report.externalProject)) refuse(`its project directory no longer exists: ${report.externalProject}`);
  let messages: string;
  try {messages = await readRunFile(directory, 'messages.jsonl');} catch {refuse('it has no messages.jsonl.');}
  const saved = parse(await readFile(join(directory, 'request.yml'), 'utf8').catch(() => refuse('it has no request.yml.')));
  if (typeof saved?.request !== 'string') refuse('its request.yml has no request.');
  const settings = Settings.safeParse(parse(await readFile(join(directory, 'settings.yml'), 'utf8').catch(() => refuse('it has no settings.yml.'))));
  if (!settings.success) refuse('its settings.yml is not valid for the current settings format.');
  const optional = (name: string) => readRunFile(directory, name).catch(() => undefined);
  const initialContext = await optional('base-context.txt') ?? '';
  const previousContract = await optional('previous-contract.txt');

  const replies = new Map<string, RuntimeResult>();
  const outgoing: {id: string; recipient: 'specifier' | 'builder'; purpose: string; round?: number; prompt: string}[] = [];
  for (const line of messages.split('\n').filter(Boolean)) {
    const message = JSON.parse(line);
    if (message.sender === 'controller') outgoing.push(message);
    else if (typeof message.id === 'string' && message.id.endsWith('-reply')) replies.set(message.id.slice(0, -'-reply'.length), message.reply);
  }
  const calls: RecordedCall[] = [];
  for (const [index, message] of outgoing.entries()) {
    // Prompt paths are absolute; the run folder may have moved since, so read them from it.
    const promptFile = join(directory, basename(message.prompt));
    const prompt = await readRunFile(directory, basename(message.prompt)).catch(() => refuse(`the prompt for ${message.id} is missing.`));
    calls.push({call: index + 1, role: message.recipient, purpose: message.purpose, ...(typeof message.round === 'number' ? {round: message.round} : {}), prompt, promptFile, reply: replies.get(message.id)});
  }
  if (report.resumedFrom && !await exists(join(report.resumedFrom, 'report.yml'))) refuse(`the run it resumed is no longer available: ${report.resumedFrom}`);
  return {directory, report, request: saved.request, settings: settings.data, project: report.externalProject, initialContext,
    ...(previousContract !== undefined ? {previousContract} : {}), calls, ...(report.resumedFrom ? {resumedFrom: report.resumedFrom} : {})};
}

function firstDifference(recorded: string, current: string): {line: number; recordedLine: string; currentLine: string} {
  const a = recorded.split('\n'); const b = current.split('\n');
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index++;
  return {line: index + 1, recordedLine: clip(a[index] ?? '(end of prompt)'), currentLine: clip(b[index] ?? '(end of prompt)')};
}

/** Why a prompt differs: the project's files changed, or Machina built a different prompt from the same files. */
async function differenceCause(recording: Recording, recorded: RecordedCall): Promise<{cause: string; changedFiles?: string[]}> {
  if (!projectReading.has(recorded.purpose) || recorded.round === 0) return {cause: "Machina's input changed"};
  if (recorded.round === undefined) return {cause: 'cause not recorded'};
  const bundles = (await runFileNames(recording.directory)).filter(name => new RegExp(`^bundle-${recorded.round}(-context(-\\d+)?)?\\.yml$`).test(name)); // every retrieval of the round
  const entries: {path: string; sha256?: string}[] = [];
  for (const name of bundles) {
    const text = await readRunFile(recording.directory, name).catch(() => undefined);
    if (text) entries.push(...(parse(text)?.included ?? []));
  }
  if (!entries.length) return {cause: "Machina's input changed"};
  if (entries.some(entry => !entry.sha256)) return {cause: 'cause not recorded'};
  const changed: string[] = [];
  for (const entry of entries) {
    const current = await readFile(join(recording.project, entry.path), 'utf8').catch(() => undefined);
    if (current === undefined || sha256(current) !== entry.sha256) changed.push(entry.path);
  }
  const unique = [...new Set(changed)];
  return unique.length ? {cause: `project changed since recording: ${unique.join(', ')}`, changedFiles: unique} : {cause: "Machina's input changed"};
}

async function lastMessage(run: string): Promise<{purpose: string}> {
  const lines = (await readFile(join(run, 'messages.jsonl'), 'utf8').catch(() => '')).trim().split('\n');
  try {return {purpose: JSON.parse(lines.at(-1) ?? '{}').purpose ?? 'unknown'};} catch {return {purpose: 'unknown'};}
}

type Control = {
  recording: Recording; session: Session; marker: ReplayMarker; abort: AbortController;
  confirmLive: (request: LiveRequest) => Promise<boolean>;
  liveAgent: AgentFn; liveServer: typeof discoverProjectServer; liveBrowser: OpenBrowser;
};
const spent = (session: Session) => session.rows.reduce((total, row) => total + (row.cost_usd ?? 0), 0);

/** Continue live after confirmation, or end the replay at this stop. */
async function liveOrHalt(control: Control, stop: ReplayStop, chars: number): Promise<void> {
  const {session} = control;
  if (stop.liveAllowed && await control.confirmLive({call: stop.call, purpose: stop.purpose, chars, cause: stop.cause, allowance_usd: control.recording.settings.limits.allowance_usd, spent_usd: spent(session)})) {
    session.live = true; session.liveFrom = stop.call; control.marker.live_from = stop.call;
    return;
  }
  halt(control, stop);
}
function halt(control: Control, stop: ReplayStop): never {
  control.session.stop = stop;
  const error = new ReplayStopped(stop);
  // Aborting makes the controller end the run here, even where it would otherwise record a browser blocker.
  control.abort.abort(error);
  throw error;
}

/** An AgentFn that answers from the recording until the first difference. */
function replayAgent(control: Control): AgentFn {
  const {recording, session} = control;
  return async (request, options) => {
    const call = ++session.calls;
    const run = dirname(request.artifacts);
    const {purpose} = await lastMessage(run);
    const recorded = recording.calls[call - 1];
    const row: ReplayRow = {call, role: request.role, purpose, recordedChars: recorded?.prompt.length ?? null, currentChars: request.prompt.length, status: 'same',
      tokens: recorded?.reply ? readTokens(recorded.reply.usage, recording.settings.runtime) : null, cost_usd: recorded?.reply?.reported_cost_usd ?? null};
    session.rows.push(row);
    if (!session.live) {
      if (recorded && recorded.role === request.role && recorded.prompt === request.prompt && recorded.reply) return recorded.reply;
      row.status = 'differs';
      const currentPrompt = join(run, `replay-call-${call}-current.txt`);
      await writeFile(currentPrompt, request.prompt);
      const base = {call, purpose, currentChars: request.prompt.length, currentPrompt, liveAllowed: request.role !== 'builder'};
      let stop: ReplayStop;
      if (!recorded) stop = {...base, cause: 'the current code makes a call the recording does not have'};
      else if (recorded.role !== request.role) stop = {...base, recordedChars: recorded.prompt.length, recordedPrompt: recorded.promptFile, cause: `the current code calls the ${request.role} where the recording called the ${recorded.role} (${recorded.purpose})`};
      else if (recorded.prompt === request.prompt) stop = {...base, recordedChars: recorded.prompt.length, recordedPrompt: recorded.promptFile, cause: 'the recording has no reply for this call'};
      else stop = {...base, recordedChars: recorded.prompt.length, recordedPrompt: recorded.promptFile, ...firstDifference(recorded.prompt, request.prompt), ...await differenceCause(recording, recorded)};
      if (request.role === 'builder') stop.cause += '; the Builder is never called live from a replay, so use a normal run';
      await liveOrHalt(control, stop, request.prompt.length);
    }
    if (request.role === 'builder') {
      row.status = 'stopped';
      halt(control, {call, purpose, cause: 'the change reaches implementation; use a normal run', liveAllowed: false});
    }
    row.status = 'live';
    const reply = await control.liveAgent(request, options);
    row.tokens = readTokens(reply.usage, recording.settings.runtime); row.cost_usd = reply.reported_cost_usd;
    return reply;
  };
}

async function readCapture(recording: Recording, capture: number): Promise<BrowserCapture | undefined> {
  const text = await readRunFile(recording.directory, `browser-capture-${capture}.yml`).catch(() => undefined);
  return text === undefined ? undefined : parse(text);
}

/** Serves recorded browser captures in order; the real server and browser are used only once live. */
function recordedBrowser(control: Control): {server: typeof discoverProjectServer; browser: OpenBrowser} {
  const {recording, session} = control;
  let realServer: ProjectServer | undefined; let realBrowser: BrowserSession | undefined;
  const stopAt = async (capture: number, cause: string) => liveOrHalt(control, {call: session.calls + 1, purpose: 'browser capture', capture, cause, liveAllowed: true}, 0);
  const missing = 'recording predates per-capture browser records';
  const server: typeof discoverProjectServer = async (path, options) => {
    if (!session.live) {
      const capture = session.captures + 1;
      const recorded = await readCapture(recording, capture);
      if (!recorded) await stopAt(capture, missing);
      else if (!recorded.server) {session.captures = capture; throw new Error(recorded.error ?? 'Browser inspection could not complete');}
      else return {...recorded.server, close: async () => {}};
    }
    return realServer ??= await control.liveServer(path, options);
  };
  const browser: OpenBrowser = async (_server, artifacts) => ({
    run: async (plan, round, stage, signal, seconds, selectedPages) => {
      if (!session.live) {
        const capture = ++session.captures;
        const recorded = await readCapture(recording, capture);
        const current = JSON.parse(JSON.stringify({round, stage, plan, ...(selectedPages ? {selectedPages} : {})}));
        if (!recorded) await stopAt(capture, missing);
        else if (!isDeepStrictEqual(current, {round: recorded.round, stage: recorded.stage, plan: recorded.plan, ...(recorded.selectedPages ? {selectedPages: recorded.selectedPages} : {})})) await stopAt(capture, `browser plan differs from the recording at capture ${capture}`);
        else if (!recorded.records) throw new Error(recorded.error ?? 'Browser inspection could not complete');
        else {
          await mkdir(artifacts, {recursive: true});
          for (const record of recorded.records) {
            if (!record.artifact || !/^browser\/[A-Za-z0-9._-]+\.png$/.test(record.artifact)) continue;
            await copyFile(join(recording.directory, record.artifact), join(artifacts, basename(record.artifact))).catch(() => {});
          }
          return recorded.records;
        }
      }
      realServer ??= await control.liveServer(recording.project, {signal, seconds});
      realBrowser ??= await control.liveBrowser(realServer, artifacts);
      return realBrowser.run(plan, round, stage, signal, seconds, selectedPages);
    },
    close: async () => {
      try {await realBrowser?.close();} finally {await realServer?.close();}
    },
  });
  return {server, browser};
}

function describe(outcome: Omit<ReplayOutcome, 'summary'>): string {
  const {stop, rows, unused} = outcome;
  if (stop) return `Stopped at ${stop.capture ? `browser capture ${stop.capture}` : `call ${stop.call} (${stop.purpose})`}: ${stop.cause}`;
  if (outcome.liveFrom) return `Continued live from call ${outcome.liveFrom}`;
  const same = rows.filter(row => row.status === 'same').length;
  return `All ${same} calls matched the recording${unused.length ? `; ${unused.length} recorded calls were not made` : ''}`;
}

/** Rerun the current controller against a recorded run. Writes only to the replays directory. */
export async function replayRun(runDirectory: string, options: ReplayOptions = {}): Promise<ReplayOutcome> {
  const recording = await loadRecording(runDirectory);
  const session: Session = {live: false, calls: 0, captures: 0, rows: []};
  const marker: ReplayMarker = {from: recording.directory};
  const abort = new AbortController();
  const control: Control = {recording, session, marker, abort, confirmLive: options.confirmLive ?? (async () => false),
    liveAgent: options.liveAgent ?? runAgent, liveServer: options.liveServer ?? discoverProjectServer, liveBrowser: options.liveBrowser ?? openBrowserSession};
  const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal;
  const emit = options.emit ?? (() => {});
  const {server, browser} = recordedBrowser(control);
  const deps = {runsDirectory: options.directory ?? replaysDirectory(), replay: marker, externalProject: recording.project, initialContext: recording.initialContext,
    ...(recording.previousContract !== undefined ? {previousContract: recording.previousContract} : {}),
    agent: replayAgent(control), server, browser, ...(options.prompts ? {prompts: options.prompts} : {})};
  // A recorded contract was approved, so there is no confirmation step.
  const report = recording.resumedFrom
    ? await resumeApp(join(recording.resumedFrom, 'report.yml'), recording.settings, signal, emit, deps)
    : await createApp(recording.request, recording.settings, signal, emit, deps);
  const unused = session.stop ? [] : recording.calls.slice(session.calls).map(call => ({call: call.call, purpose: call.purpose}));
  const partial = {source: recording.directory, report, recorded: {status: recording.report.status, reason: recording.report.reason}, rows: session.rows,
    ...(session.stop ? {stop: session.stop} : {}), unused, ...(session.liveFrom ? {liveFrom: session.liveFrom} : {})};
  const outcome: ReplayOutcome = {...partial, summary: describe(partial)};
  await writeFile(join(report.runDirectory, 'replay.yml'), stringify({source: outcome.source, summary: outcome.summary, recorded: outcome.recorded, current: {status: report.status, reason: report.reason}, rows: outcome.rows, stop: outcome.stop ?? null, unused: outcome.unused, live_from: outcome.liveFrom ?? null}));
  return outcome;
}
