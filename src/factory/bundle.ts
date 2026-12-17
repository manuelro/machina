import {omitSourceEntry} from './source-files.js';
import {readdir, lstat, readFile} from 'node:fs/promises';
import {join, relative, extname, basename} from 'node:path';

// Bounded source bundle for Specifier review. Prioritizes entry points and app
// logic, references (not inlines) large lockfiles, and records every inclusion
// and omission. Never includes dependencies, credentials or raw runtime logs.
export type BundleEntry = {path: string; bytes: number};
export type BundleOmission = {path: string; reason: string};
export type SourceBundle = {
  budget: number; used: number; text: string;
  inventory: string[]; included: BundleEntry[]; omitted: BundleOmission[];
  manifests: string[];
};

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.html', '.htm', '.css',
  '.json', '.md', '.txt', '.svg', '.yml', '.yaml', '.mts', '.cts',
]);
// Lockfiles are machine-generated and large: reference them, do not inline.
const REFERENCE_ONLY = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);

function priority(rel: string, focus: string[] = []): number {
  const name = basename(rel);
  if (name === 'package.json') return 0;
  if (focus.some(path => rel === path || rel.startsWith(path.replace(/\/$/, '') + '/'))) return 1;
  if (/^(tests?|factory-tests)[/\\]/.test(rel) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return 1;
  if (/^(index|main|app)\.[a-z]+$/i.test(name)) return 1;
  if (/^vite\.config\./i.test(name) || /\.config\.[a-z]+$/i.test(name)) return 2;
  if (/^(src|app|pages|components|lib|styles)[/\\]/.test(rel)) return 3;
  if (extname(name) === '.html') return 3;
  return 4;
}

async function walk(root: string, dir: string, files: string[]): Promise<void> {
  for (const name of (await readdir(dir)).sort()) {
    if (omitSourceEntry(name)) continue;
    const full = join(dir, name);
    const info = await lstat(full);
    // Snapshots already exclude deps/VCS/builds; still refuse to follow links.
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await walk(root, full, files);
    else if (info.isFile()) files.push(relative(root, full));
  }
}

/** Assemble a review bundle from a copied source snapshot under a char budget. */
export async function sourceBundle(snapshot: string, budget = 100_000, focus: string[] = []): Promise<SourceBundle> {
  const files: string[] = [];
  await walk(snapshot, snapshot, files);
  const inventory = [...files].sort();
  const manifests = inventory.filter(rel => basename(rel) === 'package.json' || REFERENCE_ONLY.has(basename(rel)));
  const bundle: SourceBundle = {budget, used: 0, text: '', inventory, included: [], omitted: [], manifests};
  const ordered = [...files].sort((a, b) => priority(a, focus) - priority(b, focus) || a.localeCompare(b));
  const sections: string[] = [];
  for (const rel of ordered) {
    const name = basename(rel);
    if (REFERENCE_ONLY.has(name)) {bundle.omitted.push({path: rel, reason: 'lockfile referenced by inventory, not inlined'}); continue;}
    if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase())) {bundle.omitted.push({path: rel, reason: 'non-text or unsupported extension'}); continue;}
    const raw = await readFile(join(snapshot, rel), 'utf8');
    const header = `\n----- ${rel} (${raw.length} chars) -----\n`;
    const cost = header.length + raw.length;
    if (bundle.used + cost > budget) {bundle.omitted.push({path: rel, reason: 'exceeds remaining character budget'}); continue;}
    sections.push(header + raw);
    bundle.used += cost;
    bundle.included.push({path: rel, bytes: raw.length});
  }
  bundle.text = `File inventory (${inventory.length} files):\n${inventory.map(f => `  ${f}`).join('\n')}\n` + sections.join('\n');
  return bundle;
}
