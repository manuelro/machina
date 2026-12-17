import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspaceMatchesBuild} from '../src/factory/source-state.js';

test('checked snapshots are compared to current source and assets, excluding build caches and dependencies', async () => {
  const base = await mkdtemp(join(tmpdir(), 'machina-source-state-'));
  const latest = join(base, 'workspace'); const checked = join(base, 'source-1');
  try {
    for (const root of [latest, checked]) {
      await mkdir(join(root, 'public'), {recursive: true});
      await writeFile(join(root, 'app.tsx'), 'saved code'); await writeFile(join(root, 'public', 'logo.png'), new Uint8Array([0, 255, 1]));
    }
    await mkdir(join(latest, '.next')); await writeFile(join(latest, '.next', 'generated.js'), 'cache');
    await mkdir(join(latest, 'node_modules')); await writeFile(join(latest, '.env'), 'private fixture');
    assert.equal(await workspaceMatchesBuild(latest, checked), true);
    await writeFile(join(latest, 'app.tsx'), 'new unchecked revision');
    assert.equal(await workspaceMatchesBuild(latest, checked), false);
    await writeFile(join(latest, 'app.tsx'), 'saved code'); await writeFile(join(latest, 'public', 'logo.png'), new Uint8Array([0, 254, 1]));
    assert.equal(await workspaceMatchesBuild(latest, checked), false);
    assert.equal(await workspaceMatchesBuild(latest, join(base, 'missing')), null);
    assert.equal(await workspaceMatchesBuild(latest, null), null);
    await symlink(join(latest, 'app.tsx'), join(latest, 'link.tsx'));
    assert.equal(await workspaceMatchesBuild(latest, checked), null);
  } finally {await rm(base, {recursive: true, force: true});}
});
