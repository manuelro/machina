import {cp} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import type {z} from 'zod/v4';
import {briefFromContract} from '../factory/brief.js';
import type {AgentFn, ContractPreview} from '../factory/controller.js';
import type {ChatReply, ImprovementSpec, Review, Spec, Submission} from '../factory/messages.js';
import type {AgentRequest, RuntimeResult} from '../runtime/bridge.js';

// Scripted replies that let the real controller, checks and terminal run without
// a model. Both agents claim success in the first cycle. The app's own test fails,
// so the rejection comes from the factory, not from this script.
export const demoRequest = 'A habit tracker: add habits, mark them done today, see streaks, keep data after a reload, and reject blank names';
export const demoImprovement = 'Let me delete a habit, and ask me first so I do not lose a streak by accident';

const spec: z.input<typeof Spec> = {
  overview: {
    title: 'Habit tracker with daily streaks', summary: 'A small habit tracker that runs entirely in the browser. You tick habits off each day to build a streak.',
    stack: ['HTML', 'CSS', 'JavaScript'], reuses_existing_assets: false, assets_note: 'greenfield build',
  },
  criteria: [
    {id: 'AC-01', title: 'Add a habit by name', description: 'A habit can be added and appears in the list', scope: 'change', verification: 'test'},
    {id: 'AC-02', title: 'Mark a habit done today and show its streak', description: 'A habit can be marked done today, and its current streak is shown', scope: 'change', verification: 'test'},
    {id: 'AC-03', title: 'Reject blank names with a message', description: 'Empty or blank names are rejected with a visible message', scope: 'change', verification: 'test'},
    {id: 'AC-04', title: 'Keep habits and streaks after a reload', description: 'Habits are saved in the browser and restored after a reload', scope: 'change', verification: 'source'},
    {id: 'AC-05', title: 'Build as a static app', description: 'npm run build produces a static dist/', scope: 'change', verification: 'build'},
  ],
  assumptions: ["Habits are daily, using your device's local date", 'A streak survives until the end of the next day',
    'Data stays in this browser; no accounts or syncing', 'Not included: editing, deleting, reminders'],
};

const submission = (summary: string, changed: string[]): z.input<typeof Submission> => ({
  status: 'ready_for_review', summary, changed_files: changed, commands: ['npm run build'],
  outcomes: ['The app builds'], gaps: [], question: '', reason: '',
});

const accepted: z.input<typeof Review> = {
  status: 'accepted', issues: [],
  criteria: [
    {id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'addHabit appends the habit, and app.js renders the list after each update.'},
    {id: 'AC-02', verdict: 'met', gap: 'none', evidence: 'toggleDay records the local date, and streak counts consecutive days.'},
    {id: 'AC-03', verdict: 'met', gap: 'none', evidence: 'addHabit throws a message, which app.js shows in the alert under the field.'},
    {id: 'AC-04', verdict: 'met', gap: 'none', evidence: 'app.js writes each update to localStorage and reads it on load.'},
    {id: 'AC-05', verdict: 'met', gap: 'none', evidence: 'The factory ran the build and found dist/index.html.'},
  ],
};

// The chat variant agrees what to leave out, so its contract turns that into a criterion.
const leaveOut = {id: 'AC-06', title: 'Leave out accounts, editing and deleting', description: 'The app has no accounts, syncing, editing, deleting or reminders', scope: 'change', verification: 'source'} as const;
const chattedSpec: z.input<typeof Spec> = {...spec, criteria: [...spec.criteria, leaveOut], assumptions: ["Habits are daily, using your device's local date"]};
const changedSpec: z.input<typeof Spec> = {...spec, criteria: [...spec.criteria, {...leaveOut, title: 'Leave out accounts and syncing', description: 'The app has no accounts and does not sync habits between devices.'}]};
const chattedReview: z.input<typeof Review> = {...accepted, criteria: [...accepted.criteria, {id: 'AC-06', verdict: 'met', gap: 'none', evidence: 'The source has only the add and mark-done actions.'}]};

