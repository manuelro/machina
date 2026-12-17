import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {sourceBundle} from '../src/factory/bundle.js';
import {checkBuild, snapshot, checkedCommand} from '../src/factory/check.js';

async function temporary(run: (base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'machina-check-'));
  try {await run(base);} finally {await rm(base, {recursive:true, force:true});}
}

test('snapshot excludes dependencies, prior builds and credential files; rejects linked/special entries', async () => {
  await temporary(async base => {
    const source=join(base,'workspace'); await mkdir(source);
    for (const name of ['node_modules','.git','dist','.next','.cache']) {await mkdir(join(source,name));await writeFile(join(source,name,'excluded'),'no');}
    for (const name of ['.env','.env.local','.npmrc','tsconfig.tsbuildinfo']) await writeFile(join(source,name),'excluded');
    await writeFile(join(source,'app.js'),'original');
    await snapshot(source,join(base,'snapshot'));
    assert.deepEqual(await readdir(join(base,'snapshot')),['app.js']);
    await writeFile(join(source,'app.js'),'changed');
    assert.equal(await readFile(join(base,'snapshot/app.js'),'utf8'),'original');
    await symlink(join(source,'app.js'),join(source,'linked.js'));
    await assert.rejects(snapshot(source,join(base,'linked-snapshot')),/Unsupported source entry/);
    await symlink(source,join(base,'linked-root'));
    await assert.rejects(snapshot(join(base,'linked-root'),join(base,'root-snapshot')),/Unsupported source directory/);
    await rm(join(source,'linked.js'));
    execFileSync('mkfifo',[join(source,'pipe')]);
    await assert.rejects(snapshot(source,join(base,'special-snapshot')),/Unsupported source entry/);
  });
});

test('real npm install/build run in a separate check directory without dependency lifecycle scripts', async () => {
  await temporary(async base => {
    const workspace=join(base,'workspace');const run=join(base,'run');await mkdir(workspace);await mkdir(run);
    const manifest={name:'machina-check-fixture',version:'1.0.0',scripts:{
      postinstall:'node -e "require(\'node:fs\').writeFileSync(\'lifecycle-ran\',\'bad\')"',
      build:'node build.cjs',
    }};
    await writeFile(join(workspace,'package.json'),JSON.stringify(manifest));
    await writeFile(join(workspace,'package-lock.json'),JSON.stringify({name:manifest.name,version:'1.0.0',lockfileVersion:3,requires:true,packages:{'':{name:manifest.name,version:'1.0.0'}}}));
    await writeFile(join(workspace,'build.cjs'),"const fs=require('node:fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','<h1>fixture</h1>');");
    const result=await checkBuild(workspace,run,30,new AbortController().signal);
    assert.equal(result.passed,true);assert.equal(result.commands.length,2);
    assert.equal(await readFile(join(result.dist!,'index.html'),'utf8'),'<h1>fixture</h1>');
    assert.equal((await readdir(workspace)).includes('dist'),false);
    assert.equal((await readdir(result.snapshot)).includes('dist'),false);
    assert.equal((await readdir(result.directory)).includes('lifecycle-ran'),false);
    assert.deepEqual(result.commands[0].command,['npm','ci','--ignore-scripts','--no-audit','--no-fund']);
  });
});

test('app-caused missing build contract is recorded as a failed check', async () => {
  await temporary(async base => {
    const workspace=join(base,'workspace');const run=join(base,'run');await mkdir(workspace);await mkdir(run);
    const result=await checkBuild(workspace,run,5,new AbortController().signal);
    assert.equal(result.passed,false);assert.match(result.reason,/Missing\/invalid/);assert.deepEqual(result.commands,[]);
  });
});

