import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {sourceBundle} from '../src/factory/bundle.js';
import type {RunReport} from '../src/factory/controller.js';

async function project(files: Record<string, string>, run: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'machina-relevance-')));
  try {
    for (const [path, text] of Object.entries(files)) {await mkdir(dirname(join(root, path)), {recursive: true}); await writeFile(join(root, path), text);}
    await run(root);
  } finally {await rm(root, {recursive: true, force: true});}
}

test("context walks honor the project's .gitignore files and .git/info/exclude", async () => project({
  '.gitignore': 'out/\n*.log\nprivate/\n!keep.log\n',
  '.git/info/exclude': 'scratch.ts\n',
  'src/app.ts': 'export const app = 1;',
  'src/.gitignore': 'generated/\n',
  'src/generated/types.ts': 'export type Generated = 1;',
  'src/keep.log': 'kept by a negated rule',
  'debug.log': 'ignored',
  'out/index.html': '<html>build output</html>',
  'private/tmp/cache.json': '{}',
  'scratch.ts': 'local only',
}, async root => {
  const bundle = await sourceBundle(root, 100_000, [], '');
  assert.deepEqual(bundle.inventory, ['.gitignore', 'src/.gitignore', 'src/app.ts', 'src/keep.log']);
}));

test('a project without ignore files keeps the fixed-list inventory', async () => project({
  'src/app.ts': 'export const app = 1;', 'out/index.html': '<html></html>', 'node_modules/x/index.js': '', 'dist/app.js': '',
}, async root => {
  assert.deepEqual((await sourceBundle(root, 100_000, [], '')).inventory, ['out/index.html', 'src/app.ts']);
}));

test('a rare component name outranks hundreds of generic matches, with its import; unrelated files stay out', async () => {
  const files: Record<string, string> = {
    'package.json': '{"name":"site"}',
    'pages/index.tsx': "export default function Home() { return null; }",
    // Deep in the tree and alphabetically last: the old order never reached it.
    // Its rare word is only in its content, not its filename.
    'src/zz/features/hero/deep/HeroStrip.tsx': "import {timing} from './marqueeTiming';\n// The zephyr ticker strip.\nexport function HeroStrip() { return timing; }",
    'src/zz/features/hero/deep/marqueeTiming.ts': 'export const timing = 400;',
  };
  // A broad request: its generic words appear in 320 files.
  for (let i = 0; i < 320; i++) files[`src/aa/sections/section${i}.tsx`] = `// homepage banner section ${i}\n` + 'export const filler = "' + 'x'.repeat(400) + '";\n';
  for (let i = 0; i < 40; i++) files[`src/aa/util/helper${i}.ts`] = `export const helper${i} = ${i};`;
  await project(files, async root => {
    const request = 'Add a floating top banner on the homepage that reuses the zephyr ticker';
    const ranked = await sourceBundle(root, 100_000, [], request);
    const included = ranked.included.map(entry => entry.path);
    assert.deepEqual(included.slice(0, 4), ['package.json', 'pages/index.tsx', 'src/zz/features/hero/deep/HeroStrip.tsx', 'src/zz/features/hero/deep/marqueeTiming.ts']);
    assert.ok(!included.some(path => path.includes('/util/helper')), 'files with no request word are left out');
    assert.ok(ranked.omitted.some(entry => entry.path === 'src/aa/util/helper0.ts' && /not related to the request/.test(entry.reason)));
    assert.ok(ranked.inventory.includes('src/aa/util/helper0.ts'), 'the inventory still lists them');
    const previous = await sourceBundle(root, 100_000, [], request, {ordering: 'previous'});
    assert.ok(!previous.included.some(entry => entry.path.endsWith('HeroStrip.tsx')), 'the previous order spent the budget first');
    assert.ok(ranked.used <= previous.used);
  });
});
