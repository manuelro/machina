import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, writeFile, readdir, rm, realpath, stat, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createApp, type AgentFn} from '../src/factory/controller.js';
import {externalProjectDirectory} from '../src/factory/external-project.js';
import {loadSavedRun, listSavedApps} from '../src/factory/saved-run.js';
import {openChat} from '../src/factory/chat.js';
import {isVerificationPending} from '../src/factory/review-outcome.js';
import {Settings} from '../src/factory/settings.js';
import type {RuntimeResult} from '../src/runtime/bridge.js';

const settings = Settings.parse({runtime: 'claude', limits: {cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 120, check_seconds: 60, allowance_usd: 5, minimum_call_usd: .25}});
const ok = (reply: unknown): RuntimeResult => ({version: 1, type: 'result', status: 'ok', exit_code: 0, reply, success_terminator: 'result', reported_cost_usd: .01, usage: {}, reason: null, artifacts: '', elapsed_seconds: .01});
const contract = {
  overview: {title: 'Existing application', summary: 'Change the existing value.', stack: ['Python'], reuses_existing_assets: true, assets_note: 'Retain the existing code'},
  criteria: [{id: 'AC-01', description: 'The value becomes two', scope: 'change', verification: 'source'}], assumptions: [],
  change_plan: {summary: 'Update the existing implementation', steps: ['Update value.py'],
    changes: [{module: 'Application', paths: ['value.py'], action: 'modify', description: 'Update the value'}],
    preserved: ['Unrelated source and project configuration'], validation: ['Review the changed source'], risks: []},
};
const submission = {status: 'ready_for_review', summary: 'Updated the value.', changed_files: ['value.py'], commands: [], outcomes: [], gaps: [], question: '', reason: ''};
const accepted = {status: 'accepted', criteria: [{id: 'AC-01', verdict: 'met', gap: 'none', evidence: 'The supplied Python source sets the value to two.'}], issues: []};
async function fixture(run: (project: string, records: string) => Promise<void>) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'machina-external-')));
  const project = join(base, 'project'); const records = join(base, 'records');
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = records;
  try {
    await mkdir(project); await mkdir(records);
    await writeFile(join(project, 'value.py'), 'value = 1\n');
    await writeFile(join(project, '.env'), 'PRIVATE_TEST_SENTINEL');
    await mkdir(join(project, '.git')); await writeFile(join(project, '.git', 'untouched'), 'git state');
    await mkdir(join(project, '.next-custom')); await writeFile(join(project, '.next-custom', '0.pack'), 'generated cache');
    await symlink('value.py', join(project, 'linked.py')); // No need to copy or follow legacy links.
    await run(project, records);
  } finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
}