test('build command strips model credential variables and records timeout and bounded output', async () => {
  await temporary(async base => {
    const prior=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='controlled-test-sentinel';
    try {
      const result=await checkedCommand([process.execPath,'-e',"console.log(JSON.stringify({exposed:Boolean(process.env.OPENAI_API_KEY)}));console.log('x'.repeat(60000));"],base,join(base,'bounded.log'),3,new AbortController().signal);
      assert.equal(result.exit_code,0);assert.ok((await readFile(result.log,'utf8')).length<=50000);
      const env=await checkedCommand([process.execPath,'-e',"console.log(JSON.stringify({exposed:Boolean(process.env.OPENAI_API_KEY)}))"],base,join(base,'env.log'),3,new AbortController().signal);
      assert.equal(JSON.parse(await readFile(env.log,'utf8')).exposed,false);
      const timed=await checkedCommand([process.execPath,'-e','setInterval(()=>{},1000)'],base,join(base,'timeout.log'),.2,new AbortController().signal);
      assert.equal(timed.timed_out,true);assert.notEqual(timed.exit_code,0);
    } finally {if(prior===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=prior;}
  });
});


test('Next build caches do not displace application files in a bounded source bundle', async () => {
  await temporary(async base => {
    for (const directory of ['.next', 'app', 'components', 'lib']) await mkdir(join(base, directory));
    await writeFile(join(base, '.next', 'index.html'), 'generated cache'.repeat(1000));
    await writeFile(join(base, 'tsconfig.tsbuildinfo'), 'generated metadata');
    await writeFile(join(base, 'package.json'), '{}');
    await writeFile(join(base, 'AGENTS.md'), 'non-application guidance'.repeat(1000));
    for (const file of ['app/page.tsx', 'components/LoginForm.tsx', 'lib/validateLogin.ts']) await writeFile(join(base, file), 'application logic');
    const bundle = await sourceBundle(base, 500);
    assert.equal(bundle.inventory.some(file => file.startsWith('.next/') || file.endsWith('.tsbuildinfo')), false);
    for (const file of ['app/page.tsx', 'components/LoginForm.tsx', 'lib/validateLogin.ts']) assert.ok(bundle.included.some(entry => entry.path === file));
    assert.ok(bundle.omitted.some(entry => entry.path === 'AGENTS.md'));
  });
});

test('factory runs focused assertions and typechecking independently, with a separate build outcome', async () => {
  await temporary(async base => {
    const workspace = join(base, 'workspace'); const run = join(base, 'run');
    await mkdir(workspace); await mkdir(run);
    const manifest = {name: 'focused-fixture', version: '1.0.0', scripts: {build: 'node build.cjs', typecheck: 'node -e "process.exit(0)"', 'test:factory': 'node factory.test.cjs'}};
    await writeFile(join(workspace, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(workspace, 'package-lock.json'), JSON.stringify({name: manifest.name, version: '1.0.0', lockfileVersion: 3, packages: {'': {name: manifest.name, version: '1.0.0'}}}));
    await writeFile(join(workspace, 'build.cjs'), "const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','app');");
    await writeFile(join(workspace, 'validator.cjs'), 'module.exports = value => value.trim().length >= 0');
    await writeFile(join(workspace, 'factory.test.cjs'), "const assert=require('node:assert/strict');assert.equal(process.env.CI,'1');const validate=require('./validator.cjs');assert.equal(validate('  '),false,'AC-01 blank input');assert.equal(validate('valid'),true,'AC-01 valid input');");
    const failed = await checkBuild(workspace, run, 30, new AbortController().signal, 1, ['test']);
    assert.equal(failed.buildPassed, true); assert.equal(failed.passed, false);
    assert.equal(failed.checks.find(check => check.kind === 'test')?.passed, false);
    assert.match(await readFile(failed.checks.find(check => check.kind === 'test')!.log!, 'utf8'), /AC-01 blank input/);
    await writeFile(join(workspace, 'validator.cjs'), 'module.exports = value => value.trim().length > 0');
    const passed = await checkBuild(workspace, run, 30, new AbortController().signal, 2, ['test']);
    assert.equal(passed.passed, true); assert.deepEqual(passed.checks.map(check => [check.kind, check.passed]), [['build', true], ['typecheck', true], ['test', true]]);
    assert.equal((await readdir(workspace)).includes('dist'), false);
  });
});

test('a required focused test script cannot silently be skipped', async () => {
  await temporary(async base => {
    const workspace = join(base, 'workspace'); const run = join(base, 'run'); await mkdir(workspace); await mkdir(run);
    await writeFile(join(workspace, 'package.json'), JSON.stringify({name: 'missing-test', version: '1.0.0', scripts: {build: 'node build.cjs'}}));
    await writeFile(join(workspace, 'package-lock.json'), JSON.stringify({name: 'missing-test', version: '1.0.0', lockfileVersion: 3, packages: {'': {name: 'missing-test', version: '1.0.0'}}}));
    await writeFile(join(workspace, 'build.cjs'), "const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','app');");
    const result = await checkBuild(workspace, run, 30, new AbortController().signal, 1, ['test']);
    assert.equal(result.buildPassed, true); assert.equal(result.passed, false);
    assert.match(result.checks.find(check => check.kind === 'test')!.reason, /script is missing/);
  });
});

test('a zero-exit build without a static app entry point cannot be accepted', async () => {
  await temporary(async base => {
    const workspace = join(base, 'workspace'); const run = join(base, 'run'); await mkdir(workspace); await mkdir(run);
    await writeFile(join(workspace, 'package.json'), JSON.stringify({name: 'no-entry', version: '1.0.0', scripts: {build: 'node build.cjs'}}));
    await writeFile(join(workspace, 'package-lock.json'), JSON.stringify({name: 'no-entry', version: '1.0.0', lockfileVersion: 3, packages: {'': {name: 'no-entry', version: '1.0.0'}}}));
    await writeFile(join(workspace, 'build.cjs'), "const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/asset.js','asset only');");
    const result = await checkBuild(workspace, run, 30, new AbortController().signal);
    assert.equal(result.passed, false); assert.equal(result.buildPassed, false); assert.equal(result.dist, null);
    assert.match(result.reason, /static dist\/index.html entry point/);
  });
});
