import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, utimes, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadSavedRun} from '../src/factory/saved-run.js';

const report = {status: 'agent_reviewed', reason: 'Accepted', runDirectory: '/old/run',
  transcript: '/old/run/transcript.md', report: '/old/run/report.yml', build: '/old/run/check-1/dist',
  reviewedSource: '/old/run/source-1', latestWorkspace: '/old/run/workspace', review: null, selfReported: null,
  buildPassed: true, cost_usd: null, elapsed_seconds: 1, gaps: ['Behavior unverified'], known_cost_usd: 0,
  unknown_cost_calls: 3, agent_calls: 3, agent_call_limit: 11, cycles_used: 1, cycles_limit: 3,
  questions_used: 0, questions_limit: 2};

test('saved results load by directory, file or latest, relocate paths and reject invalid reports', async () => {
  const base = await mkdtemp(join(tmpdir(), 'machina-saved-'));
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = base;
  try {
    await assert.rejects(loadSavedRun('latest'), /No saved reports/);
    const older = join(base, 'group', 'older'); const latest = join(base, 'latest-run');
    await mkdir(older, {recursive: true}); await mkdir(latest);
    await writeFile(join(older, 'report.yml'), JSON.stringify(report));
    await writeFile(join(latest, 'report.yml'), JSON.stringify(report));
    await utimes(join(older, 'report.yml'), new Date(0), new Date(0));
    const fromDirectory = await loadSavedRun(latest);
    assert.equal(fromDirectory.runDirectory, latest);
    assert.equal(fromDirectory.build, join(latest, 'check-1/dist'));
    assert.equal(fromDirectory.transcript, join(latest, 'transcript.md'));
    assert.deepEqual(await loadSavedRun(join(latest, 'report.yml')), fromDirectory);
    assert.deepEqual(await loadSavedRun('latest'), fromDirectory);
    await writeFile(join(latest, 'report.yml'), 'status: agent_reviewed');
    await assert.rejects(loadSavedRun(latest), /Invalid saved run report/);
  } finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
});

test('project overview uses saved metadata and excludes dependency, credential and linked inventory', async () => {
  const {projectOverview} = await import('../src/factory/project-overview.js');
  const {symlink} = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'machina-overview-'));
  try {
    const source = join(root, 'source-1'); await mkdir(join(source, 'src', 'components'), {recursive: true});
    await mkdir(join(source, 'node_modules')); await mkdir(join(source, 'public'));
    await writeFile(join(source, 'src', 'App.tsx'), 'App');
    await writeFile(join(source, 'src', 'components', 'Card.tsx'), 'Card');
    await writeFile(join(source, 'public', 'brand.svg'), '<svg/>');
    await writeFile(join(source, '.env'), 'private fixture');
    await writeFile(join(source, 'node_modules', 'dependency.js'), 'omitted');
    await symlink(join(source, 'node_modules'), join(source, 'linked'));
    await writeFile(join(root, 'spec.yml'), JSON.stringify({overview: {summary: 'Existing card app.', stack: ['React']}}));
    const info = await projectOverview({...report, status: 'agent_reviewed', runDirectory: root, reviewedSource: source});
    assert.equal(info.summary, 'Existing card app.'); assert.deepEqual(info.stack, ['React']);
    assert.deepEqual(info.modules, ['public/brand.svg', 'src/App.tsx', 'src/components/']); assert.equal(info.plan, undefined);
    const missing = await projectOverview({...report, status: 'interrupted', runDirectory: root, latestWorkspace: join(root, 'missing')});
    assert.match(missing.note, /unavailable/);
  } finally {await rm(root, {recursive: true, force: true});}
});

test('saved apps group improvements, exclude requests without apps, and support keeping one app without deleting history', async () => {
  const {listSavedApps, keepOnlySavedApp} = await import('../src/factory/saved-run.js');
  const base = await mkdtemp(join(tmpdir(), 'machina-app-library-'));
  const previous = process.env.FACTORY_RUNS_DIR; process.env.FACTORY_RUNS_DIR = base;
  try {
    async function make(name: string, options: {parent?: string; generated?: boolean; accepted?: boolean; pending?: boolean; modified: number}) {
      const root = join(base, name); const source = join(root, 'workspace'); await mkdir(source, {recursive: true});
      if (options.generated !== false) {
        await writeFile(join(source, 'package.json'), JSON.stringify({name: name === 'original' ? 'login-popup' : 'habit-tracker'}));
        await writeFile(join(source, 'index.html'), '<title>app</title>');
      }
      const file = join(root, 'report.yml');
      await writeFile(file, JSON.stringify({...report, status: options.pending ? 'verification_needed' : options.accepted === false ? 'error' : 'agent_reviewed',
        ...(options.pending ? {review: {status: 'revise', criteria: [{id: 'AC-01', verdict: 'uncertain', evidence: 'Browser unavailable'}], issues: []}, verificationNeeded: [{id: 'AC-01', description: 'Check focus', evidence: 'Browser unavailable'}]} : {}),
        runDirectory: root, latestWorkspace: source, reviewedSource: source, buildPassed: options.accepted !== false,
        ...(options.parent ? {baseApp: {runDirectory: options.parent, source: join(options.parent, 'workspace')}} : {})}));
      await utimes(file, new Date(options.modified), new Date(options.modified));
      return root;
    }
    const original = await make('original', {modified: 1000});
    const revision = await make('edit-request', {parent: original, modified: 2000});
    const failed = await make('failed-edit-request', {parent: revision, accepted: false, modified: 3000});
    const other = await make('other', {modified: 1500});
    await make('contract-only', {generated: false, accepted: false, modified: 4000});
    const apps = await listSavedApps();
    assert.equal(apps.length, 2); assert.equal(apps[0].name, 'Login Popup');
    assert.equal(apps[0].file, join(revision, 'report.yml')); assert.equal(apps[0].versions, 3);
    assert.equal(apps[1].name, 'Habit Tracker');
    await keepOnlySavedApp(original, 'Login Popup');
    const kept = await listSavedApps(); assert.equal(kept.length, 1); assert.equal(kept[0].projectDirectory, original);
    for (const directory of [original, revision, failed, other]) assert.ok((await stat(join(directory, 'report.yml'))).isFile());
    const pending = await make('pending-browser-checks', {parent: revision, pending: true, modified: 4500});
    const current = (await listSavedApps())[0];
    assert.equal(current.file, join(pending, 'report.yml')); assert.equal(current.name, 'Login Popup');
    assert.equal(current.verificationPending, true);
    await make('future-app', {modified: 5000});
    assert.equal((await listSavedApps()).length, 2); // future generated apps are still discoverable
  } finally {
    if (previous === undefined) delete process.env.FACTORY_RUNS_DIR; else process.env.FACTORY_RUNS_DIR = previous;
    await rm(base, {recursive: true, force: true});
  }
});
