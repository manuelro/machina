import {omitSourceEntry, ignoreLevels, ignoredByRules, type IgnoreLevel} from './source-files.js';
import {readdir, lstat, readFile} from 'node:fs/promises';
import {join, relative, extname, basename} from 'node:path';
import {createHash} from 'node:crypto';
import {contextTerms, contextSymbols, importsOf, relatedSourceFiles, sourceSection, requestedSourceRanges, missingSourceRanges, symbolWindows, SYMBOL_WINDOWS, type SourceRange, type SourceSection} from './source-context.js';

// Bounded source bundle for Specifier review. Prioritizes entry points and app
// logic, references (not inlines) large lockfiles, and records every inclusion
// and omission. Never includes dependencies, credentials or raw runtime logs.
/**
 * `sha256` is of the whole file as read, so a later reader can tell whether the file has changed since.
 * `symbolRanges` are the supplied excerpts around symbols a reviewer named.
 */
export type BundleEntry = {path: string; bytes: number; sha256: string; ranges?: SourceRange[]; missingRanges?: SourceRange[]; symbolRanges?: SourceRange[]};
export type BundleOmission = {path: string; reason: string; missingRanges?: SourceRange[]; missingSymbols?: string[]};
export type SourceBundle = {
  budget: number; used: number; text: string;
  inventory: string[]; included: BundleEntry[]; omitted: BundleOmission[];
  manifests: string[];
};

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.html', '.htm', '.css',
  '.json', '.md', '.txt', '.svg', '.yml', '.yaml', '.mts', '.cts',
  '.py', '.php', '.rb', '.go', '.rs', '.java', '.cs', '.c', '.h', '.cpp',
  '.vue', '.svelte', '.sql', '.sh', '.toml', '.xml', '.kt', '.swift',
]);
// Lockfiles are machine-generated and large: reference them, do not inline.
const REFERENCE_ONLY = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml']);
/** Whether a file's text may be sent at all. */
export const sendable = (path: string) => TEXT_EXTENSIONS.has(extname(path).toLowerCase()) && !REFERENCE_ONLY.has(basename(path));

