import {randomUUID} from 'node:crypto';
import {realpathSync, rmSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {z} from 'zod/v4';
import type {SelfServices} from '../cli/ui/self.js';
import type {AgentFn} from '../factory/controller.js';
import type {SelfAssessmentReply} from '../factory/messages.js';
import {readIndex, recordInIndex} from '../factory/run-index.js';
import {SelfRunSummary} from '../factory/self-signals.js';
import {SelfStore, type SelfStateReadLimits} from '../factory/self-store.js';
import {runIntrospection} from '../factory/self.js';
import type {Settings} from '../factory/settings.js';
import type {RuntimeResult} from '../runtime/bridge.js';

// Sample runs and scripted replies. Selecting evidence, checking the reply, saving and the
// screens are the real ones. Everything lives in one temporary folder, removed on exit.
type Reply = z.input<typeof SelfAssessmentReply>;
type Script = (cite: (run: string, path: string) => {id: string; start: null; end: null}[]) => Reply;
const CONTEXT = 'sample-context'; const REPEATED = 'sample-repeated';

const moreEvidence: Script = cite => ({outcome: 'more_evidence', message: 'The second repair of the missing-source failure has not been tested by a real run yet.',
  points: [{about: 'next', text: 'Check the next run that asks for more source, before changing anything.'}, {about: 'seen', text: 'The same failure came back one day after its first repair.'},
    {about: 'repaired', text: 'It was repaired again after that run, and the new test passes.'}, {about: 'unknown', text: 'Whether the second repair also works outside its own test.'}],
  findings: [{title: 'The first repair of the missing-source failure did not hold', basis: 'observed', evidence: cite('blog-search', 'repair-record'), current_cause: 'unknown', confidence: 'medium',
    alternatives: ['The two failures have different causes that look the same.', 'The reviewer asked for more than it needed.'], disproved_by: 'The failed run turns out to have started on code without the first repair.',
    recommendation: {action: 'collect_evidence', description: 'Compare the source the next reviewer asks for with what it receives.'}, experiment: null}],
  open_questions: ['Did the failed run include the first repair?', 'Does the new test cover requests for several parts of one file?']});
const findings: Script = cite => ({outcome: 'findings', message: 'The same build timeout ended three runs, and nothing has repaired it.',
  points: [{about: 'next', text: 'Open the repair options for the latest of these runs.'}, {about: 'seen', text: 'All three stopped in the same step, after the same time.'}, {about: 'unknown', text: 'Whether the step is slow, or waits for something that never comes.'}],
  findings: [{title: 'A build step reaches its time limit every time', basis: 'observed', evidence: cite('habit-tracker-3', 'failure.yml'), current_cause: 'unknown', confidence: 'medium',
    alternatives: ['The computer was busy during all three runs.'], disproved_by: 'The same step finishes when it is run alone.', recommendation: {action: 'self_heal', description: 'Let Machina diagnose the problem in the latest failed run.'}, experiment: null},
  {title: 'Reviews could ask for all their source at once', basis: 'hypothesis', evidence: cite('recipe-box', 'recent.json'), current_cause: 'unknown', confidence: 'low',
    alternatives: ['The second request depends on what the first one showed.'], disproved_by: 'Most second requests name files that the first reply revealed.', recommendation: {action: 'propose_experiment', description: 'Try it on saved reviews before touching real runs.'},
    experiment: {change: 'Ask the reviewer to list every file it needs first.', expected_benefit: 'One call fewer in most reviews.', quality_constraints: 'The verdicts stay the same.', cheapest_proof: 'Replay three saved reviews.', comparison: 'Calls and verdicts, before and after.', accept: 'Fewer calls and the same verdicts.', reject: 'Any verdict changes.'}}],
  open_questions: ['Does the step also time out on a faster computer?']});
const noChange: Script = () => ({outcome: 'no_change', message: 'Nothing in the recent runs calls for a change to Machina.', points: [{about: 'seen', text: 'The open failures come from the apps, not from Machina.'}, {about: 'next', text: 'Look again after a few more runs.'}], findings: [], open_questions: []});
/** Like the answers saved before the agent was asked for points: one long text. */
const longAnswer: Script = cite => ({...moreEvidence(cite), points: [], message: 'The main signal is a repair that did not hold. The missing-source failure was repaired, then came back in a run that started a day later. Machina recorded a second repair after that run, so the failure is history and needs no new repair. No supplied run has started since, so the second repair is unproven in production.\n\nThe other runs ended for different reasons. They say nothing about whether the repair works. The reviewer judged four criteria met and left one uncertain for missing source, without showing a defect. Those verdicts are agent claims.\n\nI recommend checking the next comparable run before changing anything. The excerpts I was given do not include the code that selects review source, so I cannot name a current cause.'});

const result = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .04, usage: {}, reason: null, artifacts: '', elapsed_seconds: 1, model: 'scripted'});
const scripted = (script: Script, wait = 0): AgentFn => async (request, options) => {
  if (wait) await delay(wait, undefined, {signal: options?.signal});
  const cite = (run: string, path: string) => {const id = new RegExp(`\\[(E\\d+)\\] run ${run} ${path.replace('.', '\\.')}`).exec(request.prompt)?.[1]; return id ? [{id, start: null, end: null}] : [];};
  return result(script(cite));
};

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
async function seed(directory: string, runs: string, settings: Settings): Promise<void> {
  const store = new SelfStore(directory); await mkdir(runs, {recursive: true, mode: 0o700});
  for (const [id, hours, failure, error] of [['shop-checkout', 60, CONTEXT, 'The reviewer was not given source it needed'], ['blog-search', 34, CONTEXT, 'The reviewer was not given source it needed'],
    ['habit-tracker-1', 12, REPEATED, 'A build step took too long'], ['habit-tracker-2', 9, REPEATED, 'A build step took too long'], ['habit-tracker-3', 5, REPEATED, 'A build step took too long'], ['recipe-box', 2, null, '']] as const) {
    await mkdir(join(runs, id)); if (failure) await writeFile(join(runs, id, 'failure.yml'), `# A sample, written by the demo\nfingerprint: ${failure}\nerror: ${error}\n`);
    await store.observe(SelfRunSummary.parse({version: 1, id, time: ago(hours), finalized: true, mode: 'production', code: 'sample', prompts: null, runtime: 'claude', model: null, outcome: failure ? 'error' : 'agent_reviewed', recoveryParent: null, failure, feedback: 'none',
      calls: {review_context: failure ? 0 : 1, browser_diagnosis: 0, attempted: 4, completed: 4, seconds: 300}, waitingSeconds: 20, checkSeconds: 30, knownCostUsd: 1.2, unknownCostCalls: 0,
      references: failure ? [{run: id, artifact: 'failure.yml', observation: 'failure'}] : [], referencesOmitted: false, coverageComplete: true}));
  }
  for (const hours of [58, 20]) recordInIndex(runs, {type: 'resolved', id: CONTEXT, t: ago(hours), test: 'tests/context.test.ts'});
  // One past introspection for each way it can end, oldest first, so that every screen can be opened without waiting.
  const stopped = new AbortController(); const stop: AgentFn = async () => {stopped.abort(); throw new Error('Stopped');};
  for (const [hours, seconds, agent, signal] of [[76, 48, scripted(noChange)], [75, 12, stop, stopped.signal], [52, 95, async () => result({})], [51, 3, async () => {throw new Error('The agent CLI stopped before it replied');}],
    [28, 71, scripted(longAnswer)], [4, 64, scripted(moreEvidence)], [3, 82, scripted(findings)]] as [number, number, AgentFn, AbortSignal?][]) {
    const {id} = await runIntrospection(settings, signal ?? new AbortController().signal, {store, runsRoot: runs, agent});
    const file = join(directory, 'sessions', id, 'manifest.json'); await writeFile(file, JSON.stringify({...JSON.parse(await readFile(file, 'utf8')), created: ago(hours), elapsedSeconds: seconds}));
  }
}

/** Introspection for the demo: sample history, and replies that take turns to show each kind of answer. */
export function demoIntrospection(settings: Settings, wait = 2500): SelfServices {
  const base = join(realpathSync(tmpdir()), `machina-demo-self-${randomUUID()}`); const runs = join(base, 'runs'); let ready: Promise<void> | undefined; let turn = 0;
  const prepare = () => ready ??= (process.once('exit', () => rmSync(base, {recursive: true, force: true})), mkdir(base, {mode: 0o700}).then(() => seed(join(base, 'self'), runs, settings)));
  class DemoStore extends SelfStore {override async read(cutoff?: number, limits?: SelfStateReadLimits) {await prepare(); return super.read(cutoff, limits);}}
  const scripts = [moreEvidence, findings, noChange];
  return {store: new DemoStore(join(base, 'self')), runs, list: async store => {await prepare(); const {listSelfSessions} = await import('../factory/self.js'); return listSelfSessions(store);}, index: async () => {await prepare(); return readIndex(runs);},
    run: (limits, signal, options) => runIntrospection(limits, signal, {...options, runsRoot: runs, agent: scripted(scripts[turn++ % scripts.length], wait)})};
}
