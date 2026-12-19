import {chmod, lstat, mkdir, open, opendir, rename, rm} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod/v4';
import {SelfAssessmentReply, wireSchema} from './messages.js';
import {loadPrompts} from './prompts.js';
import {SelfLimits, runsDirectory, Settings} from './settings.js';
import {SelfStore, type SelfStateReadLimits} from './self-store.js';
import {readBoundedRunFile} from './run-files.js';
import {readIndex} from './run-index.js';
import {SelfEvidenceReader, emptySelfBudgets, selfHash, selfSourceRoot, type SelfEvidence} from './self-evidence.js';
import {processStart, redact} from './run-log.js';
import {runAgent} from '../runtime/bridge.js';
import {readTokens} from './usage.js';
import type {AgentFn} from './controller.js';

/** The most that coverage gaps and a correction may add to one prompt. */
const GAP_CHARACTERS = 3000; const CORRECTION_CHARACTERS = 2500;
const SESSION_BYTES = 2 * 1024 * 1024; const RUNTIME_BYTES = 512 * 1024;
/** Whole words only: a name such as `model_limit` in an unrelated error is not a limit that was reached. */
export const limitMessage = (error: unknown) => error instanceof Error && /\b(limits?|allowance|budget|capacity)\b/i.test(error.message);
const SessionStatus = z.enum(['gathering', 'assessing', 'saving', 'completed', 'partial', 'invalid', 'stale', 'interrupted', 'limit_reached', 'error']);
const active = (status: string) => ['gathering', 'assessing', 'saving'].includes(status);
const amount = z.number().finite().nonnegative();
const budgets = z.object({reads: amount.int(), historyBytes: amount.int(), retrievalMs: amount, sourceReads: amount.int(), sourceBytes: amount.int(),
  sourceMs: amount, promptCharacters: amount.int(), historyCharacters: amount.int(), calls: amount.int().max(2)}).strict();
const tokenCounts = z.object({input: amount, cached: amount, output: amount}).strict();
const SavedSession = z.object({version: z.literal(1), id: z.string().uuid(), status: SessionStatus,
  created: z.iso.datetime(), cutoff: z.iso.datetime(), runtime: z.enum(['claude', 'codex']),
  trigger: z.string().max(160).nullable(), suggestion: z.string().max(64).nullable(),
  owner: z.object({pid: z.number().int().positive(), started: z.string().max(160).nullable()}).strict(),
  assessment: SelfAssessmentReply.nullable(), limits: SelfLimits, budgets,
  allowanceUsd: amount.positive(), knownCostUsd: amount, unknownCostCalls: amount.int().max(2), elapsedSeconds: amount, cleanupSeconds: amount,
  gaps: z.array(z.string().max(1600)).max(60), error: z.string().max(1600).nullable(), sourceFresh: z.boolean().nullable(),
  sourceIdentity: z.string().max(64).nullable(),
  factorySettings: Settings.pick({runtime: true, limits: true}),
  prompts: z.record(z.string().max(80), z.object({file: z.string().max(160), sha256: z.string().max(64)}).strict()),
  assessedRuns: z.array(z.string().max(160)).max(24),
  findingStates: z.array(z.object({id: z.string().max(80), state: z.enum(['proposed', 'deferred', 'dismissed', 'being_evaluated', 'verified', 'rejected', 'superseded']), citationsValidated: z.boolean()}).strict()).max(3),
  selection: z.array(z.object({id: z.string().max(160), reason: z.string().max(200)}).strict()).max(4),
  calls: z.array(z.object({status: z.string().max(40), costUsd: amount.nullable(), seconds: amount, model: z.string().max(160).nullable(), tokens: tokenCounts.nullable()}).strict()).max(2),
  rejected: z.array(z.string().max(300)).max(48), pendingExperiment: z.boolean(),
}).strict();
export type SelfSession = z.infer<typeof SavedSession>;
function safeId(id: string): void {if (!z.string().uuid().safeParse(id).success) throw new Error('Invalid introspection identifier');}
const Evidence = z.object({id: z.string().max(32), kind: z.enum(['summary', 'artifact', 'source']), run: z.string().max(160).nullable(),
  identity: z.string().max(200).optional(),
  path: z.string().max(300), hash: z.string().max(64), text: z.string().max(12000), start: amount.int().nullable(), end: amount.int().nullable(),
  truncated: z.boolean(), readBytes: amount.int()}).strict();