function priority(rel: string, focus: string[] = [], terms: string[] = []): number {
  const name = basename(rel);
  if (focus.includes(rel)) return -1;
  if (rel === 'package.json') return 0;
  if (focus.some(path => rel.startsWith(path.replace(/\/$/, '') + '/'))) return .5;
  if (extname(name) !== '.md' && terms.some(term => name.toLowerCase().includes(term))) return .75;
  if (/^(tests?|factory-tests)[/\\]/.test(rel) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return 1;
  if (/^(index|main|app)\.[a-z]+$/i.test(name)) return 1;
  if (/^vite\.config\./i.test(name) || /\.config\.[a-z]+$/i.test(name)) return 2;
  if (/^(src|app|pages|components|lib|styles)[/\\]/.test(rel)) return 3;
  if (extname(name) === '.html') return 3;
  return 4;
}

/** The fixed list is the baseline; a project's own `.gitignore` files and `.git/info/exclude` remove the rest. */
async function walk(root: string, dir: string, files: string[], parents: IgnoreLevel[] = []): Promise<void> {
  const base = relative(root, dir);
  const levels = await ignoreLevels(root, base, parents);
  for (const name of (await readdir(dir)).sort()) {
    if (omitSourceEntry(name)) continue;
    const full = join(dir, name);
    const info = await lstat(full);
    if (omitSourceEntry(name, info.isDirectory())) continue;
    // Snapshots already exclude deps/VCS/builds; still refuse to follow links.
    if (info.isSymbolicLink()) continue;
    if (ignoredByRules(levels, base ? `${base}/${name}` : name, info.isDirectory())) continue;
    if (info.isDirectory()) await walk(root, full, files, levels);
    else if (info.isFile()) files.push(relative(root, full));
  }
}

/**
 * pinned: files sent whole before any other file is sized (the changed files under review).
 * followUp: a reviewer named what it needs. Only pinned and focus files are sent, and files named
 * with path:start-end are sent as those lines rather than padded excerpts. The budget is a ceiling, not a target.
 * symbols: names that reviewer gave and the focus files to search. With followUp, room left after every line range goes to
 * bounded excerpts around them.
 * required: with followUp, the lines of each focus file that the review cannot do without ('whole' for a complete file). They
 * are given space before the path list and everything else.
 * proof: the part of `required` that supports finished verdicts. When not everything fits, it is placed first.
 * optional: with required, earlier excerpts worth repeating only if space is left. They are never reported as missing.
 */
export type BundleOptions = {pinned?: string[]; followUp?: boolean; required?: Map<string, SourceRange[] | 'whole'>; proof?: Map<string, SourceRange[] | 'whole'>; optional?: Map<string, SourceRange[]>; symbols?: {names: string[]; paths: string[]}; /** Planning may include the existing bounded import walk, without filling the packet with unrelated files. */ related?: boolean; /** 'previous' restores the order used before relevance ranking, for comparison. */ ordering?: 'ranked' | 'previous'};
const PINNED_LIMIT = 40_000;
/** The most one symbol excerpt may add, so very long lines cannot use up the packet. */
const SYMBOL_WINDOW_LIMIT = 8_000;
/** Content scanned for ranking; files past it are scored by their path alone. */
const SCAN_LIMIT = 64_000_000;
const NEIGHBOR_SOURCES = 10;

/**
 * How specific the request's words are to each file. A term adds its inverse document
 * frequency, ln(1 + files / files containing it), when it appears in the file's path
 * or content, so a rare word such as a component name outweighs one found everywhere.
 * A file with no request word scores 0. Files imported by, or importing, one of the
 * ten best-scored files get half of that file's score, if that is more than their own.
 */
export async function relevanceScores(inventory: string[], terms: string[], read: (path: string) => Promise<string | undefined>): Promise<Map<string, number>> {
  const texts = new Map<string, string>(); let scanned = 0;
  for (const path of inventory) {
    if (scanned > SCAN_LIMIT || !TEXT_EXTENSIONS.has(extname(path).toLowerCase()) || REFERENCE_ONLY.has(basename(path))) continue;
    const raw = await read(path); if (raw === undefined) continue;
    scanned += raw.length; texts.set(path, raw);
  }
  const contents = new Map(inventory.map(path => [path, texts.get(path)?.toLowerCase() ?? '']));
  const scores = new Map<string, number>(inventory.map(path => [path, 0]));
  for (const term of terms) {
    const paths = inventory.filter(path => path.toLowerCase().includes(term) || contents.get(path)!.includes(term));
    if (!paths.length) continue;
    // Squared, so one rare word outweighs several common ones.
    const weight = Math.log(1 + inventory.length / paths.length) ** 2;
    for (const path of paths) scores.set(path, scores.get(path)! + weight * (path.toLowerCase().includes(term) ? 2 : 1));
  }
  // Notes and plans mention many things without implementing them.
  for (const path of inventory) if (/\.(md|txt)$/i.test(path)) scores.set(path, scores.get(path)! / 4);
  const files = new Set(inventory);
  const imports = new Map([...texts].filter(([path]) => /\.[cm]?[jt]sx?$/.test(path)).map(([path, raw]) => [path, importsOf(path, raw, files)] as const));
  const top = [...scores].filter(([, score]) => score > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, NEIGHBOR_SOURCES);
  const neighborScores = new Map<string, number>();
  for (const [source, score] of top) {
    const neighbors = [...(imports.get(source) ?? []), ...[...imports].filter(([, targets]) => targets.includes(source)).map(([path]) => path)];
    for (const neighbor of neighbors) neighborScores.set(neighbor, Math.max(neighborScores.get(neighbor) ?? 0, score / 2));
  }
  for (const [path, score] of neighborScores) scores.set(path, Math.max(scores.get(path)!, score));
  return scores;
}

/** Assemble a review bundle from a copied source snapshot under a char budget. */
export async function sourceBundle(snapshot: string, budget = 100_000, focus: string[] = [], request = '', options: BundleOptions = {}): Promise<SourceBundle> {
  if (!Number.isInteger(budget) || budget < 1) throw new Error('Source context budget must be a positive integer.');
  const files: string[] = [];
  await walk(snapshot, snapshot, files);
  const inventory = [...files].sort();
  const manifests = inventory.filter(rel => basename(rel) === 'package.json' || REFERENCE_ONLY.has(basename(rel)));
  const bundle: SourceBundle = {budget, used: 0, text: '', inventory, included: [], omitted: [], manifests};
  const terms = contextTerms(request); const symbols = contextSymbols(request);
  const rawCache = new Map<string, string | undefined>();
  const read = async (rel: string) => {
    if (rawCache.has(rel)) return rawCache.get(rel);
    let raw: string | undefined;
    try {
      const info = await lstat(join(snapshot, rel));
      if (info.isFile() && !info.isSymbolicLink() && info.size <= 2_000_000) raw = await readFile(join(snapshot, rel), 'utf8');
    } catch { /* Missing or inaccessible files remain explicit context omissions. */ }
    rawCache.set(rel, raw); return raw;
  };
  const entryPoints = inventory.filter(path => /^(?:(?:src\/)?(?:index|main|app)\.[cm]?[jt]sx?|(?:src\/)?pages\/index\.[jt]sx?|(?:src\/)?app\/page\.[jt]sx?)$/.test(path));
  const matching = inventory.filter(path => TEXT_EXTENSIONS.has(extname(path)) && terms.some(term => basename(path).toLowerCase().includes(term)) && !/\.(md|txt)$/.test(path));
  // Contract and chat context: the files the request concerns first, and nothing it doesn't concern.
  const ranked = Boolean(request) && !focus.length && options.ordering !== 'previous';
  const scores = ranked ? await relevanceScores(inventory, terms, read) : new Map<string, number>();
  // The entry routes' import walk still follows, after the scored files, for requests whose words the code doesn't use.
  const routes = ranked ? await relatedSourceFiles(inventory, entryPoints, read) : [];
  const tier = (path: string) => path === 'package.json' ? 0 : entryPoints.includes(path) ? 1 : (scores.get(path) ?? 0) > 0 ? 2 : routes.includes(path) ? 2.5 : 3;
  const related = !ranked && (request || focus.length) ? await relatedSourceFiles(inventory, [...focus.filter(path => files.includes(path)), ...entryPoints, ...matching], read) : [];
  const pinned = new Set((options.pinned ?? []).filter(path => files.includes(path)));
  const rank = (path: string) => pinned.has(path) ? -2 : Math.min(priority(path, focus, terms), related.includes(path) ? .25 : Infinity);
  const ordered = ranked
    ? [...files].sort((a, b) => tier(a) - tier(b) || (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a.localeCompare(b))
    : [...files].sort((a, b) => rank(a) - rank(b) || focus.indexOf(a) - focus.indexOf(b) || a.localeCompare(b));
  // As many leading files get a large share, and excerpts when too big, as the import walk used to mark important.
  const leading = new Set(ranked ? ordered.filter(path => tier(path) < 3 && TEXT_EXTENSIONS.has(extname(path).toLowerCase())).slice(0, 24) : []);
  // The path list is prompt content too. Keep the complete inventory for local
  // path validation, but send only a bounded selection to the model.
  const listPaths = (pathBudget: number) => {
    const paths: string[] = []; let pathChars = 0;
    for (const rel of ordered) {
      const line = `  ${rel}\n`;
      if (pathChars + line.length > pathBudget) continue;
      paths.push(line); pathChars += line.length;
    }
    const note = paths.length < inventory.length ? `(${inventory.length - paths.length} other paths omitted from this prompt; inventory is incomplete.)\n` : '';
    return (`File inventory (${inventory.length} files):\n` + paths.join('') + note).slice(0, budget);
  };
  const pathBudget = Math.min(10_000, Math.floor(budget * .15));
  // Leave room to tell the reviewer exactly which requested spans could not fit.
  const contentBudget = budget - (options.followUp ? Math.min(2000, Math.floor(budget * .1)) : 0);
  const exactFiles = ordered.filter(path => focus.includes(path) && !pinned.has(path) && TEXT_EXTENSIONS.has(extname(path)) && !REFERENCE_ONLY.has(basename(path)));
  const required = options.followUp ? options.required : undefined;
  const requiredRanges = new Map<string, SourceRange[]>();
  /** Every line asked for in a file, required ones first. Without required ranges, just the lines the request cites. */
  const requestedLines = (path: string) => {
    const first = requiredRanges.get(path) ?? [];
    return [...first, ...requestedSourceRanges(path, request).filter(range => missingSourceRanges([range], first).length)];
  };
  // Sections holding requested lines, sized before any optional content. `heldChars` is the space kept for those not yet added.
  const held = new Map<string, SourceSection>(); let heldChars = 0;
  const heldSize = (path: string) => held.get(path)?.text.length ?? 0;
  const renderLines = (path: string, raw: string, ranges: SourceRange[], limit: number) => {
    const exact = sourceSection(path, raw, Infinity, [], ranges, [], 'exact');
    if (!exact) return undefined;
    // A small file can be shorter whole than as numbered lines.
    const whole = required?.get(path) === 'whole';
    const full = whole || raw.length <= 8_000 ? sourceSection(path, raw, Infinity, []) : undefined;
    const needed = full && (whole || full.text.length <= exact.text.length) ? full : exact;
    return needed.text.length <= limit ? needed : sourceSection(path, raw, limit, [], ranges, [], 'exact');
  };
  const hold = (path: string, raw: string, ranges: SourceRange[], limit: number) => {
    const old = held.get(path);
    if (limit <= heldSize(path) || (old && !old.ranges)) return;
    const next = renderLines(path, raw, [...(old?.ranges ?? []), ...ranges], limit);
    if (!next || (old?.ranges && missingSourceRanges(old.ranges, next.ranges).length)) return;
    heldChars += next.text.length - heldSize(path); held.set(path, next);
  };
  const shortestList = required ? listPaths(0).length : 0;
  if (required) {
    const needs: {path: string; raw: string; ranges: SourceRange[]; size: number}[] = [];
    for (const path of exactFiles) {
      const lines = required.get(path); const raw = lines?.length ? await read(path) : undefined;
      if (!lines || raw === undefined) continue;
      const ranges = lines === 'whole' ? [{start: 1, end: raw.split('\n').length}] : lines;
      requiredRanges.set(path, ranges);
      const size = renderLines(path, raw, ranges, Infinity)?.text.length;
      if (size) needs.push({path, raw, ranges, size});
    }
    // Other cited lines may still go missing, so keep room for the short notice that says so.
    const others = exactFiles.some(path => missingSourceRanges(requestedSourceRanges(path, request), requiredRanges.get(path) ?? []).length);
    if (needs.reduce((sum, need) => sum + need.size, 0) <= budget - shortestList - (others ? 200 : 0)) {
      for (const {path, raw, ranges, size} of needs) hold(path, raw, ranges, size);
    } else {
      // Too much for the budget: files that need less than an even share get all of it, and the larger ones split the rest.
      const space = contentBudget - shortestList;
      needs.sort((a, b) => a.size - b.size);
      // Losing what a finished verdict rests on would make the whole retrieval useless, so that goes in before any new source.
      for (const {path, raw} of needs) {
        const proof = options.proof?.get(path); if (!proof) continue;
        const ranges = proof === 'whole' ? [{start: 1, end: raw.split('\n').length}] : proof; const size = renderLines(path, raw, ranges, Infinity)?.text.length;
        if (size && size <= space - heldChars) hold(path, raw, ranges, size);
      }
      for (const [index, {path, raw, ranges}] of needs.entries()) hold(path, raw, ranges, heldSize(path) + Math.floor((space - heldChars) / (needs.length - index)));
      for (const {path, raw, ranges} of needs) hold(path, raw, ranges, heldSize(path) + space - heldChars);
    }
  }
  const preamble = listPaths(required ? Math.min(pathBudget, Math.max(0, contentBudget - heldChars - shortestList)) : pathBudget);
  bundle.used = preamble.length;
  if (required) for (const path of exactFiles) {
    // Lines cited elsewhere in the request come after the required ones, but before padding.
    const ranges = requestedLines(path); const raw = ranges.length ? await read(path) : undefined;
    if (raw !== undefined) hold(path, raw, ranges, heldSize(path) + contentBudget - bundle.used - heldChars);
  }
  const sections: string[] = [];
  const recordPartial = (path: string, raw: string, ranges?: SourceRange[]) => {
    if (ranges && missingSourceRanges([{start: 1, end: raw.split('\n').length}], ranges).length) {
      bundle.omitted.push({path, reason: 'partial source; only labeled line ranges are supplied'});
    }
  };
  const weights = new Map(await Promise.all(exactFiles.map(async path => [path, Math.min(24_000, (await lstat(join(snapshot, path))).size + path.length + 120)] as const)));
  let weightRemaining = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  // With required ranges, leftover space is split evenly between the files that can still use it.
  let expandable = exactFiles.filter(path => !held.has(path) || held.get(path)!.ranges).length;
  for (const rel of ordered) {
    const name = basename(rel);
    if (REFERENCE_ONLY.has(name)) {bundle.omitted.push({path: rel, reason: 'lockfile referenced by inventory, not inlined'}); continue;}
    if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase())) {bundle.omitted.push({path: rel, reason: 'non-text or unsupported extension'}); continue;}
    if (ranked && tier(rel) === 3) {bundle.omitted.push({path: rel, reason: 'not related to the request: no request term, and not on an entry route'}); continue;}
    const own = held.get(rel);
    heldChars -= own?.text.length ?? 0;
    const remaining = contentBudget - bundle.used - heldChars;
    if (!own && remaining < 100) {bundle.omitted.push({path: rel, reason: 'exceeds remaining character budget'}); continue;}
    const isPinned = pinned.has(rel);
    const exact = focus.includes(rel) || isPinned;
    if (options.followUp && !exact && !(options.related && related.includes(rel))) {bundle.omitted.push({path: rel, reason: 'not requested for this follow-up review'}); continue;}
    const weight = weights.get(rel) ?? 0;
    const spare = Math.max(0, remaining - (own?.text.length ?? 0));
    const share = isPinned ? Math.min(PINNED_LIMIT, remaining) : exact && required ? (own?.text.length ?? 0) + Math.min(24_000, spare, Math.max(1500, Math.floor(spare / Math.max(1, expandable)))) : exact ? Math.min(24_000, remaining, Math.max(Math.min(weight, 1500), Math.floor(remaining * weight / Math.max(1, weightRemaining)))) : 16_000;
    if (exact && !isPinned) weightRemaining -= weight;
    if (exact && !isPinned && (!own || own.ranges)) expandable--;
    const important = exact || related.includes(rel) || matching.includes(rel) || (ranked && leading.has(rel));
    if (!important && (await lstat(join(snapshot, rel))).size > (request ? Math.min(remaining, 20_000) : remaining)) {bundle.omitted.push({path: rel, reason: 'exceeds remaining character budget'}); continue;}
    const raw = await read(rel);
    if (raw === undefined) {bundle.omitted.push({path: rel, reason: 'linked, unavailable, or exceeds bounded source read limit'}); continue;}
    const requested = requestedLines(rel);
    const wanted = required ? [...(own?.ranges ?? []), ...requested, ...(options.optional?.get(rel) ?? [])] : requested;
    let section = own && !own.ranges ? own : sourceSection(rel, raw, request ? Math.min(remaining, important ? share : Math.min(remaining, 20_000)) : remaining, terms, wanted, symbols, Boolean(options.followUp) && !isPinned);
    // Optional lines never displace the lines already held for this file.
    if (own && (!section || missingSourceRanges(own.ranges ?? [], section.ranges).length)) section = own;
    if (!section || (!request && section.ranges)) {bundle.omitted.push({path: rel, reason: 'exceeds remaining character budget'}); continue;}
    sections.push(section.text); bundle.used += section.text.length;
    const missingRanges = missingSourceRanges(requested, section.ranges);
    bundle.included.push({path: rel, bytes: section.text.length, sha256: createHash('sha256').update(raw).digest('hex'), ...(section.ranges ? {ranges: section.ranges} : {}), ...(missingRanges.length ? {missingRanges} : {})});
    recordPartial(rel, raw, section.ranges);
  }
  if (options.followUp) {
    const outstanding = new Map<string, SourceRange[]>();
    for (const path of focus) {
      const entry = bundle.included.find(item => item.path === path);
      const ranges = entry ? entry.missingRanges ?? [] : requestedLines(path);
      if (ranges.length) outstanding.set(path, ranges);
    }
    const notice = (space: number) => {
      const missing = [...outstanding].flatMap(([path, ranges]) => ranges.map(range => `${path}:${range.start}-${range.end}`));
      if (!missing.length) return '';
      const full = `\nRequested source not supplied (${missing.length} spans; see bundle metadata for delivered ranges):\n${missing.join('\n')}\n`;
      return full.length <= space ? full : '\nRequested source not supplied. See bundle metadata for all missing spans.\n';
    };
    const store = (index: number, path: string, raw: string, next: SourceSection, missing: SourceRange[]) => {
      const old = bundle.included[index]?.path === path ? bundle.included[index] : undefined;
      const count = old ? 1 : 0;
      sections.splice(index, count, next.text);
      bundle.included.splice(index, count, {
        path, bytes: next.text.length, sha256: old?.sha256 ?? createHash('sha256').update(raw).digest('hex'),
        ...(next.ranges ? {ranges: next.ranges} : {}), ...(missing.length ? {missingRanges: missing} : {}),
      });
      bundle.used += next.text.length - (old?.bytes ?? 0);
      bundle.omitted = bundle.omitted.filter(item => item.path !== path);
      recordPartial(path, raw, next.ranges);
    };
    // Keep the fair pass's ranges first, including imports and later citations.
    // Try without a notice first because completing the request may remove it.
    // Walk the original order so a file that couldn't fit even one line
    // can be inserted before the next retained section.
    let cursor = 0;
    for (const path of ordered) {
      const index = cursor;
      const entry = bundle.included[index]?.path === path ? bundle.included[cursor++] : undefined;
      const missingRanges = outstanding.get(path);
      if (!missingRanges?.length || pinned.has(path) || REFERENCE_ONLY.has(basename(path)) ||
          !TEXT_EXTENSIONS.has(extname(path).toLowerCase())) continue;
      const raw = await read(path);
      if (raw === undefined) continue;
      const ranges = entry?.ranges ?? [];
      const previous = entry?.bytes ?? 0;
      const available = budget - bundle.used + previous;
      let limit = available;
      while (limit > previous) {
        const next = sourceSection(path, raw, limit, [], [...ranges, ...missingRanges], [], 'exact');
        if (!next || missingSourceRanges(ranges, next.ranges).length) break;
        const addsRequestedLines = !next.ranges || next.ranges.some(range =>
          missingRanges.some(gap => range.start <= gap.end && range.end >= gap.start));
        if (!addsRequestedLines) break;
        const missing = missingSourceRanges(requestedLines(path), next.ranges);
        outstanding.set(path, missing);
        const reserve = notice(budget - contentBudget).length;
        if (next.text.length + reserve > available) {
          outstanding.set(path, missingRanges);
          limit = available - reserve;
          continue;
        }
        store(index, path, raw, next, missing);
        if (!entry) cursor++;
        break;
      }
    }
    // Every line range is placed by now. Named symbols share what is left, short of the space kept for notices.
    const sources: {path: string; raw: string}[] = [];
    for (const path of options.symbols?.paths ?? []) {
      if (!focus.includes(path) || !files.includes(path) || REFERENCE_ONLY.has(basename(path)) || !TEXT_EXTENSIONS.has(extname(path).toLowerCase())) continue;
      const raw = await read(path);
      if (raw !== undefined) sources.push({path, raw});
    }
    const selected = (options.symbols?.names ?? []).map(symbol => sources
      .flatMap(source => symbolWindows(source.raw, symbol).map((window, order) => ({...source, ...window, symbol, order})))
      .sort((a, b) => Number(b.definition) - Number(a.definition) || a.order - b.order).slice(0, SYMBOL_WINDOWS));
    const symbolRanges = new Map<string, SourceRange[]>(); const missingSymbols = new Map<string, Set<string>>();
    const supply = (path: string, raw: string, range: SourceRange): boolean => {
      const found = bundle.included.findIndex(item => item.path === path);
      const entry = found < 0 ? undefined : bundle.included[found];
      if (!entry || missingSourceRanges([range], entry.ranges).length) {
        const wanted = [...(entry?.ranges ?? []), range];
        const limit = (entry?.bytes ?? 0) + Math.min(contentBudget - bundle.used, SYMBOL_WINDOW_LIMIT);
        const next = sourceSection(path, raw, limit, [], wanted, [], 'exact');
        if (!next || missingSourceRanges(wanted, next.ranges).length) return false;
        // An excerpt may also cover part of a line range that was too long to send.
        const missing = missingSourceRanges(requestedLines(path), next.ranges);
        if (missing.length) outstanding.set(path, missing); else outstanding.delete(path);
        const position = ordered.indexOf(path);
        store(entry ? found : bundle.included.filter(item => ordered.indexOf(item.path) < position).length, path, raw, next, missing);
      }
      symbolRanges.set(path, [...(symbolRanges.get(path) ?? []), range]);
      return true;
    };
    // One excerpt per symbol at a time, so each definition comes before any symbol's further uses.
    for (let round = 0; round < SYMBOL_WINDOWS; round++) for (const windows of selected) {
      const window = windows[round];
      if (!window || supply(window.path, window.raw, window.range)) continue;
      supply(window.path, window.raw, window.reduced);
      missingSymbols.set(window.path, (missingSymbols.get(window.path) ?? new Set()).add(window.symbol));
    }
    for (const entry of bundle.included) {
      const ranges = symbolRanges.get(entry.path);
      if (ranges) entry.symbolRanges = ranges;
    }
    for (const [path, missingRanges] of outstanding) {
      if (missingRanges.length) bundle.omitted.push({path, reason: 'requested line ranges not supplied', missingRanges});
    }
    const remaining = budget - bundle.used;
    const finalNotice = notice(remaining);
    if (finalNotice.length <= remaining) {sections.push(finalNotice); bundle.used += finalNotice.length;}
    for (const [path, names] of missingSymbols) bundle.omitted.push({path, reason: 'requested symbols not supplied in full', missingSymbols: [...names]});
    if (missingSymbols.size) {
      const list = [...missingSymbols].map(([path, names]) => `${path}: ${[...names].join(', ')}`).join('\n');
      const texts = [`\nRequested symbols not supplied in full:\n${list}\n`, '\nSome requested symbols were not supplied in full. See bundle metadata.\n'];
      const text = texts.find(item => item.length <= budget - bundle.used);
      if (text) sections.push(text);
    }
  }
  bundle.text = preamble + sections.join('');
  bundle.used = bundle.text.length;
  return bundle;
}

