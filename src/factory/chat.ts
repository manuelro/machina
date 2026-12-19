import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {stringify} from 'yaml';
import {runAgent} from '../runtime/bridge.js';
import {sourceBundle, omissionSummary} from './bundle.js';
import {externalProjectDirectory} from './external-project.js';
import type {AgentFn, BaseApp, ContractPreview} from './controller.js';
import {briefChanges, briefFromContract, contractText, emptyBrief, keepNumbers, type Brief, type BriefChanges} from './brief.js';
import {ChatReply, wireSchema} from './messages.js';
import {loadPrompts} from './prompts.js';
import {openRunLog, type RunLog} from './run-log.js';
import {runsDirectory, type Settings} from './settings.js';
import {readTokens, totals, type CallUsage, type Spent} from './usage.js';

export type Exchange = {you: string; machina: string};
/** What a run keeps of the conversation that shaped its request. */
export type ChatRecord = {directory: string; calls: CallUsage[]; exchanges: Exchange[]; brief: Brief};
export type ChatOptions = {settings: Settings; baseApp?: BaseApp; externalProject?: string; agent?: AgentFn};
export type Chat = {
  readonly exchanges: Exchange[]; readonly brief: Brief; readonly limit: number;
  spent: () => Spent;
  /** Cost of the latest message; null if it was not reported. */
  lastCost: () => number | null | undefined;
  /** Changes since the contract under discussion, or undefined when there is none yet. */
  changes: () => BriefChanges | undefined;
  /** Why no further message can be sent, if so. */
  blocked: () => string | undefined;
  /** One paid Specifier call. A failed or cancelled message changes nothing but the cost. */
  send: (message: string, signal: AbortSignal) => Promise<void>;
  /** Discuss a contract that is waiting for approval. Returning to the same one keeps the conversation as it was. */
  revisit: (contract: ContractPreview, request: string) => void;
  record: () => ChatRecord;
  /** Remove the working copy once a run has saved its own. */
  discard: () => Promise<void>;
};

export async function openChat({settings, baseApp, externalProject, agent = runAgent}: ChatOptions): Promise<Chat> {
  const prompts = await loadPrompts(); const {limits, runtime} = settings;
  if (externalProject) externalProject = await externalProjectDirectory(externalProject);
  const execution = externalProject ? prompts.render('external-execution-contract', {node_version: process.versions.node}) : prompts.render('execution-contract', {node_version: process.versions.node});
  let existingApp = ''; let contract = ''; let startingRequest = '';
  let discussed: {preview: ContractPreview; brief: Brief; otherCost: number} | undefined;
  if (baseApp || externalProject) {
    const bundle = await sourceBundle(externalProject ?? baseApp!.source);
    existingApp = prompts.render('existing-app', {source: bundle.text, omissions: omissionSummary(bundle)});
    if (baseApp) contract = await readFile(join(baseApp.runDirectory, 'spec.yml'), 'utf8').catch(() => ''); // older runs may lack one
  }
  const exchanges: Exchange[] = []; const calls: CallUsage[] = [];
  let brief: Brief = emptyBrief; let directory = '';
  const spent = () => totals(calls).spent;
  const available = () => limits.allowance_usd - spent().known_usd - (discussed?.otherCost ?? 0);
  const blocked = () => exchanges.length >= limits.chat_messages ? `The limit of ${limits.chat_messages} messages is reached.`
    // Keep enough of the allowance for the contract itself.
    : available() < 2 * limits.minimum_call_usd ? 'The cost limit leaves no room for more messages.' : undefined;

  let log: RunLog | undefined;
  return {
    exchanges, limit: limits.chat_messages, spent, blocked,
    lastCost: () => calls.at(-1)?.cost_usd,
    changes: () => discussed && briefChanges(brief, discussed.brief),
    get brief() {return brief;},
    async send(message, signal) {
      const reason = blocked(); if (reason) throw new Error(reason);
      if (!directory) {
        const parent = join(runsDirectory(), '.chats'); await mkdir(parent, {recursive: true});
        directory = await mkdtemp(join(parent, 'chat-')); await mkdir(join(directory, 'workspace'));
        log = openRunLog(directory, {id: basename(directory), runtime, chat: true}); log.at('chat', 0);
      }
      if (externalProject && !exchanges.length) {
        const bundle = await sourceBundle(externalProject, 100_000, [], message);
        existingApp = prompts.render('existing-app', {source: bundle.text, omissions: omissionSummary(bundle)});
      }
      const prompt = prompts.render('specifier-chat', {execution_contract: execution, starting_request: startingRequest, contract, existing_app: existingApp, brief: stringify(brief),
        conversation: exchanges.map(item => `Operator: ${item.you}\nYou: ${item.machina}`).join('\n\n'), message});
      const started = Date.now();
      const record = (cost: number | null, usage: Record<string, unknown> = {}, model?: string | null) => calls.push({stage: 'chat', round: 0, seconds: (Date.now() - started) / 1000,
        cost_usd: cost, tokens: readTokens(usage, runtime), model: model ?? null});
      let result;
      try {
        result = await agent({version: 1, runtime, role: 'specifier', prompt, schema: wireSchema(ChatReply), workspace: join(directory, 'workspace'),
          artifacts: join(directory, `call-${calls.length + 1}`), timeout_seconds: limits.agent_seconds, max_cost_usd: available()}, {signal});
      } catch (error) {record(null); log?.error(error); throw error;}
      log?.event('reply', {call: calls.length + 1, status: result.status, seconds: (Date.now() - started) / 1000, cost_usd: result.reported_cost_usd});
      record(result.reported_cost_usd, result.usage, result.model);
      if (result.status !== 'ok') throw new Error(result.reason ?? 'The agent did not reply');
      const reply = ChatReply.parse(result.reply);
      brief = keepNumbers(reply.brief, brief); exchanges.push({you: message, machina: reply.message});
      await writeFile(join(directory, 'chat.yml'), stringify({exchanges, brief, calls, prompts: prompts.used()}));
    },
    revisit(preview, request) {
      if (discussed?.preview === preview) return;
      contract = contractText(preview);
      startingRequest = request; brief = briefFromContract(preview);
      // The contract's own cost shares the same limit; its total already includes earlier messages.
      discussed = {preview, brief, otherCost: Math.max(0, (preview.spent?.known_usd ?? 0) - (preview.chatted ? spent().known_usd : 0))};
    },
    record: () => ({directory, calls: [...calls], exchanges: [...exchanges], brief}),
    async discard() {if (directory) await rm(directory, {recursive: true, force: true}); directory = '';},
  };
}
