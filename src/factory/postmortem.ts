import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import {runAgent} from '../runtime/bridge.js';
import type {AgentFn, RunReport} from './controller.js';
import {loadFailure, type Failure} from './diagnosis.js';
import {PostmortemReply, wireSchema} from './messages.js';
import {AGREEMENT_LIMIT, loadPrompts} from './prompts.js';
import {readRunFile, runFileNames} from './run-files.js';
import {parseRunLog, redact, RUN_LOG, type LogEvent} from './run-log.js';
import {loadSavedRun} from './saved-run.js';
import type {Settings} from './settings.js';

export const POSTMORTEM = 'postmortem.yml';
export const POSTMORTEM_USD = 0.5;
export const PACKET_LIMIT = 20_000 + AGREEMENT_LIMIT;
const Saved = PostmortemReply.extend({created: z.string(), runtime: z.string(), model: z.string().nullable(), cost_usd: z.number().nullable(), call: z.string(),
  /** Citations the agent made up. They were removed, and a claim left without any became a hypothesis. */ rejected_citations: z.array(z.string()),
  /** The call's limit, when it went over it after delivering its reply. */ over_limit_usd: z.number().optional()});
export type Postmortem = z.infer<typeof Saved>;

/** Why no postmortem is offered, in the operator's terms. */
export function postmortemDeclined(failure: Failure): string {
  return failure.cause === 'environment' ? 'the problem is in this setup, not in how the run went'
    : failure.cause === 'limit' ? 'the run stopped at a limit' : failure.seen_before && !failure.returned ? 'this failure is already known'
    : 'the free diagnosis already names the cause';
}
/** A paid explanation is worth offering only where the free diagnosis leaves something to learn. */
export function postmortemOffered(failure: Failure, run: {cycles_used: number; cost_usd: number | null; allowance_usd?: number}): boolean {
  if (failure.cause === 'environment' || (failure.cause === 'limit' && !failure.undelivered.length)) return false;
  if (failure.kind === 'operator_rejected') return true;
  if (failure.seen_before && !failure.returned) return false;
  return failure.cause === 'unknown' || Boolean(failure.returned)
    || (run.cycles_used >= 2 && run.cost_usd !== null && run.allowance_usd !== undefined && run.cost_usd >= run.allowance_usd / 2);
}
export async function loadPostmortem(directory: string): Promise<Postmortem | undefined> {
  try {return Saved.parse(parse(await readRunFile(directory, POSTMORTEM)));} catch {return undefined;}
}

