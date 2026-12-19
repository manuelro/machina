import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir, chmod, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {sourceBundle, omissionSummary} from '../src/factory/bundle.js';
import {loadPrompts} from '../src/factory/prompts.js';
import {sourceFingerprint, sourceChanges} from '../src/factory/source-state.js';
import {checkBuild, snapshot, checkedCommand} from '../src/factory/check.js';

async function temporary(run: (base: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'machina-check-'));
  try {await run(base);} finally {await rm(base, {recursive:true, force:true});}
}

test('snapshot excludes dependencies, prior builds and credential files; rejects linked/special entries', async () => {
  await temporary(async base => {
    const source=join(base,'workspace'); await mkdir(source);
    for (const name of ['node_modules','.git','dist','.next','.next-codex-collapse-selection','.netlify','.vercel','.cache']) {await mkdir(join(source,name));await writeFile(join(source,name,'excluded'),'no');}
    for (const name of ['.env','.env.local','.npmrc','tsconfig.tsbuildinfo']) await writeFile(join(source,name),'excluded');
    await writeFile(join(source,'app.js'),'original');
    await chmod(join(source,'app.js'), 0o755);
    await snapshot(source,join(base,'snapshot'));
    assert.deepEqual(await readdir(join(base,'snapshot')),['app.js']);
    assert.equal((await stat(join(base,'snapshot','app.js'))).mode & 0o777, 0o755);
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
    for (const directory of ['.next', '.next-agent', 'app', 'components', 'lib']) await mkdir(join(base, directory));
    await writeFile(join(base, '.next', 'index.html'), 'generated cache'.repeat(1000));
    await writeFile(join(base, '.next-agent', 'index.html'), 'custom generated cache'.repeat(1000));
    await writeFile(join(base, 'tsconfig.tsbuildinfo'), 'generated metadata');
    await writeFile(join(base, 'package.json'), '{}');
    await writeFile(join(base, 'AGENTS.md'), 'non-application guidance'.repeat(1000));
    for (const file of ['app/page.tsx', 'components/LoginForm.tsx', 'lib/validateLogin.ts']) await writeFile(join(base, file), 'application logic');
    const bundle = await sourceBundle(base, 500);
    assert.equal(bundle.inventory.some(file => file.startsWith('.next/') || file.startsWith('.next-agent/') || file.endsWith('.tsbuildinfo')), false);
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


test('custom Next cache directories are excluded from snapshots and comparisons, while similarly named files remain source', async () => {
  await temporary(async base => {
    const source = join(base, 'source'); const copy = join(base, 'copy');
    await mkdir(source); await mkdir(join(source, '.next-custom'));
    await writeFile(join(source, '.next-custom', '0.pack'), 'cache');
    await writeFile(join(source, '.next-notes.md'), 'source notes');
    await snapshot(source, copy);
    assert.deepEqual(await readdir(copy), ['.next-notes.md']);
    const fingerprint = await sourceFingerprint(source);
    await writeFile(join(source, '.next-custom', '0.pack'), 'changed cache');
    assert.equal(await sourceFingerprint(source), fingerprint);
    assert.equal(await sourceFingerprint(copy), fingerprint);
    assert.deepEqual(await sourceChanges(copy, source), {added: [], modified: [], removed: []});
    assert.deepEqual((await sourceBundle(source)).inventory, ['.next-notes.md']);
  });
});


test('source context bounds inventory and omission metadata for large legacy projects', async () => {
  await temporary(async base => {
    await mkdir(join(base, 'private')); await mkdir(join(base, 'src'));
    await writeFile(join(base, 'src', 'wordmark.ts'), 'export const wordmark = "light";');
    await Promise.all(Array.from({length: 180}, (_, i) => writeFile(join(base, 'private', `${'archive-'.repeat(12)}${i}.bin`), 'artifact')));
    const bundle = await sourceBundle(base, 6000, ['src/wordmark.ts']);
    assert.equal(bundle.inventory.length, 181); assert.equal(bundle.omitted.length, 180);
    assert.ok(bundle.text.length <= 6000); assert.equal(bundle.used, bundle.text.length);
    assert.match(bundle.text, /paths omitted from this prompt/); assert.match(bundle.text, /export const wordmark/);
    const omissions = omissionSummary(bundle);
    assert.ok(omissions.length < 500); assert.match(omissions, /180/); assert.doesNotMatch(omissions, /archive-archive/);
    const context = (await loadPrompts()).render('existing-app', {source: bundle.text, omissions});
    assert.ok(context.length < 7500);
  });
});


test('follow-up retrieval keeps changed files whole and sends only the requested lines of large dependencies', async () => {
  await temporary(async base => {
    await mkdir(join(base, 'components'));
    const numbered = (name: string, count: number) => Array.from({length: count}, (_, i) => `export const ${name}Line${i + 1} = 'shadow elevation value ${i + 1}';`).join('\n');
    // Shaped like the marquee run: a small changed component, large requested dependencies, and an unrelated file sharing terms.
    await writeFile(join(base, 'components', 'Banner.tsx'), numbered('banner', 90));
    for (const name of ['ButtonBig', 'ConfigBig', 'PhysicsBig']) await writeFile(join(base, 'components', `${name}.tsx`), numbered(name, 900));
    await writeFile(join(base, 'components', 'ShadowTool.tsx'), numbered('shadowTool', 300));
    const changed = ['components/Banner.tsx'];
    const requested = 'AC-02: Retrieve components/ButtonBig.tsx:184-197 and components/ConfigBig.tsx:743-771. Inspect components/PhysicsBig.tsx shadow elevation.';
    const focus = ['components/ButtonBig.tsx', 'components/ConfigBig.tsx', 'components/PhysicsBig.tsx', ...changed];
    const bundle = await sourceBundle(base, 40_000, focus, `Remove the banner shadow\n${requested}`, {pinned: changed, followUp: true});
    const entry = (path: string) => bundle.included.find(item => item.path === path);
    assert.ok(entry('components/Banner.tsx') && !entry('components/Banner.tsx')!.ranges, 'the changed file is sent whole');
    assert.deepEqual(entry('components/ButtonBig.tsx')!.ranges, [{start: 1, end: 11}, {start: 184, end: 197}]);
    assert.deepEqual(entry('components/ConfigBig.tsx')!.ranges, [{start: 1, end: 11}, {start: 743, end: 771}]);
    assert.ok(entry('components/PhysicsBig.tsx'), 'a requested file without line numbers is still excerpted');
    assert.equal(entry('components/ShadowTool.tsx'), undefined, 'unrequested files do not fill the remaining budget');
    assert.ok(bundle.omitted.some(item => item.path === 'components/ShadowTool.tsx' && /not requested/.test(item.reason)));
    assert.ok(bundle.used <= 40_000);
  });
});

test('external context prioritizes source filenames relevant to the requested change', async () => {
  await temporary(async base => {
    await mkdir(join(base, 'tests')); await mkdir(join(base, 'components'));
    await writeFile(join(base, 'tests', 'unrelated.test.ts'), 'unrelated test source '.repeat(12));
    await writeFile(join(base, 'components', 'BrandWordmark.tsx'), 'export const wordmarkColor = "light";');
    const bundle = await sourceBundle(base, 300, [], 'Fix the wordmark color');
    assert.ok(bundle.included.some(file => file.path === 'components/BrandWordmark.tsx'));
    assert.ok(bundle.text.length <= 300);
  });
});

test('changed files outrank broad folders and large-file excerpts include requested branches', async () => {
  await temporary(async base => {
    await mkdir(join(base, 'feature'));
    await writeFile(join(base, 'feature', 'a-panel.ts'), 'const panel = "unrelated";\n'.repeat(400));
    await writeFile(join(base, 'feature', 'helper.ts'), 'export const tone = "light";');
    const large = Array.from({length: 2400}, (_, i) => `// legacy layout section ${i}`).join('\n') + '\nconst heroBackgroundColor = config.surface;\nif (gradientBackedNarrowColumn) return darkStops;\nreturn ensureWordmarkStopsContrast(stops, heroBackgroundColor);\n';
    await writeFile(join(base, 'page.ts'), large);
    const bundle = await sourceBundle(base, 5000, ['feature', 'feature/helper.ts', 'page.ts'], 'wordmark gradientBackedNarrowColumn heroBackgroundColor');
    assert.ok(bundle.included.some(entry => entry.path === 'feature/helper.ts' && !entry.ranges));
    assert.ok(bundle.included.some(entry => entry.path === 'page.ts' && entry.ranges?.some(range => range.start <= 2401 && range.end >= 2401)));
    assert.match(bundle.text, /if \(gradientBackedNarrowColumn\) return darkStops/);
    assert.match(bundle.text, /const heroBackgroundColor = config.surface/);
    assert.match(bundle.text, /omitted lines were not reviewed/); assert.ok(bundle.text.length <= 5000);
  });
});

test('context follows a route re-export to its component and relative helper', async () => {
  await temporary(async base => {
    await mkdir(join(base, 'pages')); await mkdir(join(base, 'components')); await mkdir(join(base, 'logic'));
    await writeFile(join(base, 'pages', 'index.tsx'), "export {default} from './wall';");
    await writeFile(join(base, 'pages', 'wall.tsx'), "import {Header} from '../components/Header'; export default Header;");
    await writeFile(join(base, 'components', 'Header.tsx'), "export const Header = 'render path';");
    const bundle = await sourceBundle(base, 5000, [], 'fix the homepage logo contrast');
    for (const path of ['pages/index.tsx', 'pages/wall.tsx', 'components/Header.tsx']) assert.ok(bundle.included.some(entry => entry.path === path));
    assert.match(bundle.text, /render path/);
  });
});


test('generated app review still includes a complete large application file when it fits', async () => {
  await temporary(async base => {
    const app = '// generated app source\n'.repeat(1500) + 'export const finalBehavior = true;';
    await writeFile(join(base, 'app.js'), app);
    const bundle = await sourceBundle(base);
    assert.ok(bundle.included.some(entry => entry.path === 'app.js' && !entry.ranges));
    assert.match(bundle.text, /finalBehavior = true/);
  });
});
