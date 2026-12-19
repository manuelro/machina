import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, symlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listPreviewServers, stopPreviewServers, CONTROL_PATH} from '../src/factory/preview-registry.js';
import {createPreviewServer} from '../src/factory/preview.js';

let registry: string;
const previousRegistry = process.env.MACHINA_PREVIEWS_DIR;
test.before(async () => {registry = await mkdtemp(join(tmpdir(), 'machina-preview-registry-')); process.env.MACHINA_PREVIEWS_DIR = registry;});
test.after(async () => {if (previousRegistry === undefined) delete process.env.MACHINA_PREVIEWS_DIR; else process.env.MACHINA_PREVIEWS_DIR = previousRegistry; await rm(registry, {recursive: true, force: true});});

test('preview serves the build and SPA routes, confines symlinks, and closes its listener', async () => {
  const base = await mkdtemp(join(tmpdir(), 'machina-preview-'));
  let preview: Awaited<ReturnType<typeof createPreviewServer>> | undefined;
  try {
    const root = join(base, 'dist'); await mkdir(root);
    await writeFile(join(root, 'index.html'), '<title>Preview fixture</title>');
    await writeFile(join(root, 'app.js'), 'console.log(1)');
    await writeFile(join(base, 'outside.txt'), 'private fixture');
    await symlink(join(base, 'outside.txt'), join(root, 'linked.txt'));
    await mkdir(join(base, 'outside'));
    await writeFile(join(base, 'outside', 'index.html'), 'outside index');
    await symlink(join(base, 'outside'), join(root, 'linked-directory'));
    preview = await createPreviewServer(root);
    for (const route of ['/', '/client/route']) {
      const response: Response = await fetch(preview.url + route);
      assert.equal(response.status, 200); assert.match(await response.text(), /Preview fixture/);
    }
    const asset = await fetch(preview.url + '/app.js');
    assert.equal(asset.status, 200); assert.match(asset.headers.get('content-type')!, /javascript/); await asset.text();
    for (const route of ['/linked.txt', '/linked-directory/']) {
      const response: Response = await fetch(preview.url + route);
      assert.equal(response.status, 403); assert.doesNotMatch(await response.text(), /private fixture|outside index/);
    }
    const missing = await fetch(preview.url + '/missing.js'); assert.equal(missing.status, 404); await missing.text();
    const head = await fetch(preview.url, {method: 'HEAD'}); assert.equal(head.status, 200); assert.equal(await head.text(), '');
    const post = await fetch(preview.url, {method: 'POST'}); assert.equal(post.status, 405); await post.text();
    await preview.close();
    await assert.rejects(fetch(preview.url));
    await assert.rejects(createPreviewServer(join(base, 'missing')));
  } finally {await preview?.close(); await rm(base, {recursive: true, force: true});}
});


test('registry lists multiple sessions and stops one or all without terminating their operator sessions', async () => {
  const base = await mkdtemp(join(tmpdir(), 'machina-preview-manager-'));
  const servers: Awaited<ReturnType<typeof createPreviewServer>>[] = [];
  try {
    await writeFile(join(base, 'index.html'), '<title>managed preview</title>');
    servers.push(await createPreviewServer(base), await createPreviewServer(base));
    const listed = await listPreviewServers(); assert.equal(listed.length, 2);
    assert.ok(listed.every(server => server.reachable));
    assert.ok(listed.every(server => !('token' in server)));
    const forbidden = await fetch(servers[0].url + CONTROL_PATH, {method: 'POST'});
    assert.equal(forbidden.status, 403); await forbidden.text();
    const firstPort = Number(new URL(servers[0].url).port);
    const first = await stopPreviewServers(firstPort); assert.deepEqual(first, {stopped: [firstPort], errors: []});
    await servers[0].closed;
    await assert.rejects(fetch(servers[0].url));
    assert.equal((await listPreviewServers()).length, 1);
    const live = await fetch(servers[1].url); assert.equal(live.status, 200); await live.text();
    const all = await stopPreviewServers('all'); assert.equal(all.stopped.length, 1); assert.deepEqual(all.errors, []);
    await servers[1].closed;
    assert.deepEqual(await listPreviewServers(), []);
    assert.deepEqual(await stopPreviewServers('all'), {stopped: [], errors: []});
  } finally {await Promise.all(servers.map(server => server.close())); await rm(base, {recursive: true, force: true});}
});
