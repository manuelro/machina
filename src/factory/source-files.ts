import ignore, {type Ignore} from 'ignore';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
// Generated framework output must not displace application code in planning or review.
const omitted = new Set(['node_modules', '.git', 'dist', '.next', '.netlify', '.vercel', '.cache', '.npm', '.venv', '__pycache__', '.npmrc']);
export function omitSourceEntry(name: string, directory = false): boolean {
  return omitted.has(name) || (directory && name.startsWith('.next-')) || name === '.env' || name.startsWith('.env.') || name.endsWith('.tsbuildinfo');
}


/** One directory's ignore rules; `base` is that directory relative to the project root ('' for the root). */
export type IgnoreLevel = {base: string; rules: Ignore};
const IGNORE_FILE_LIMIT = 1_000_000;
async function rulesFrom(paths: string[]): Promise<Ignore | undefined> {
  const texts: string[] = [];
  for (const path of paths) {
    try {const text = await readFile(path, 'utf8'); if (text.length <= IGNORE_FILE_LIMIT) texts.push(text);}
    catch { /* No such file: no rules from it. */ }
  }
  return texts.length ? ignore().add(texts.join('\n')) : undefined;
}

/**
 * The ignore rules that apply inside `directory` (relative to `root`): those of its
 * parents plus its own `.gitignore`. At the root, `.git/info/exclude` applies too.
 * Only these files are read; no Git command runs.
 */
export async function ignoreLevels(root: string, directory: string, parents: IgnoreLevel[] = []): Promise<IgnoreLevel[]> {
  const own = await rulesFrom(directory ? [join(root, directory, '.gitignore')] : [join(root, '.git', 'info', 'exclude'), join(root, '.gitignore')]);
  return own ? [...parents, {base: directory, rules: own}] : parents;
}

/** Git's precedence: the deepest matching rule wins, and a negated rule (`!keep.ts`) re-includes a path. */
export function ignoredByRules(levels: IgnoreLevel[], path: string, directory: boolean): boolean {
  let ignored = false;
  for (const level of levels) {
    const relative = level.base ? path.slice(level.base.length + 1) : path;
    if (!relative || (level.base && !path.startsWith(level.base + '/'))) continue;
    const result = level.rules.test(directory ? relative + '/' : relative);
    if (result.ignored) ignored = true; else if (result.unignored) ignored = false;
  }
  return ignored;
}