test('legacy projects are edited in place after approval without copies, commands or npm requirements', async () => fixture(async (project, records) => {
  let call = 0; let approved = false;
  const agent: AgentFn = async request => {
    call++;
    assert.ok(!request.prompt.includes('PRIVATE_TEST_SENTINEL'));
    assert.ok(!request.prompt.includes('generated cache'));
    if (request.role === 'builder') {
      assert.equal(approved, true); assert.equal(request.workspace, project);
      assert.match(request.prompt, /original project directory/);
      await writeFile(join(request.workspace, 'value.py'), 'value = 2\n');
      return ok(submission);
    }
    assert.notEqual(request.workspace, project);
    if (call === 1) {assert.match(request.prompt, /value = 1/); return ok(contract);}
    assert.match(request.prompt, /value = 2/); assert.match(request.prompt, /No project copies/);
    return ok(accepted);
  };
  const report = await createApp('Update the value', settings, new AbortController().signal, () => {}, {
    externalProject: project, agent,
    check: async () => {throw new Error('External projects must not execute factory builds');},
    confirm: async preview => {assert.ok(preview.changePlan); assert.match(await readFile(join(project, 'value.py'), 'utf8'), /value = 1/); approved = true; return true;},
  });
  assert.equal(report.status, 'agent_reviewed', report.reason);
  assert.equal(report.latestWorkspace, project); assert.equal(report.externalProject, project);
  assert.equal(report.buildPassed, null); assert.equal(report.build, null); assert.equal(report.reviewedSource, null);
  assert.equal(report.workspaceMatchesBuild, null); assert.deepEqual(report.checks, []); assert.deepEqual(report.usage?.checks, []);
  assert.match(await readFile(join(project, 'value.py'), 'utf8'), /value = 2/);
  const entries = await readdir(report.runDirectory);
  assert.equal(entries.some(name => name === 'base-source' || name === 'workspace' || /^source-\d+$|^check-\d+$/.test(name)), false);
  assert.equal(report.sourceChanges, undefined); // No whole-project comparison is claimed.
  assert.equal(await readFile(join(project, '.git', 'untouched'), 'utf8'), 'git state');
  assert.equal(await readFile(join(project, '.env'), 'utf8'), 'PRIVATE_TEST_SENTINEL');
  assert.equal((await loadSavedRun(report.report)).externalProject, project);
  const apps = await listSavedApps(); assert.equal(apps.length, 1);
  let next = 0;
  const continuation = await createApp('Continue editing', settings, new AbortController().signal, () => {}, {
    externalProject: (await loadSavedRun(apps[0].file)).externalProject,
    agent: async request => {
      if (request.role === 'builder') {assert.equal(request.workspace, project); return ok(submission);}
      return ok(next++ === 0 ? contract : accepted);
    }, confirm: async () => true,
  });
  assert.equal(continuation.status, 'agent_reviewed', continuation.reason);
  const grouped = await listSavedApps(); assert.equal(grouped.length, 1); assert.equal(grouped[0].versions, 2);
  assert.ok(report.runDirectory.startsWith(records + '/'));
}));

test('cancelling the external contract leaves the original project unchanged and creates no source copies', async () => fixture(async project => {
  let calls = 0;
  const report = await createApp('Update the value', settings, new AbortController().signal, () => {}, {
    externalProject: project, agent: async () => {calls++; return ok(contract);}, confirm: async () => false,
  });
  assert.equal(report.status, 'interrupted'); assert.equal(calls, 1);
  assert.match(await readFile(join(project, 'value.py'), 'utf8'), /value = 1/);
  assert.equal(await stat(join(report.runDirectory, 'base-source')).then(() => true, () => false), false);
}));

test('cancelling a Builder retains its direct edits and records an interrupted result', async () => fixture(async project => {
  const controller = new AbortController(); let calls = 0;
  const report = await createApp('Update the value', settings, controller.signal, () => {}, {
    externalProject: project, agent: async request => {
      if (++calls === 1) return ok(contract);
      await writeFile(join(request.workspace, 'value.py'), 'value = 3\n');
      controller.abort(); throw new Error('Cancelled');
    }, confirm: async () => true,
  });
  assert.equal(report.status, 'interrupted'); assert.equal(report.latestWorkspace, project);
  assert.match(await readFile(join(project, 'value.py'), 'utf8'), /value = 3/);
}));

test('external project chat reads legacy source with no project-run assumptions', async () => fixture(async project => {
  const chat = await openChat({settings, externalProject: project, agent: async request => {
    assert.match(request.prompt, /value = 1/); assert.match(request.prompt, /original project directory/);
    assert.notEqual(request.workspace, project);
    return ok({message: 'We can update the value.', brief: {build: 'Update the existing value', must: [{number: 1, text: 'The value becomes two'}], keep: [], leave_out: [], open: []}});
  }});
  await chat.send('Update the value', new AbortController().signal);
  assert.equal(chat.exchanges.length, 1); await chat.discard();
}));

