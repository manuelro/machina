import {realpath, stat} from 'node:fs/promises';
import {isAbsolute, resolve, sep} from 'node:path';
import {runsDirectory} from './settings.js';

/** Resolve the operator's directory without writing to it or making agent calls. */
export async function externalProjectDirectory(input: string, records = runsDirectory()): Promise<string> {
  const path = input.trim();
  if (!isAbsolute(path)) throw new Error('Enter an absolute project path.');
  let root: string;
  try {root = await realpath(path); if (!(await stat(root)).isDirectory()) throw new Error();}
  catch {throw new Error('Project directory does not exist or is unavailable.');}
  const runs = await realpath(records).catch(() => resolve(records));
  if (root === runs || root.startsWith(runs + sep) || runs.startsWith(root + sep)) {
    throw new Error('The project and Machina run records must be in separate directories.');
  }
  return root;
}
