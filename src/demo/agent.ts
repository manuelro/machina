import {cp, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import type {z} from 'zod/v4';
import {briefFromContract} from '../factory/brief.js';
import type {AgentFn, ContractPreview} from '../factory/controller.js';
import type {ChatReply, ImprovementSpec, PostmortemReply, Review, SelfHealReply, Spec, Submission} from '../factory/messages.js';
import type {AgentRequest, RuntimeResult} from '../runtime/bridge.js';

// Scripted replies that let the real controller, checks and terminal run without
// a model. Both agents claim success in the first cycle. The app's own test fails,
// so the rejection comes from the factory, not from this script.
export const demoRequest = 'A habit tracker: add habits, mark them done today, see streaks, keep data after a reload, and reject blank names';
/** The same app, scripted so that the Builder never gets the blank-name rule right. */
export const demoFailing = `${demoRequest} (scripted to fail)`;
/** The same app with one file too large for any review to receive whole: Machina's gap, not the app's. */
export const demoMachinaFault = `${demoRequest} (scripted to show a Machina problem)`;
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

// Both are true of this run: app.js is larger than the whole review budget. Machina first leaves it out, then sends the part that fits.
const wholeApp = {id: 'AC-04', want: 'file', path: 'app.js', name: '', start: 0, end: 0} as const;
const partlyReviewed: z.input<typeof Review> = {status: 'revise', issues: [], criteria: accepted.criteria.map(item => item.id === 'AC-04'
  ? {id: 'AC-04', verdict: 'uncertain', gap: 'source', evidence: 'app.js was not supplied, so I could not check how it saves and restores habits. habits.js holds only the rules for adding habits, marking days and counting streaks; it does not touch browser storage, so saving has to happen in app.js. The factory build and tests passed, but the tests cover habits.js and never reload a page. Three points remain open. First, whether app.js writes after every change or only some of them. Second, whether it reads the saved habits before the first render, so that a streak survives a reload. Third, what it does when nothing was saved or the saved text is not valid. No defect was found in the source I received. Needed: the parts of app.js that read and write localStorage, and the code that runs when the page loads.'} : item), needs: [wholeApp]};
const stillPartly: z.input<typeof Review> = {status: 'revise', issues: [], needs: [wholeApp], criteria: accepted.criteria.map(item => item.id === 'AC-04'
  ? {id: 'AC-04', verdict: 'uncertain', gap: 'source', evidence: 'app.js arrived only in part, because the whole file does not fit in one review. The part I received reads the saved habits when the page loads and writes them after a change. The rest of the file was not supplied, so three points remain open. First, whether a later line writes to the same storage key or clears it. Second, whether anything after that part replaces the saved habits once the page has loaded, so that a streak could be lost. Third, whether an error in the rest of the file could stop the page before it loads. The factory build and tests passed, but the tests cover habits.js and never reload a page. No defect was found in the source I received. Needed: the rest of app.js.'} : item)};
/** One long requirement, as a real contract can have, so the demo shows how the whole text is read. */
const faultSpec: z.input<typeof Spec> = {...spec, criteria: spec.criteria.map(item => item.id === 'AC-04' ? {...item,
  description: 'Every habit and the days it was done are saved in this browser as soon as they change, and restored when the page is opened again, so that a streak after a reload is the same as before it. If nothing was saved yet, or the saved data cannot be read, the app starts with an empty list instead of failing.'} : item)};
/** Adds a long table to app.js, as a real app might have, which makes it larger than the review budget. */
async function growApp(workspace: string): Promise<void> {
  const file = join(workspace, 'app.js'); const rows = Array.from({length: 3000}, (_, index) => `  tip${index + 1}: 'Tip ${index + 1}: small steps count',`);
  await writeFile(file, `${await readFile(file, 'utf8')}\nexport const tips = {\n${rows.join('\n')}\n};\n`);
}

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
  longBuilder: {input: 182_000, cached: 121_000, output: 19_800, cost: 0.75},
  postmortem: {input: 4_100, cached: 0, output: 900, cost: 0.04},
  selfHeal: {input: 21_000, cached: 0, output: 1_400, cost: 0.14},
};