export async function loadSelfPacket(store: SelfStore, id: string): Promise<SelfEvidence[]> {
  safeId(id);
  const result = await readBoundedRunFile(join(store.directory, 'sessions', id), 'packet.json', {maxBytes: 512 * 1024, deadline: Date.now() + 2000, compressed: false});
  if (result.truncated) throw new Error('Saved evidence packet exceeds its limit');
  return z.object({evidence: z.array(Evidence).max(80)}).passthrough().parse(JSON.parse(result.text)).evidence;
}
async function realDirectory(path: string, create = false) {
  if (create) await mkdir(path, {recursive: true, mode: 0o700});
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Introspection storage cannot contain directory links');
  if (create) await chmod(path, 0o700);
}
async function saveJson(directory: string, name: string, value: unknown, maximum = 128 * 1024) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maximum) throw new Error('Introspection artifact exceeds its storage allowance');
  const path = join(directory, name); const temp = join(directory, `.${name}.${randomUUID()}.tmp`);
  const handle = await open(temp, 'wx', 0o600);
  try {try {await handle.writeFile(text); await handle.sync();} finally {await handle.close();} await rename(temp, path);}
  finally {await rm(temp, {force: true});}
}
export async function loadSelfSession(store: SelfStore, id: string, limits?: SelfStateReadLimits): Promise<SelfSession> {
  safeId(id);
  const started = Date.now(); const allowance = limits ? await limits.before() : {maxBytes: 128 * 1024, deadline: Date.now() + 2000};
  let bytes = allowance.maxBytes;
  try {
    const result = await readBoundedRunFile(join(store.directory, 'sessions', id), 'manifest.json', {...allowance, maxBytes: Math.min(128 * 1024, allowance.maxBytes), signal: limits?.signal, compressed: false});
    bytes = result.bytes;
    if (result.truncated) throw new Error(limits ? 'Historical content limit reached while preparing session retention' : 'Saved introspection manifest is too large');
    const value = SavedSession.parse(JSON.parse(result.text));
    if (active(value.status)) {
      const ownerStart = processStart(value.owner.pid);
      if (!ownerStart || ownerStart !== value.owner.started) return {...value, status: 'interrupted', error: 'The owning process ended; the session was not restarted'};
    }
    return value;
  } finally {await limits?.after(bytes, Date.now() - started);}
}
/** Enumerates at most 32 managed entries, never the private run index or run tree. */
export async function listSelfSessions(store = new SelfStore(), limits?: SelfStateReadLimits): Promise<SelfSession[]> {
  const root = join(store.directory, 'sessions');
  try {await realDirectory(root);} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error;}
  const result: SelfSession[] = []; let count = 0;
  const directory = await opendir(root);
  for await (const entry of directory) {
    if (++count > 32) throw new Error('Introspection storage has too many entries; inspect the sessions directory');
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('Unexpected entry in introspection storage');
    result.push(await loadSelfSession(store, entry.name, limits));
  }
  return result.sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
}
async function managedSessionBytes(path: string, depth = 0, budget = {entries: 0}): Promise<number> {
  if (depth > 3) throw new Error('Unexpected introspection artifact nesting; inspect storage before starting');
  let size = 0;
  for await (const entry of await opendir(path)) {
    if (++budget.entries > 80 || entry.isSymbolicLink()) throw new Error('Introspection storage contains too many artifacts or a link');
    const child = join(path, entry.name);
    if (entry.isDirectory()) size += await managedSessionBytes(child, depth + 1, budget);
    else if (entry.isFile()) size += (await lstat(child)).size;
    else throw new Error('Introspection storage contains a nonregular artifact');
  }
  return size;
}
async function retainSessions(store: SelfStore, limits: SelfStateReadLimits): Promise<SelfSession[]> {
  let rootEntries = 0;
  for await (const entry of await opendir(store.directory)) {
    if (++rootEntries > 64 || entry.isSymbolicLink()) throw new Error('Introspection store has unexpected entries or links; inspect storage before starting');
    if (/^\.(?:recent|suggestions)\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name) && entry.isFile()) {
      // We own the store lock; these are abandoned atomic-write temporaries.
      await rm(join(store.directory, entry.name)); continue;
    }
    if (!['recent.json', 'suggestions.json', '.lock', '.reclaim', 'sessions'].includes(entry.name)) throw new Error('Unexpected file in the dedicated introspection store');
    if (entry.name !== 'sessions' && (!entry.isFile() || (await lstat(join(store.directory, entry.name))).size > 256 * 1024)) throw new Error('Introspection state exceeds its storage limit');
  }
  // We own the paid-session lock, so any previously active manifest is interrupted.
  const sessions = (await listSelfSessions(store, limits)).map(item => active(item.status)
    ? {...item, status: 'interrupted' as const, error: 'The previous session no longer owns the store lock; it was not restarted'} : item);
  const terminal = sessions.filter(item => !active(item.status));
  for (const session of sessions.filter(item => item.status === 'interrupted')) {
    await saveJson(join(store.directory, 'sessions', session.id), 'manifest.json', session);
  }
  // Make room for one new session, retaining at most 20 terminal sessions after it ends.
  const sizes = new Map<string, number>();
  for (const session of sessions) sizes.set(session.id, await managedSessionBytes(join(store.directory, 'sessions', session.id)));
  let total = [...sizes.values()].reduce((sum, size) => sum + size, 2 * 1024 * 1024);
  const removable = terminal.filter(item => !item.pendingExperiment).reverse();
  while (terminal.length >= 20 || total + SESSION_BYTES > 50 * 1024 * 1024) {
    const session = removable.shift();
    if (!session) throw new Error('Introspection storage is full of retained experiments; resolve them before starting another session');
    await rm(join(store.directory, 'sessions', session.id), {recursive: true});
    total -= sizes.get(session.id)!;
    terminal.splice(terminal.findIndex(item => item.id === session.id), 1);
  }
  // New writes receive a 2 MiB allocation; active capped sinks enforce it as bytes arrive.
  return terminal;
}
export function validateSelfCitations(reply: SelfAssessmentReply, evidence: SelfEvidence[]): string[] {
  const errors: string[] = []; const byId = new Map(evidence.map(item => [item.id, item]));
  if (reply.outcome === 'findings' && !reply.findings.length) errors.push('findings outcome requires a finding');
  // Asking for more evidence about something specific is a finding too; only "no change" contradicts one.
  if (reply.outcome === 'no_change' && reply.findings.length) errors.push('no_change outcome cannot contain findings');
  for (const [index, finding] of reply.findings.entries()) {
    if (finding.basis === 'observed' && !finding.evidence.length) errors.push(`Finding ${index + 1}: observed claim needs supplied evidence`);
    let source = false;
    for (const citation of finding.evidence) {
      const entry = byId.get(citation.id);
      if (!entry) {errors.push(`Unknown evidence ID ${citation.id}`); continue;}
      if (entry.kind === 'source') {
        if (citation.start === null || citation.end === null || citation.start < entry.start! || citation.end > entry.end! || citation.end < citation.start) errors.push(`Unsupported line range for ${citation.id}`);
        else source = true;
      } else if (citation.start !== null || citation.end !== null) errors.push(`Non-source evidence ${citation.id} cannot cite line ranges`);
    }
    if (finding.current_cause === 'present' && !source) errors.push(`Finding ${index + 1}: present cause needs current source evidence`);
    if (finding.recommendation.action === 'propose_experiment' && !finding.experiment) errors.push(`Finding ${index + 1}: missing experiment constraints and proof`);
    if (finding.recommendation.action === 'self_heal' && !evidence.some(item => item.run && item.path === 'failure.yml')) errors.push('Repair referral requires an examined saved failure');
  }
  return errors;
}
export type IntrospectionOptions = {store?: SelfStore; agent?: AgentFn; sourceRoot?: string; runsRoot?: string;
  trigger?: string; suggestion?: string; onStage?: (stage: string) => void};