test('external path validation accepts a legacy directory and rejects relative, missing and overlapping paths', async () => fixture(async (project, records) => {
  assert.equal(await externalProjectDirectory(project), project);
  await assert.rejects(externalProjectDirectory('relative/path'), /absolute/);
  await assert.rejects(externalProjectDirectory(join(project, 'missing')), /unavailable/);
  await assert.rejects(externalProjectDirectory(join(project, 'value.py')), /unavailable/);
  await assert.rejects(externalProjectDirectory(records), /separate/);
  await assert.rejects(externalProjectDirectory(join(project, '..')), /separate/);
}));

test('missing source evidence stops at pending review without inventing a passing build', async () => fixture(async project => {
  let step = 0;
  const report = await createApp('Update the value', settings, new AbortController().signal, () => {}, {
    externalProject: project, confirm: async () => true,
    agent: async () => ok(step++ === 0 ? contract : step === 2 ? submission : {
      status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Necessary source was omitted.'}], issues: [],
    }),
  });
  assert.equal(report.status, 'verification_needed', report.reason); assert.equal(report.buildPassed, null);
  assert.equal(isVerificationPending(report), true); assert.equal(report.cycles_used, 1);
}));

test('execution-based external criteria are rejected before implementation instead of falsely passing', async () => fixture(async project => {
  let calls = 0;
  const report = await createApp('Update the value', settings, new AbortController().signal, () => {}, {
    externalProject: project, agent: async () => {calls++; return ok({...contract, criteria: [{...contract.criteria[0], verification: 'test'}]});},
  });
  assert.equal(report.status, 'error'); assert.equal(calls, 1); assert.match(report.reason, /source review/);
}));

test('a named local source gap triggers one bounded retrieval and review retry without rerunning the Builder', async () => fixture(async project => {
  const lines = Array.from({length: 2600}, (_, i) => `# legacy section ${i}`);
  lines[1700] = 'ACTIVE_BRANCH_VALUE = 2';
  await writeFile(join(project, 'legacy.py'), lines.join('\n'));
  let calls = 0; let builders = 0;
  const events: string[] = [];
  const report = await createApp('Update the value', settings, new AbortController().signal, event => events.push(event.message), {
    externalProject: project, confirm: async () => true,
    agent: async request => {
      calls++;
      if (calls === 1) return ok(contract);
      if (request.role === 'builder') {builders++; await writeFile(join(project, 'value.py'), 'value = 2\n'); return ok(submission);}
      if (calls === 3) return ok({status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Need legacy.py:1690-1710 to establish the active branch.'}], issues: []});
      assert.equal(calls, 4); assert.match(request.prompt, /1701: ACTIVE_BRANCH_VALUE = 2/);
      return ok(accepted);
    },
  });
  assert.equal(report.status, 'agent_reviewed', report.reason); assert.equal(builders, 1); assert.equal(calls, 4);
  assert.equal(report.cycles_used, 1); assert.equal(report.buildPassed, null);
  assert.equal(report.usage?.calls.at(-1)?.stage, 'review');
  assert.ok(events.includes('Retrieving missing source for the reviewer'));
  assert.ok((await readdir(report.runDirectory)).includes('bundle-1-context.yml'));
}));

test('a source retrieval retry that still lacks evidence stops without an unbounded review loop', async () => fixture(async project => {
  await writeFile(join(project, 'legacy.py'), '# legacy module\n'.repeat(3000));
  let calls = 0;
  const report = await createApp('Update the value', settings, new AbortController().signal, () => {}, {
    externalProject: project, confirm: async () => true,
    agent: async request => {
      calls++;
      if (calls === 1) return ok(contract);
      if (request.role === 'builder') return ok(submission);
      return ok({status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', gap: 'source', evidence: 'Need legacy.py:10-20 and missing runtime configuration.'}], issues: []});
    },
  });
  assert.equal(report.status, 'verification_needed'); assert.equal(calls, 4); assert.equal(report.cycles_used, 1);
}));
