import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {briefChanges, briefFromContract, keepNumbers, requestFromBrief} from '../src/factory/brief.js';
import {openChat} from '../src/factory/chat.js';
import {Settings} from '../src/factory/settings.js';
import type {AgentRequest, RuntimeResult} from '../src/runtime/bridge.js';

const limits = {cycles: 3, questions: 2, agent_seconds: 600, run_seconds: 2700, check_seconds: 300, allowance_usd: 5, minimum_call_usd: .25};
const settings = (over: object = {}) => Settings.parse({runtime: 'claude', limits: {...limits, ...over}});
const brief = {build: 'App', must: [{number: 1, text: 'Add'}], keep: [], leave_out: [], open: ['Color']};
const ok = (cost: number | null = .1, reply: unknown = {message: 'Sure', brief}): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: cost, usage: {}, reason: null, artifacts: '', elapsed_seconds: 1});
const signal = new AbortController().signal;

let root: string;
test.before(async () => {root = await mkdtemp(join(tmpdir(), 'machina-chat-')); process.env.FACTORY_RUNS_DIR = join(root, 'runs');});
test.after(async () => {delete process.env.FACTORY_RUNS_DIR; await rm(root, {recursive: true, force: true});});

test('settings written before the chat existed still load', () => {assert.equal(settings().limits.chat_messages, 10);});

test('a brief becomes a plain request, without empty sections', () => {
  assert.equal(requestFromBrief(brief), 'App\n\nIt must:\n- Add\n\nStill open:\n- Color');
});

test('messages and cost are limited, leaving room for the contract', async () => {
  const short = await openChat({settings: settings({chat_messages: 1}), agent: async () => ok()});
  await short.send('a', signal); await assert.rejects(short.send('b', signal), /limit of 1 messages/);
  const requests: AgentRequest[] = [];
  const costly = await openChat({settings: settings(), agent: async request => {requests.push(request); return ok(4.6);}});
  await costly.send('a', signal); assert.equal(requests[0].max_cost_usd, 5); assert.equal(requests[0].role, 'specifier');
  await assert.rejects(costly.send('b', signal), /cost limit/); assert.equal(requests.length, 1);
});

test('failed and malformed replies change only the cost', async () => {
  const replies = [ok(.1, {message: 'No brief'}), {...ok(.2), status: 'error' as const, reason: 'Broke'}];
  const chat = await openChat({settings: settings(), agent: async () => {const next = replies.shift(); if (!next) throw new Error('Cancelled'); return next;}});
  for (let i = 0; i < 3; i++) await assert.rejects(chat.send('a', signal));
  assert.equal(chat.exchanges.length, 0); assert.equal(chat.brief.build, '');
  assert.equal(chat.spent().unknown_calls, 1); assert.ok(Math.abs(chat.spent().known_usd - .3) < 1e-9);
});

test('a chat about an existing app sees its source and last contract', async () => {
  const source = join(root, 'app'); await mkdir(source); await writeFile(join(source, 'index.html'), '<h1>Unique heading</h1>'); await writeFile(join(root, 'spec.yml'), 'criteria: last-contract');
  let prompt = '';
  const chat = await openChat({settings: settings(), baseApp: {runDirectory: root, source}, agent: async request => {prompt = request.prompt; return ok();}});
  await chat.send('change it', signal); assert.match(prompt, /Unique heading/); assert.match(prompt, /last-contract/);
});

const contract = {overview: {title: 'Smooth effects', summary: 'A summary. More.', stack: [], reuses_existing_assets: true, assets_note: ''}, assumptions: ['Not included: undo, sounds and an animation library.', 'Local dates'],
  criteria: [{id: 'AC-01', description: 'Long', title: 'Ease hover', scope: 'change' as const}, {id: 'AC-02', description: 'Long', title: 'Animate in', scope: 'change' as const},
    {id: 'AC-03', description: 'Long', title: 'Theme works', scope: 'preservation' as const}, {id: 'AC-04', description: 'Long', title: 'Leave out accounts and syncing', scope: 'change' as const}]};

test('a contract becomes a brief with the same numbers, split into what changes, stays and is left out', () => {
  const brief = briefFromContract(contract);
  assert.deepEqual(brief, {build: 'Smooth effects', must: [{number: 1, text: 'Ease hover'}, {number: 2, text: 'Animate in'}], keep: [{number: 3, text: 'Theme works'}],
    leave_out: ['Accounts and syncing', 'Undo', 'Sounds', 'Animation library'], open: []});
  assert.equal(briefFromContract({...contract, overview: {...contract.overview, title: ''}}).build, 'A summary.');
});

test('only a real difference counts as a change to the contract', () => {
  const before = briefFromContract(contract);
  assert.equal(briefChanges({...before, build: 'Reworded', must: [...before.must].reverse().map(item => ({...item, text: `${item.text}.`})), open: ['A question']}, before).count, 0);
  const changes = briefChanges({...before, must: [{number: 2, text: 'Animate in slowly'}, {number: 5, text: 'Turn off'}], leave_out: ['Undo', 'Sounds', 'Animation library', 'Drag']}, before);
  assert.deepEqual([[...changes.added], [...changes.changed], changes.removed, [...changes.leftOut], changes.allowed, changes.count], [[5], [2], [{number: 1, text: 'Ease hover'}], ['Drag'], ['Accounts and syncing'], 5]);
});

test('items keep their numbers even when the agent renumbers or repeats them', () => {
  const before = briefFromContract(contract);
  const after = keepNumbers({...before, must: [{number: 1, text: 'Animate in'}, {number: 1, text: 'New thing'}], keep: [{number: 2, text: 'Theme works'}]}, before);
  assert.deepEqual(after.must.find(item => item.text === 'Animate in')?.number, 2); assert.equal(after.keep[0].number, 3);
  const numbers = [...after.must, ...after.keep].map(item => item.number); assert.equal(new Set(numbers).size, numbers.length);
});

test('returning to the same contract keeps the conversation, and its cost shares the limit', async () => {
  const requests: AgentRequest[] = []; const first = briefFromContract(contract); const preview = {...contract, spent: {known_usd: 1, unknown_calls: 0}};
  const chat = await openChat({settings: settings(), agent: async request => {requests.push(request); return ok(.1, {message: 'Dropped', brief: {...first, must: first.must.slice(1)}});}});
  assert.equal(chat.changes(), undefined); chat.revisit(preview, 'request'); assert.equal(chat.changes()!.count, 0);
  await chat.send('drop 1', signal); assert.equal(requests[0].max_cost_usd, 4); assert.equal(chat.changes()!.count, 1);
  chat.revisit(preview, 'request'); assert.equal(chat.changes()!.count, 1);
  chat.revisit({...preview}, 'request'); assert.equal(chat.changes()!.count, 0);
});