/** One explicit request, one frozen packet, and at most one schema/citation correction. */
export async function runIntrospection(settings: Settings, operator: AbortSignal, options: IntrospectionOptions = {}): Promise<SelfSession> {
  const store = options.store ?? new SelfStore(); const limits = SelfLimits.parse(settings.self?.limits ?? {});
  const runtime = settings.self?.runtime ?? settings.runtime; const allowance = settings.self?.allowance_usd ?? .5;
  const result = await store.session(async () => {
    const started = Date.now(); const cutoff = new Date(started).toISOString();
    const deadline = AbortSignal.timeout(Math.ceil(limits.seconds * 1000)); const signal = AbortSignal.any([operator, deadline]);
    const budgetState = emptySelfBudgets(); let reservedRead = 0;
    let persistBudget: () => Promise<void> = async () => {};
    const readLimits: SelfStateReadLimits = {signal,
      before: async () => {
        signal.throwIfAborted();
        if (budgetState.reads >= limits.reads || budgetState.historyBytes >= limits.history_bytes || budgetState.retrievalMs >= limits.retrieval_seconds * 1000) throw new Error('Historical read/content/time limit reached while selecting evidence or preparing storage; inspect older introspections before retrying');
        budgetState.reads++; reservedRead = Math.min(256 * 1024, limits.history_bytes - budgetState.historyBytes);
        budgetState.historyBytes += reservedRead; await persistBudget();
        return {maxBytes: reservedRead, deadline: Date.now() + limits.retrieval_seconds * 1000 - budgetState.retrievalMs};
      },
      after: async (bytes, milliseconds) => {budgetState.historyBytes -= reservedRead - bytes; budgetState.retrievalMs += milliseconds; await persistBudget();},
    };
    signal.throwIfAborted(); const previous = await retainSessions(store, readLimits);
    const id = randomUUID(); const directory = join(store.directory, 'sessions', id);
    await realDirectory(join(store.directory, 'sessions'), true); await realDirectory(directory, true);
    const workspace = join(directory, 'workspace'); await realDirectory(workspace, true);
    const session: SelfSession = {version: 1, id, created: cutoff, cutoff, status: 'gathering', runtime,
      trigger: options.trigger ?? null, suggestion: options.suggestion ?? null, owner: {pid: process.pid, started: processStart(process.pid) ?? null},
      limits, budgets: budgetState, allowanceUsd: allowance, knownCostUsd: 0, unknownCostCalls: 0, elapsedSeconds: 0, cleanupSeconds: 0,
      gaps: [], error: null, sourceFresh: null, sourceIdentity: null, factorySettings: {runtime: settings.runtime, limits: settings.limits}, prompts: {},
      assessedRuns: [], findingStates: [], selection: [], calls: [], assessment: null, rejected: [], pendingExperiment: false};
    let reservedBytes = 256 * 1024; // Manifest plus atomic replacement/error reserve, always retained.
    const checkpoint = async () => {session.elapsedSeconds = (Date.now() - started) / 1000; await saveJson(directory, 'manifest.json', SavedSession.parse(session));};
    persistBudget = checkpoint;
    const reserve = (bytes: number) => {if (reservedBytes + bytes > SESSION_BYTES) throw new Error('Introspection session storage limit reached'); reservedBytes += bytes;};
    const reader = new SelfEvidenceReader(limits, session.budgets, signal, checkpoint, options.sourceRoot ?? selfSourceRoot);
    const stage = (value: string) => {try {options.onStage?.(value);} catch { /* Presentation is not authority. */ }};
    try {
      await checkpoint(); stage('Gathering evidence');
      const state = await store.read(started, readLimits);
      const suggestion = options.suggestion && state.suggestions.find(item => item.key === options.suggestion);
      if (options.suggestion && !suggestion) throw new Error('The selected suggestion is no longer available');
      const prior = previous.find(item => item.assessment && Date.parse(item.created) >= started - limits.window_days * 86_400_000);
      await reader.history(state.summaries, started, options.runsRoot ?? runsDirectory(), options.trigger, limits.detailed_runs - (prior ? 1 : 0), (await readIndex(options.runsRoot ?? runsDirectory())).fixes);
      if (prior) await reader.previousAssessment(store.directory, prior.id);
      await reader.source(suggestion ? suggestion.rule : 'manual');
      session.gaps = reader.gaps; session.selection = reader.selected;
      const prompts = await loadPrompts();
      // Freeze exactly what is supplied. Packet size leaves room for repeated input and correction.
      const historyEntries = reader.entries.filter(item => item.kind !== 'source');
      const sourceEntries = reader.entries.filter(item => item.kind === 'source');
      session.sourceIdentity = sourceEntries.length ? selfHash(JSON.stringify(sourceEntries.map(item => [item.path, item.hash, item.identity]))) : null;
      const render = (entries: SelfEvidence[], cap: number) => {
        let text = '';
        for (const entry of entries) {
          const header = `\n[${entry.id}] ${entry.run ? `run ${entry.run} ` : ''}${entry.path}${entry.start ? ` lines ${entry.start}-${entry.end}` : ''}${entry.truncated ? ' (excerpt/truncated)' : ''}\n`;
          const remaining = cap - text.length - header.length;
          if (remaining <= 0) {reader.gaps.push(`Evidence ${entry.id} omitted from rendered packet`); entry.text = ''; continue;}
          if (entry.text.length > remaining) {entry.text = entry.text.slice(0, remaining); entry.truncated = true; reader.gaps.push(`Evidence ${entry.id} shortened for prompt limits`);}
          text += header + entry.text;
        }
        return text;
      };
      const scope = JSON.stringify({cutoff, runtime, limits, factory: session.factorySettings, trigger: session.trigger, allowance_usd: allowance});
      // Every allowed call must fit, including a correction, so evidence gets what the instructions, gaps and correction leave.
      const room = Math.floor(limits.prompt_characters / limits.calls) - prompts.render('self-introspect', {scope, history: '', source: '', gaps: '', correction: ' '}).length - GAP_CHARACTERS - CORRECTION_CHARACTERS;
      const history = render(historyEntries, Math.min(18000, Math.floor(limits.history_characters / 2), Math.floor(room * 2 / 3)));
      const source = render(sourceEntries, Math.min(9000, Math.floor(limits.prompt_characters / 5), room - history.length));
      // Only supplied excerpts remain valid citation targets, including the exact supplied line ranges.
      for (const entry of sourceEntries) if (entry.text) entry.end = entry.start! + entry.text.split('\n').filter(Boolean).length - 1;
      const evidence = reader.entries.filter(entry => entry.text);
      const packetRuns = [...new Set(evidence.flatMap(entry => entry.run ? [entry.run] : []))].slice(0, 24);
      const packet = {cutoff, evidence, gaps: reader.gaps, selection: reader.selected};
      reserve(Buffer.byteLength(JSON.stringify(packet))); await saveJson(directory, 'packet.json', packet, 512 * 1024);
      let correction = '';
      for (let call = 0; call < limits.calls; call++) {
        signal.throwIfAborted();
        if (call && (session.unknownCostCalls || session.knownCostUsd >= allowance)) { // The reply stays invalid, and says which rule it broke.
          session.error = `The reply broke a rule: ${session.rejected.join('; ')}. Machina did not pay for a correction, because ${session.unknownCostCalls ? 'the first call did not report its cost' : 'the cost limit is used up'}.`.slice(0, 1600); break;
        }
        const prompt = prompts.render('self-introspect', {scope, history, source,
          gaps: reader.gaps.join('\n').slice(0, GAP_CHARACTERS), correction});
        session.prompts = prompts.used();
        if (session.budgets.promptCharacters + prompt.length > limits.prompt_characters || session.budgets.historyCharacters + history.length > limits.history_characters) throw new Error('Cumulative introspection prompt limit reached');
        session.status = 'assessing'; session.budgets.calls++; session.budgets.promptCharacters += prompt.length; session.budgets.historyCharacters += history.length;
        reserve(Buffer.byteLength(JSON.stringify({prompt})) + RUNTIME_BYTES + 65536);
        await saveJson(directory, `prompt-${call + 1}.json`, {prompt}, 256 * 1024);
        // Unknown cost is charged before transport so a crash cannot erase an attempted call.
        session.unknownCostCalls++; await checkpoint(); stage('Assessing evidence');
        const callStarted = Date.now();
        let raw;
        try {
          raw = await (options.agent ?? runAgent)({version: 1, runtime, role: 'specifier', prompt, schema: wireSchema(SelfAssessmentReply), workspace,
            artifacts: join(directory, `call-${call + 1}`), timeout_seconds: Math.max(.001, (started + limits.seconds * 1000 - Date.now()) / 1000),
            max_cost_usd: allowance - session.knownCostUsd, artifact_limit_bytes: RUNTIME_BYTES}, {signal});
        } catch (error) {
          session.calls.push({status: 'unknown', costUsd: null, seconds: (Date.now() - callStarted) / 1000, model: null, tokens: null});
          throw error;
        }
        if (raw.reported_cost_usd !== null) {session.unknownCostCalls--; session.knownCostUsd += raw.reported_cost_usd;}
        session.calls.push({status: raw.status, costUsd: raw.reported_cost_usd, seconds: (Date.now() - callStarted) / 1000,
          model: raw.model?.slice(0, 160) ?? null, tokens: readTokens(raw.usage, runtime)});
        await checkpoint(); // Accounting precedes reply parsing or result persistence.
        await saveJson(directory, `result-${call + 1}.json`, raw, 65536);
        signal.throwIfAborted();
        if (raw.status !== 'ok') {session.status = raw.status === 'interrupted' ? 'interrupted' : raw.status === 'limit_reached' || raw.status === 'timeout' ? 'limit_reached' : 'error'; session.error = raw.reason?.slice(0, 1600) ?? 'Runtime did not complete'; break;}
        const parsed = SelfAssessmentReply.safeParse(raw.reply);
        const errors = parsed.success ? validateSelfCitations(parsed.data, evidence) : parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).slice(0, 12);
        if (errors.length) {session.rejected = [...session.rejected, ...errors.map(error => error.slice(0, 300))].slice(0, 48); correction = errors.join('\n').slice(0, CORRECTION_CHARACTERS); session.status = 'invalid'; await checkpoint(); continue;}
        session.status = 'saving'; stage('Saving assessment');
        session.sourceFresh = sourceEntries.length ? await reader.fresh() : null;
        signal.throwIfAborted();
        if (session.sourceFresh === false) {session.status = 'stale'; session.error = 'Included source changed or could not be rechecked; current-state conclusions were not accepted'; break;}
        if (session.sourceFresh === null) reader.gaps.push('Current source was unavailable; current causes cannot be established.');
        session.assessment = parsed.data!;
        session.assessedRuns = packetRuns;
        session.findingStates = session.assessment.findings.map((_finding, index) => ({id: `${id}:F${index + 1}`, state: 'proposed', citationsValidated: true}));
        session.status = reader.gaps.some(gap => /limit|allowance|unavailable|omitted|shortened/i.test(gap)) ? 'partial' : 'completed';
        break;
      }
    } catch (error) {
      session.status = operator.aborted ? 'interrupted' : deadline.aborted ? 'limit_reached' : limitMessage(error) ? 'limit_reached' : 'error';
      session.error = redact(error instanceof Error ? error.message : 'Introspection failed').slice(0, 1600);
    } finally {
      session.gaps = [...new Set(reader.gaps)].slice(0, 60); session.selection = reader.selected;
      const duration = Date.now() - started; session.elapsedSeconds = Math.min(duration / 1000, limits.seconds);
      session.cleanupSeconds = Math.max(0, duration / 1000 - limits.seconds);
      await saveJson(directory, 'manifest.json', SavedSession.parse(session));
    }
    return session;
  });
  if (result.assessment && ['completed', 'partial'].includes(result.status) && options.suggestion) await store.disposition(options.suggestion, 'assessed', Date.now(), result.assessedRuns).catch(() => {});
  return result;
}