const line = (value: unknown, limit = 200) => redact(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, limit);
function timelineLine(event: LogEvent): string {
  const {type} = event; const about = type === 'call' ? `${event.role} ${event.purpose}` : type === 'reply' ? `${event.status}, ${Math.round(Number(event.seconds) || 0)}s, ${event.cost_usd ?? 'unknown'} USD`
    : type === 'progress' ? event.message : type === 'check' ? `${event.passed ? 'passed' : 'failed'}: ${event.reason}` : type === 'browser' ? `${event.stage}: ${event.passed} passed, ${event.failed} failed, ${event.blocked} blocked`
    : type === 'error' ? `${event.kind}: ${event.message}` : type === 'decision' ? event.approved ? 'approved' : 'declined' : type === 'end' ? `${event.status}: ${event.reason}` : '';
  return `${RUN_LOG}#${event.seq} ${event.step ?? ''}${event.round ? ` round ${event.round}` : ''} ${type} ${line(about)}`.replace(/ +/g, ' ').trim();
}
/** Keeps whole lines up to a size: the beginning, then the end, which is closest to the failure. */
function fit(lines: string[], limit: number): string[] {
  if (lines.join('\n').length <= limit) return lines;
  const head = lines.slice(0, 3); const tail: string[] = []; let size = head.join('\n').length + 40;
  for (const text of lines.slice(3).reverse()) {if (size + text.length + 1 > limit) break; tail.unshift(text); size += text.length + 1;}
  return [...head, `… ${lines.length - head.length - tail.length} events left out`, ...tail];
}
export type Packet = {inputs: {request: string; diagnosis: string; undelivered: string; timeline: string; errors: string; references: string}; references: Set<string>};
/** Only derived facts and short excerpts, all redacted. Raw logs, prompts and source are never included. */
export function buildPacket(failure: Failure, events: LogEvent[], report: RunReport | undefined, request: string): Packet {
  const {undelivered, fingerprint: _fingerprint, next_action: _next, evidence, ...rest} = failure;
  const described = new Map(report?.criteria?.map(criterion => [criterion.id, criterion])); const reviewed = new Map(report?.review?.criteria.map(criterion => [criterion.id, criterion]));
  const timeline = fit(events.filter(event => event.type !== 'run').map(timelineLine), 5000);
  const missing = fit(undelivered.map(item => `${item.id} (${item.state}, according to ${item.basis === 'none' ? 'nothing: never reviewed' : `the ${item.basis}`}): ${line(described.get(item.id)?.description, 300)}${reviewed.has(item.id) ? ` Reviewer: ${line(reviewed.get(item.id)!.evidence, 400)}` : ''}`), 4000);
  const errors = fit(events.filter(event => event.type === 'error').slice(-5).map(event => `${RUN_LOG}#${event.seq} ${line(event.message, 600)}${event.cause ? ` Cause: ${line(event.cause, 300)}` : ''}${event.detail ? ` Output: ${line(String(event.detail).slice(-500), 500)}` : ''}`), 3000);
  const references = new Set([...timeline.flatMap(text => /^(events\.jsonl#\d+) /.exec(text)?.[1] ?? []), ...evidence.filter(item => item.length < 120), ...undelivered.slice(0, 40).map(item => item.id)]);
  const shown = [...references].filter(item => !item.startsWith(RUN_LOG));
  return {references, inputs: {request: redact(request).slice(0, 1500), diagnosis: redact(stringify(rest)).slice(0, 3000), undelivered: missing.join('\n'), timeline: timeline.join('\n'), errors: errors.join('\n'),
    references: [`${RUN_LOG}#N for any event in the timeline`, ...shown].join('\n').slice(0, 1500)}};
}
/** An observed claim must rest on a record that exists. Invented citations are removed. */
export function citedClaim<T extends PostmortemReply['causal_chain'][number]>(claim: T, references: Set<string>, rejected: string[]): T {
  const evidence = claim.evidence.filter(item => references.has(item) || !rejected.push(item));
  return {...claim, evidence, basis: evidence.length ? claim.basis : 'hypothesis' as const};
}
export function checkCitations(reply: PostmortemReply, references: Set<string>): {reply: PostmortemReply; rejected: string[]} {
  const rejected: string[] = [];
  const check = (claims: PostmortemReply['causal_chain']) => claims.map(claim => citedClaim(claim, references, rejected));
  return {reply: {...reply, causal_chain: check(reply.causal_chain), contributing: check(reply.contributing)}, rejected};
}

/** One tool-free Specifier call about a finished run, in its own numbered folder. It is never retried. */
export async function approvedCall({directory, name, what, prompt, schema, cap, more, settings, signal, agent}: {directory: string; name: string; /** For the error, as in "The postmortem was". */ what: string; prompt: string; schema: z.ZodType; cap: number; /** How to allow more, for the error. */ more?: string; settings: Settings; signal: AbortSignal; agent: AgentFn}) {
  const call = `${name}-call-${(await runFileNames(directory)).filter(file => file.startsWith(`${name}-call-`) && /-\d+$/.test(file)).length + 1}`;
  const workspace = join(directory, `${name}-workspace`); await mkdir(workspace, {recursive: true});
  const result = await agent({version: 1, runtime: settings.runtime, role: 'specifier', prompt, schema: wireSchema(schema), workspace, artifacts: join(directory, call),
    timeout_seconds: settings.limits.agent_seconds, max_cost_usd: cap}, {signal});
  // A reply finished before the limit was noticed has been paid for, so it is used and marked instead of thrown away.
  if (result.status === 'limit_reached' && result.reply !== null && result.reply !== undefined) return {result, call, over: {over_limit_usd: cap}};
  const reason = result.status === 'limit_reached' && /remaining run budget/.test(result.reason ?? '')
    ? `the call reached its own $${cap.toFixed(2)} limit before it finished a reply. This limit is separate from the run's allowance.${more ? ` ${more}` : ''}` : result.reason ?? 'the agent did not reply';
  if (result.status !== 'ok') throw new Error(`The ${what} not created: ${reason}${result.reported_cost_usd === null ? '' : ` (cost $${result.reported_cost_usd.toFixed(2)})`}`);
  return {result, call, over: {}};
}
/** It cannot change the diagnosis. */
export async function createPostmortem(target: string, settings: Settings, signal: AbortSignal, agent: AgentFn = runAgent): Promise<Postmortem> {
  const directory = resolve(target); const failure = await loadFailure(directory);
  if (!failure) throw new Error('This run has no saved diagnosis to explain.');
  const prompts = await loadPrompts(); const events = parseRunLog(await readRunFile(directory, RUN_LOG).catch(() => ''));
  if (events[0]?.demo && agent === runAgent) throw new Error('A demo run cannot be sent to a model.');
  const request = parse(await readRunFile(directory, 'request.yml').catch(() => '{}'))?.request;
  const {inputs, references} = buildPacket(failure, events, await loadSavedRun(directory).catch(() => undefined), String(request ?? 'not recorded'));
  const prompt = prompts.render('postmortem', inputs);
  if (prompt.length > PACKET_LIMIT) throw new Error('The postmortem input is over its limit; no call was made.');
  const {result, call, over} = await approvedCall({directory, name: 'postmortem', what: 'postmortem was', prompt, schema: PostmortemReply, cap: POSTMORTEM_USD, settings, signal, agent});
  const {reply, rejected} = checkCitations(PostmortemReply.parse(result.reply), references);
  const postmortem: Postmortem = {created: new Date().toISOString(), runtime: settings.runtime, model: result.model ?? null, cost_usd: result.reported_cost_usd, call, rejected_citations: rejected, ...over, ...reply};
  await writeFile(join(directory, POSTMORTEM), stringify(postmortem), {mode: 0o600});
  return postmortem;
}
export const overLimit = ({over_limit_usd}: {over_limit_usd?: number}) => over_limit_usd === undefined ? '' : ` · over its $${over_limit_usd.toFixed(2)} limit; the reply was already complete`;
export function postmortemLines(postmortem: Postmortem, demo = false): string[] {
  const claims = (items: Postmortem['causal_chain']) => items.map(item => `- ${item.claim} [${item.basis}${item.evidence.length ? `: ${item.evidence.join(', ')}` : ''}]`);
  return [`Requested: ${postmortem.requested}`, `Delivered: ${postmortem.delivered}`, 'What happened', ...claims(postmortem.causal_chain),
    ...(postmortem.contributing.length ? ['Contributing', ...claims(postmortem.contributing)] : []), ...(postmortem.prevention.length ? ['Prevention', ...postmortem.prevention.map(item => `- ${item.fix} Test: ${item.regression_test}`)] : []),
    ...(postmortem.open_questions.length ? ['Still unknown', ...postmortem.open_questions.map(item => `- ${item}`)] : []), `Cost: ${postmortem.cost_usd === null ? 'unknown' : `$${postmortem.cost_usd.toFixed(2)}`}${overLimit(postmortem)}${demo ? ' (sample)' : ''}`];
}