// The improvement passes in one round, so it stays a quick look at the change plan.
const improvementSpec: z.input<typeof ImprovementSpec> = {
  overview: {
    title: 'Delete habits, with a confirmation', summary: 'The same habit tracker, with a delete button next to each habit.',
    stack: ['HTML', 'CSS', 'JavaScript'], reuses_existing_assets: true, assets_note: 'reuses the existing page, styles and habit rules',
  },
  criteria: [
    {id: 'AC-01', title: 'Delete a habit', description: 'Deleting a habit removes that habit and its history, and leaves every other habit unchanged', scope: 'change', verification: 'test'},
    {id: 'AC-02', title: 'Ask before deleting', description: 'A delete button next to each habit asks for confirmation, and cancelling changes nothing', scope: 'change', verification: 'source'},
    {id: 'AC-03', title: 'Adding, streaks and blank-name checks', description: 'Adding habits, counting streaks and rejecting blank names work as before', scope: 'preservation', verification: 'test'},
    {id: 'AC-04', title: 'Habits already saved in the browser', description: 'The storage key and saved format are unchanged, so existing habits still load', scope: 'preservation', verification: 'source'},
  ],
  assumptions: ['Deleting is permanent; there is no undo', 'One habit is deleted at a time'],
  change_plan: {
    summary: 'Add one rule for removing a habit, then connect it to a button on each row.',
    steps: ['Add removeHabit to the habit rules', 'Add a delete button that asks first', 'Test that only the chosen habit is removed'],
    changes: [
      {title: 'Adds the rule that removes a habit', module: 'Habit rules', paths: ['habits.js'], action: 'modify', description: 'Add removeHabit; existing rules stay as they are'},
      {title: 'Adds a delete button that asks first', module: 'Page', paths: ['app.js', 'style.css'], action: 'modify', description: 'Show a delete button on each row and ask before removing'},
      {title: 'Checks that only the chosen habit goes', module: 'Tests', paths: ['tests/habits.test.mjs'], action: 'modify', description: 'Cover deleting one habit among several'},
    ],
    preserved: ['Saved habits and streaks', 'Current layout and wording'],
    validation: ['npm run build', 'npm run test:factory'],
    risks: ['No test opens the confirmation box. Try deleting a habit yourself.'],
  },
};
const improvementAccepted: z.input<typeof Review> = {
  status: 'accepted', issues: [],
  criteria: [
    {id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'removeHabit filters by id, and its test keeps the other habit.'},
    {id: 'AC-02', verdict: 'met', gap: 'none', evidence: 'app.js returns early when the confirmation is cancelled.'},
    {id: 'AC-03', verdict: 'met', gap: 'none', evidence: 'The existing rules are unchanged and their tests passed.'},
    {id: 'AC-04', verdict: 'met', gap: 'none', evidence: 'app.js still reads and writes the same key and format.'},
  ],
};

/** What the operator "types" in the demo chats, by where the chat starts. */
export const demoChat = {
  idea: ['A habit tracker where I can see my streaks', 'Only after a missed day. Keep it in my browser, no accounts. And no blank names.'],
  contract: ['What happens to my streak if I forget a day?', 'Fine. Please make sure there are no accounts or syncing.'],
  improvement: ['Will deleting one habit affect the others?'],
};
const agreed = briefFromContract({...spec, criteria: spec.criteria as ContractPreview['criteria']});
const agreedImprovement = briefFromContract({...improvementSpec, criteria: improvementSpec.criteria as ContractPreview['criteria']});
const chatReplies: Record<string, z.input<typeof ChatReply>> = {
  [demoChat.idea[0]]: {message: 'Nice and small. Two choices matter: does a streak break as soon as today is unticked, or only after a missed day? And should habits stay in this browser, or follow you between devices? The second needs accounts, which is a much bigger app.',
    brief: {build: 'Habit tracker with daily streaks', must: [{number: 1, text: 'Add habits and mark them done today'}, {number: 2, text: 'Show the current streak'}], keep: [], leave_out: [], open: ['When a streak breaks', 'Where habits are stored']}},
  [demoChat.idea[1]]: {message: 'Good, that keeps it simple. I also suggest leaving out editing, deleting and reminders for now, since you can add them later. Nothing important is open.',
    brief: {build: 'Habit tracker with daily streaks', must: [{number: 1, text: 'Add habits and mark them done today'}, {number: 2, text: 'Show a streak that breaks only after a missed day'},
      {number: 3, text: 'Keep habits in this browser after a reload'}, {number: 4, text: 'Reject blank names'}], keep: [], leave_out: ['Accounts', 'Syncing', 'Editing', 'Deleting', 'Reminders'], open: []}},
  [demoChat.contract[0]]: {message: 'It starts again from zero, but only once the missed day is over, so you have until midnight. The contract already says this, so nothing changes.', brief: agreed},
  [demoChat.contract[1]]: {message: 'The contract only assumed that. I added both to the things to leave out, so the review will check for them.', brief: {...agreed, leave_out: [...agreed.leave_out, 'Accounts', 'Syncing']}},
  [demoChat.improvement[0]]: {message: 'No. Only the habit you confirm is removed, and a test checks that the others keep their streaks.', brief: agreedImprovement},
};