/** Do not pay for a review whose requested source is unchanged or still absent. Full-file hashes also detect external edits. */
export function hasNewSourceEvidence(before: SourceBundle, after: SourceBundle, paths: string[], request: string): boolean {
  return after.included.some(entry => {
    if (!paths.includes(entry.path)) return false;
    const old = before.included.find(item => item.path === entry.path);
    if (!old || old.sha256 !== entry.sha256) return true;
    if (!old.ranges) return false;
    // Symbol excerpts were asked for by name, so their lines count like cited ones.
    const requested = [...requestedSourceRanges(entry.path, request), ...(entry.symbolRanges ?? [])];
    const unspecific = !requested.length && !after.omitted.some(item => item.path === entry.path && item.missingSymbols?.length);
    const ranges = entry.ranges ?? [{start: 1, end: Number.MAX_SAFE_INTEGER}];
    return ranges.some(range => missingSourceRanges([range], old.ranges).some(missing => unspecific || requested.some(wanted => wanted.start <= missing.end && wanted.end >= missing.start)));
  });
}

/** An unchanged source follow-up must not remove the excerpts that supported earlier conclusions. */
export function retainsSourceSupport(before: SourceBundle, after: SourceBundle, support: string): boolean {
  return before.included.filter(entry => support.includes(entry.path)).every(old => {
    const current = after.included.find(entry => entry.path === old.path);
    if (!current) return false;
    if (current.sha256 !== old.sha256 || !current.ranges) return true; // Re-read changed code; never freeze an old verdict.
    const cited = requestedSourceRanges(old.path, support);
    const needed = cited.length ? cited : old.ranges;
    return needed !== undefined && missingSourceRanges(needed, current.ranges).length === 0;
  });
}

/** Prompt-safe omission metadata; complete per-file omissions stay in local artifacts. */
export function omissionSummary(bundle: SourceBundle): string {
  if (!bundle.omitted.length) return 'No source files were omitted.';
  const reasons = new Map<string, number>();
  for (const entry of bundle.omitted) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
  return `${new Set(bundle.omitted.map(entry => entry.path)).size} files omitted from source text:\n` + [...reasons].map(([reason, count]) => `- ${count}: ${reason}`).join('\n');
}
