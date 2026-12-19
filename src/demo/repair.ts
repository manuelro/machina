import {execFile} from 'node:child_process';
import {access, cp, mkdir, realpath, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {git} from '../factory/mirror.js';
import type {Bench} from '../factory/repair.js';
import {loadSavedRun} from '../factory/saved-run.js';

const exec = promisify(execFile); const here = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
/**
 * A small stand-in for Machina, so that the demo runs the real Mirror, proof, apply and undo steps without touching
 * this copy. It is outside `runs/`, where a project may not be, and its Mirror starts occupied to show that question.
 */
export async function demoBench(target: string): Promise<Bench> {
  const base = join(await realpath(tmpdir()), `machina-demo-${basename(resolve(target))}`); const original = join(base, 'machina'); const mirror = join(original, 'Mirror'); const ready = join(base, 'ready');
  if (!await access(ready).then(() => true, () => false)) {
    await cp(here('demo/self-heal/machina'), original, {recursive: true}); await symlink(here('node_modules'), join(original, 'node_modules')).catch(() => {}); await git(original, 'init', '-q');
    await mkdir(mirror, {recursive: true}); await writeFile(join(mirror, 'README.md'), 'An older copy, placed here by the demo.\n'); await writeFile(ready, '');
  }
  return {original, mirror, state: join(base, 'mirror.json'),
    suites: async () => [{name: 'TypeScript tests', command: [process.execPath, '--import', 'tsx', '--test', 'tests/*.test.ts']}],
    repeat: async (directory, root, signal) => {
      const source = (await loadSavedRun(directory)).reviewedSource; if (!source) return {state: 'unavailable', text: 'the reviewed source was not saved'};
      const size = Number((await exec(process.execPath, ['--import', 'tsx', 'src/repeat.ts', join(source, 'app.js')], {cwd: root, signal, timeout: 60_000})).stdout);
      return size ? {state: 'failing', size, text: `${size} ${size === 1 ? 'line' : 'lines'} of app.js about saving habits missing`} : {state: 'passing', size, text: 'every one of them supplied'};
    }};
}