const files = (folder: string) => fileURLToPath(new URL(`../../demo/${folder}/`, import.meta.url));

// Invented, so the cost screens have something to show. Those screens label them as samples.
const samples = {
  chat: {input: 3_200, cached: 0, output: 240, cost: 0.02},
  contract: {input: 8_200, cached: 0, output: 1_100, cost: 0.06},
  builder: {input: 61_000, cached: 38_000, output: 7_400, cost: 0.28},
  review: {input: 17_500, cached: 2_500, output: 1_300, cost: 0.15},
};

/** One scripted conversation. Create a new agent for each run. */
export function demoAgent(script: 'new app' | 'after chat' | 'changed contract' | 'improvement' = 'new app', pause = 1200): AgentFn {
  const steps: {role: 'specifier' | 'builder'; reply: unknown; copy?: string}[] = script === 'improvement' ? [
    {role: 'specifier', reply: improvementSpec},
    {role: 'builder', copy: 'improvement', reply: submission('Each habit now has a delete button that asks first.', ['habits.js', 'app.js', 'style.css', 'tests/habits.test.mjs'])},
    {role: 'specifier', reply: improvementAccepted},
  ] : [
    {role: 'specifier', reply: script === 'after chat' ? chattedSpec : script === 'changed contract' ? changedSpec : spec},
    {role: 'builder', copy: 'first-version', reply: submission('Built the habit tracker with tests for adding, streaks and name checks.',
      ['package.json', 'package-lock.json', 'build.mjs', 'index.html', 'style.css', 'app.js', 'habits.js', 'tests/habits.test.mjs'])},
    {role: 'specifier', reply: script === 'new app' ? accepted : chattedReview},
    {role: 'builder', copy: 'fix', reply: submission('Names are now trimmed before they are checked, so a name made only of spaces is rejected.', ['habits.js'])},
    {role: 'specifier', reply: script === 'new app' ? accepted : chattedReview},
  ];
  let specifierCalls = 0;
  return async (request, options) => {
    const step = steps.shift();
    if (step?.role !== request.role) throw new Error('The demo script does not match the control loop. Update src/demo/agent.ts.');
    const sample = samples[step.copy ? 'builder' : specifierCalls++ ? 'review' : 'contract'];
    return scripted(request, step.reply, sample, pause, options?.signal, async () => {if (step.copy) await cp(files(step.copy), request.workspace, {recursive: true});});
  };
}
/** The scripted side of the demo chat. */
export function demoChatAgent(pause = 1200): AgentFn {
  return async (request, options) => {
    const reply = Object.entries(chatReplies).find(([message]) => request.prompt.trimEnd().endsWith(message))?.[1];
    if (!reply) throw new Error('The demo chat only knows its prepared messages. Update src/demo/agent.ts.');
    return scripted(request, reply, samples.chat, pause, options?.signal);
  };
}
async function scripted(request: AgentRequest, reply: unknown, {input, cached, output, cost}: typeof samples.chat, pause: number, signal?: AbortSignal, work?: () => Promise<void>): Promise<RuntimeResult> {
  const started = Date.now();
  await delay(pause, undefined, {signal});
  await work?.();
  return {version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: cost, reason: null, model: null,
    usage: {input_tokens: 4, cache_read_tokens: cached, cache_write_tokens: input - cached - 4, output_tokens: output},
    artifacts: request.artifacts, elapsed_seconds: (Date.now() - started) / 1000};
}