/** One scripted conversation. Create a new agent for each run. */
export function demoAgent(script: 'new app' | 'after chat' | 'changed contract' | 'improvement' | 'failing' | 'machina fault' = 'new app', pause = 1200): AgentFn {
  const steps: {role: 'specifier' | 'builder'; reply: unknown; copy?: string; after?: (workspace: string) => Promise<void>}[] = script === 'improvement' ? [
    {role: 'specifier', reply: improvementSpec},
    {role: 'builder', copy: 'improvement', reply: submission('Each habit now has a delete button that asks first.', ['habits.js', 'app.js', 'style.css', 'tests/habits.test.mjs'])},
    {role: 'specifier', reply: improvementAccepted},
  ] : script === 'machina fault' ? [
    {role: 'specifier', reply: faultSpec},
    {role: 'builder', copy: 'first-version', after: async workspace => {await cp(files('fix'), workspace, {recursive: true}); await growApp(workspace);}, reply: submission('Built the habit tracker with tests for adding, streaks and name checks.',
      ['package.json', 'package-lock.json', 'build.mjs', 'index.html', 'style.css', 'app.js', 'habits.js', 'tests/habits.test.mjs'])},
    {role: 'specifier', reply: partlyReviewed},
    {role: 'specifier', reply: stillPartly},
  ] : script === 'failing' ? [
    {role: 'specifier', reply: spec},
    {role: 'builder', copy: 'first-version', reply: submission('Built the habit tracker with tests for adding, streaks and name checks.',
      ['package.json', 'package-lock.json', 'build.mjs', 'index.html', 'style.css', 'app.js', 'habits.js', 'tests/habits.test.mjs'])},
    {role: 'specifier', reply: accepted},
    // Both repairs treat the symptom the test showed, so the same test keeps failing.
    {role: 'builder', copy: 'wrong-fix-1', reply: submission('A name that is a single space is now rejected.', ['habits.js'])},
    {role: 'specifier', reply: accepted},
    {role: 'builder', copy: 'wrong-fix-2', reply: submission('A name made of two spaces is now rejected too.', ['habits.js'])},
    {role: 'specifier', reply: accepted},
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
    const sample = samples[step.copy ? script === 'failing' ? 'longBuilder' : 'builder' : specifierCalls++ ? 'review' : 'contract'];
    return scripted(request, step.reply, sample, pause, options?.signal, async () => {if (step.copy) await cp(files(step.copy), request.workspace, {recursive: true}); await step.after?.(request.workspace);});
  };
}
/** A scripted postmortem. Its citations come from the real log of the run it explains, so they pass the real check. */
export function demoPostmortemAgent(pause = 1200): AgentFn {
  return async (request, options) => {
    const failed = [...request.prompt.matchAll(/^(events\.jsonl#\d+) .*\bcheck failed:/gm)].map(match => match[1]);
    const end = [...request.prompt.matchAll(/^(events\.jsonl#\d+) .*\bend limit_reached/gm)].map(match => match[1]);
    const reply: z.input<typeof PostmortemReply> = {
      requested: 'A habit tracker that rejects blank names, among other things.', delivered: 'A habit tracker that builds, but still accepts a name made of three spaces.',
      causal_chain: [
        {claim: 'The blank-name test failed on the first version.', basis: 'observed', evidence: failed.slice(0, 1)},
        {claim: 'The same test failed after both repairs.', basis: 'observed', evidence: failed.slice(1, 3)},
        {claim: 'Each repair handled one more exact name instead of trimming the name before checking it.', basis: 'hypothesis', evidence: []},
        {claim: 'The run used its three rounds without passing.', basis: 'observed', evidence: end},
      ],
      contributing: [{claim: 'The reviewer accepted every version, so only the factory test caught the defect.', basis: 'hypothesis', evidence: []}],
      prevention: [{fix: 'When the same test fails twice, tell the Builder to fix the general rule, not the example.', regression_test: 'A scripted run whose repairs each cover one more example must receive that instruction in round 3.'}],
      open_questions: ['Did the Builder read the whole test, or only its last error?'],
    };
    return scripted(request, reply, samples.postmortem, pause, options?.signal);
  };
}
/** Scripted self heal options. Their citations come from the real run and the real source in the prompt. */
export function demoSelfHealAgent(pause = 1200): AgentFn {
  return async (request, options) => {
    const requests = /^source-requests-\d+\.yml$/m.exec(request.prompt)?.[0]; const line = /^(\d+): .*!request && section\.ranges/m.exec(request.prompt)?.[1]; // numbered only in excerpts
    const again = request.prompt.includes('self-heal-history.yml#'); // a second assessment sees the first
    const reply: z.input<typeof SelfHealReply> = {options: [
      {kind: 'fix', title: 'Send excerpts of a file that is too large', confidence: 'high', size: 'small',
        cause: {claim: again ? 'The earlier assessment still holds: the first review leaves out a file that does not fit whole.' : 'For a generated app, the first review leaves out a file that does not fit whole.', basis: 'observed', evidence: [line ? `src/factory/bundle.ts:${line}` : 'src/factory/bundle.ts']},
        disproved_by: 'A first review of this run that received part of app.js.', change: 'Send labeled excerpts of changed files that do not fit, as existing projects already get.',
        files: ['src/factory/bundle.ts', 'tests/context.test.ts'], test: {level: 'offline', description: 'A changed file over the budget must appear as excerpts, not as an omission.'}, risk: 'A reviewer could accept a file after seeing only part of it.'},
      {kind: 'fix', title: 'Split a file that is too large across requests', confidence: 'medium', size: 'medium',
        cause: {claim: 'The reviewer asked for all of app.js twice, and one review can never hold it.', basis: 'observed', evidence: [...(requests ? [requests] : []), 'AC-04']},
        disproved_by: 'A request of this run that returned all of app.js.', change: 'When a whole file does not fit, send the next part of it with each further request.',
        files: ['src/factory/review-source.ts', 'tests/context.test.ts'], test: {level: 'offline', description: 'A file three times the budget must be supplied in full over three requests.'}, risk: 'A large file uses up every request of the round.'},
    ], open_questions: ['Would the reviewer have accepted AC-04 with the whole file?']};
    return scripted(request, reply, samples.selfHeal, pause, options?.signal);
  };
}
/** The one demo option whose repair is scripted. */
export const demoRepairOption = 1;
const repairCriterion = {id: 'AC-01', title: 'Send part of a file that is too large', description: 'A file that does not fit the review budget is sent as a labeled excerpt', scope: 'change', verification: 'source'} as const;
/** Carries out option 1 on the stand-in. Only its replies are scripted: the copy, tests and proof are real. */
export function demoRepairAgent(pause = 1200): AgentFn {
  let calls = 0;
  return async (request, options) => {
    const step = calls++;
    const contract: z.input<typeof ImprovementSpec> = {
      overview: {title: 'Send excerpts of a file that is too large', summary: 'The reviewer gets part of a large file instead of nothing.', stack: ['TypeScript'], reuses_existing_assets: true, assets_note: 'changes one existing function'},
      criteria: [repairCriterion, {id: 'AC-02', title: 'Files that fit', description: 'Files that fit the budget are still sent whole', scope: 'preservation', verification: 'source'}], assumptions: ['The budget itself does not change'],
      change_plan: {summary: 'Change how one file is added to the review packet, and cover it with a test.', steps: ['Send a labeled excerpt when a file does not fit', 'Add a test that fails today'],
        changes: [{title: 'Sends an excerpt instead of nothing', module: 'Review source', paths: ['src/source-packet.ts'], action: 'modify', description: 'Cut the file to the space that is left'},
          {title: 'Covers a file over the budget', module: 'Tests', paths: ['tests/large-file.test.ts'], action: 'add', description: 'Fails today and passes after the change'}],
        preserved: ['Files that fit are sent whole'], validation: ['Machina proves the repair afterwards'], risks: ['A reviewer could accept a file after seeing only part of it']},
    };
    if (request.role === 'builder') return scripted(request, {...submission('Large files are now sent as labeled excerpts.', ['src/source-packet.ts', 'tests/large-file.test.ts']), commands: []}, samples.builder, pause, options?.signal,
      async () => {await cp(files('self-heal/fix'), request.workspace, {recursive: true});});
    return step ? scripted(request, {status: 'accepted', issues: [], criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', impact: 'none', evidence: 'src/source-packet.ts labels and cuts a file that does not fit.'}, {id: 'AC-02', verdict: 'met', gap: 'none', impact: 'none', evidence: 'src/source-packet.ts still adds a fitting file whole.'}]}, samples.review, pause, options?.signal)
      : scripted(request, contract, samples.contract, pause, options?.signal);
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
