import {dirname, extname, join, normalize} from 'node:path';

export type SourceRange = {start: number; end: number};
export type SourceSection = {text: string; ranges?: SourceRange[]};
const stopWords = new Set('this that with from have when into what does were been code source file files supplied which could would there their other same make using only must them they then also each current project should return const function export import type class string'.split(' '));
export function contextTerms(request: string): string[] {
  return [...new Set(request.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? [])].filter(term => !stopWords.has(term)).slice(0, 160);
}

/** Keep relevant code and its surrounding branches instead of dropping a large file. */
export function sourceSection(path: string, raw: string, limit: number, terms: string[], requested: SourceRange[] = [], symbols: string[] = [], onlyRequested: boolean | 'exact' = false): SourceSection | undefined {
  const full = `\n----- ${path} (${raw.length} chars, complete file) -----\n${raw}`;
  // A small file is clearer whole; a large one with named lines is sent as those lines only.
  if (onlyRequested !== 'exact' && full.length <= limit && !(onlyRequested && requested.length && raw.length > 8_000)) return {text: full};
  const lines = raw.split('\n');
  const header = `\n----- ${path} (excerpts; ${lines.length} total lines; omitted lines were not reviewed) -----\n`;
  if (header.length + 30 > limit) return undefined;
  const selected = new Set<number>();
  const render = () => {
    const indices = [...selected].sort((a, b) => a - b); const ranges: SourceRange[] = []; const output: string[] = [];
    let previous = -1;
    for (const index of indices) {
      if (index > previous + 1) output.push(`... ${index - previous - 1} lines omitted ...\n`);
      if (!ranges.length || index > previous + 1) ranges.push({start: index + 1, end: index + 1});
      else ranges.at(-1)!.end = index + 1;
      output.push(`${index + 1}: ${lines[index]}\n`); previous = index;
    }
    if (previous < lines.length - 1) output.push(`... ${lines.length - previous - 1} lines omitted ...\n`);
    return {text: header + output.join(''), ranges};
  };
  const add = (start: number, end: number) => {
    const added: number[] = [];
    for (let i = Math.max(0, start); i <= Math.min(end, lines.length - 1); i++) if (!selected.has(i)) {selected.add(i); added.push(i);}
    if (render().text.length <= limit) return true;
    for (const i of added) selected.delete(i);
    return false;
  };
  const lower = lines.map(line => line.toLowerCase());
  const frequencies = terms.map(term => lower.reduce((total, line) => total + Number(line.includes(term)), 0));
  const ranked = lower.map((line, index) => {
    let score = terms.reduce((total, term, i) => total + (line.includes(term) ? 1 / Math.max(1, frequencies[i]) : 0), 0);
    if (/^\s*(\/\/|\/\*|\*)/.test(line)) score *= .1; // Code before explanatory comments.
    return {index, score};
  }).filter(line => line.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  // Honor exact reviewer requests before spending room on heuristic matches.
  for (const range of requested) {
    const end = Math.min(lines.length, range.end);
    if (!add(range.start - 1, end - 1)) {
      // Find the prefix that fits without rendering the growing excerpt once per line.
      let low = range.start - 1; let high = end;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (add(range.start - 1, middle - 1)) low = middle;
        else high = middle - 1;
      }
    }
  }
  // Follow-up retrieval: the reviewer named exact lines, so send those and the imports, not heuristic padding.
  if (onlyRequested && requested.length) {
    // Expansion already names retained imports. Extra lines could crowd out another file's citations.
    if (onlyRequested !== 'exact') add(0, 10);
    return selected.size ? render() : undefined;
  }
  // Named variables/functions from the Builder's trace are stronger anchors
  // than common words such as "color" spread throughout a large component.
  for (const symbol of symbols) {
    const candidates = lines.map((line, index) => ({line, index})).filter(({line}) => line.toLowerCase().includes(symbol) && !/^\s*(\/\/|\/\*|\*|import\b)/.test(line));
    const anchor = candidates.find(({line}) => line.match(/\b(?:const|let|var|function|class)\s+([\w$]+)/)?.[1].toLowerCase() === symbol) ?? candidates[0];
    if (anchor && !add(anchor.index - 14, anchor.index + 18)) add(anchor.index - 4, anchor.index + 7);
  }
  // Reserve the imports and declarations at the start, then gather matching code windows.
  add(0, 10);
  for (const {index} of ranked.slice(0, 100)) if (!selected.has(index)) {
    if (!add(index - 14, index + 18)) add(index - 2, index + 3);
  }
  if (!ranked.length) {add(0, 45); add(lines.length - 20, lines.length - 1);}
  if (!selected.size) return undefined;
  return render();
}

/** Exact requested spans not represented by the delivered excerpts (an absent range list means a full file). */
export function missingSourceRanges(requested: SourceRange[], delivered: SourceRange[] | undefined): SourceRange[] {
  if (!delivered) return [];
  const missing: SourceRange[] = [];
  for (const request of requested) {
    let start = request.start;
    for (const range of [...delivered].sort((a, b) => a.start - b.start)) {
      if (range.end < start || range.start > request.end) continue;
      if (range.start > start) missing.push({start, end: range.start - 1});
      start = Math.max(start, range.end + 1);
    }
    if (start <= request.end) missing.push({start, end: request.end});
  }
  return missing;
}

/** A small relative-import walk follows entry routes and task-relevant modules. */
export async function relatedSourceFiles(inventory: string[], seeds: string[], read: (path: string) => Promise<string | undefined>): Promise<string[]> {
  const files = new Set(inventory); const queue = seeds.slice(0, 12).map(path => ({path, depth: 0}));
  const seen = new Set<string>();
  while (queue.length && seen.size < 24) {
    const {path, depth} = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    if (depth >= 2 || !/\.[cm]?[jt]sx?$/.test(path)) continue;
    const raw = await read(path); if (raw === undefined) continue;
    for (const resolved of importsOf(path, raw, files)) if (!seen.has(resolved)) queue.push({path: resolved, depth: depth + 1});
  }
  return [...seen];
}

/** The project files a JavaScript or TypeScript source imports by relative path, resolved against the inventory. */
export function importsOf(path: string, raw: string, files: Set<string>): string[] {
  const resolved: string[] = [];
  for (const match of raw.matchAll(/\b(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s*)['"](\.[^'"]+)['"]/g)) {
    const base = normalize(join(dirname(path), match[1]));
    const candidates = [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.css', '.json'].map(ext => base + ext), ...['index.ts', 'index.tsx', 'index.js', 'index.jsx'].map(name => join(base, name))];
    // TypeScript sources often import their eventual .js output path.
    if (extname(base) === '.js') candidates.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx');
    const found = candidates.find(candidate => files.has(candidate));
    if (found && !resolved.includes(found)) resolved.push(found);
  }
  return resolved;
}

/** Reviewer paths are matched against the local inventory before any read. */
export function requestedSourceRanges(path: string, request: string): SourceRange[] {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('(?<![\\w./-])(?:\\./)?' + escaped + '(?::|\\s+lines?\\s+)([0-9]+)(?:\\s*[-–:]\\s*([0-9]+))?', 'g');
  const ranges: SourceRange[] = [];
  for (const match of request.matchAll(pattern)) {
    ranges.push({start: Number(match[1]), end: Number(match[2] ?? match[1])});
    // A citation may list several spans without repeating its path: file.tsx:10-20, 30-40 and 50-60.
    // Only contiguous list syntax inherits the path; another file, sentence or prose ends it.
    let tail = request.slice(match.index! + match[0].length);
    const continuation = /^`?\s*(?:,\s*(?:and\s+)?|and\s+|&\s+)(?:lines?\s+)?`?([0-9]+)(?:\s*[-–:]\s*([0-9]+))?`?(?![\w-])/;
    for (let next; (next = tail.match(continuation)); tail = tail.slice(next[0].length)) {
      // A bare number followed by prose (", 16 copies") is not a line citation.
      if (!next[2] && !/^\s*(?:[,.;)\]]|and\b|&|$)/.test(tail.slice(next[0].length))) break;
      ranges.push({start: Number(next[1]), end: Number(next[2] ?? next[1])});
    }
  }
  return ranges.filter(range => Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && range.start > 0 && range.end >= range.start)
    .filter((range, index, all) => all.findIndex(other => other.start === range.start && other.end === range.end) === index);
}

export function contextSymbols(request: string): string[] {
  return [...new Set((request.match(/\b[A-Za-z_$][\w$]*[A-Z][\w$]*\b/g) ?? []).filter(symbol => symbol.length > 3).map(symbol => symbol.toLowerCase()))].slice(0, 60);
}

/** Keywords and literals a reviewer may put in backticks without naming a symbol. */
const codeWords = new Set('true false null undefined void else async await break continue switch case default throw catch finally none self super extends implements'.split(' '));

/**
 * Identifiers a reviewer names: mixed-case or snake_case words, and single words written as code (`render` or render()).
 * Paths are removed first so a file name is not mistaken for a symbol. Case is kept, for whole-identifier matching.
 */
export function requestedSymbols(requested: string, inventory: string[]): string[] {
  const names = [...new Set(inventory.flatMap(path => [path, path.slice(path.lastIndexOf('/') + 1)]))]
    .filter(name => name.includes('.') && requested.includes(name)).sort((a, b) => b.length - a.length);
  const text = names.reduce((rest, name) => rest.split(name).join(' '), requested);
  const coded = [...text.matchAll(/`([A-Za-z_$][\w$]*)(?:\(\))?`|(?<![\w$])([A-Za-z_$][\w$]*)\(\)/g)].map(match => match[1] ?? match[2]);
  const shaped = (text.match(/(?<![\w$])[A-Za-z_$][\w$]*/g) ?? []).filter(word => /[a-z\d$][A-Z]|[A-Z]{2}[a-z]|[A-Za-z\d]_[A-Za-z\d]/.test(word));
  return [...new Set([...coded, ...shaped])]
    .filter(word => word.length > 2 && !/^[A-Z]+_?\d+$/.test(word) && !stopWords.has(word) && !codeWords.has(word)).slice(0, 60);
}

/** `reduced` is the smaller excerpt to try when `range` does not fit. */
export type SymbolWindow = {/** Where the name itself is. */ line: number; range: SourceRange; reduced: SourceRange; definition: boolean};
/** Excerpts selected for one symbol across all requested files. */
export const SYMBOL_WINDOWS = 6;

/** Bounded excerpts around a symbol in one file: definitions first, then uses outside the excerpts already chosen. */
export function symbolWindows(raw: string, symbol: string): SymbolWindow[] {
  if (!raw.includes(symbol)) return [];
  const name = `(?<![\\w$])${symbol.replace(/\$/g, '\\$&')}(?![\\w$])`;
  const mention = new RegExp(name);
  const declaration = new RegExp(`\\b(?:const|let|var|function|class|interface|type|enum|def|fn|fun|func|struct|trait|val)(?:\\s+|\\s*\\*\\s*|\\s*\\([^)]*\\)\\s*)${name}`);
  // Methods, function-valued properties and assignments have no declaring keyword.
  const member = new RegExp(`^\\s*(?:(?:public|private|protected|static|async|override|readonly|get|set)\\s+)*[*#]?${name}\\s*(?:\\((?!.*=>\\s*\\{\\s*$).*\\{\\s*$|[:=]\\s*(?:async\\b|function\\b|\\(|[\\w$]+\\s*=>))`);
  const lines = raw.split('\n');
  const mentions = lines.flatMap((line, index) => mention.test(line) ? [index] : []);
  const code = mentions.filter(index => !/^\s*(\/\/|\/\*|\*\s|import\b)/.test(lines[index]));
  const candidates = code.length ? code : mentions;
  const declared = candidates.filter(index => declaration.test(lines[index]));
  const definitions = new Set(declared.length ? declared : candidates.filter(index => member.test(lines[index])));
  const windows: SymbolWindow[] = [];
  const around = (index: number, before: number, after: number) => ({start: Math.max(1, index + 1 - before), end: Math.min(lines.length, index + 1 + after)});
  for (const index of [...definitions, ...candidates.filter(index => !definitions.has(index))]) {
    if (windows.length === SYMBOL_WINDOWS) break;
    if (windows.some(({range}) => range.start <= index + 1 && range.end >= index + 1)) continue;
    const definition = definitions.has(index);
    windows.push({line: index + 1, range: definition ? around(index, 4, 40) : around(index, 6, 12), reduced: around(index, 2, 8), definition});
  }
  return windows;
}

/** The whole declaration that starts on a line, judged by indentation so that it works for any language. */
const DECLARATION_LINES = 400;
function declarationEnd(lines: string[], index: number): number {
  const indent = (line: string) => line.length - line.trimStart().length; const own = indent(lines[index]);
  for (let at = index + 1; at < Math.min(lines.length, index + DECLARATION_LINES); at++) {
    if (!lines[at].trim() || indent(lines[at]) > own) continue;
    if (!/^[)\]}>]/.test(lines[at].trim())) return at - 1;
    if (!/[({[:]$|=>$/.test(lines[at].trim())) return at; // not the middle of a declaration, such as `}) => {`
  }
  return Math.min(lines.length, index + DECLARATION_LINES) - 1;
}
/** Where a file declares a name, whole declarations first; without one, the places that use it. */
export function nameRanges(raw: string, name: string): {defined: boolean; ranges: SourceRange[]} {
  const windows = symbolWindows(raw, name); const lines = raw.split('\n'); const definitions = windows.filter(window => window.definition);
  if (!definitions.length) return {defined: false, ranges: windows.slice(0, 3).map(window => window.range)};
  return {defined: true, ranges: definitions.slice(0, 3).map(({line}) => ({start: Math.max(1, line - 2), end: declarationEnd(lines, line - 1) + 1}))};
}

const completeHeader = /^----- (.+) \((\d+) chars, complete file\) -----$/;
const excerptHeader = /^----- (.+) \(excerpts; \d+ total lines; omitted lines were not reviewed\) -----$/;
const lineEnd = (text: string, from: number) => {const end = text.indexOf('\n', from); return end < 0 ? text.length : end;};

/**
 * The parts of a starting context (`base-context.txt`) for the given files: its
 * file inventory, then each file's section in `paths` order, then one line for each
 * path without a section. Sections are found only by the two header forms
 * `sourceSection` writes, and a complete file's header gives its exact length, so
 * text inside a file is never read as a header.
 */
export function contextFor(baseContext: string, paths: string[]): string {
  const start = baseContext.indexOf('File inventory (');
  if (start < 0) return baseContext;
  const sections = new Map<string, string>();
  let inventoryEnd = -1; let cursor = start;
  while (cursor < baseContext.length) {
    const end = lineEnd(baseContext, cursor); const line = baseContext.slice(cursor, end);
    if (line === 'Bundle omissions:') break;
    const complete = line.match(completeHeader); const excerpt = complete ? null : line.match(excerptHeader);
    if (!complete && !excerpt) {cursor = end + 1; continue;}
    if (inventoryEnd < 0) inventoryEnd = cursor;
    let sectionEnd: number;
    const declared = complete ? end + 1 + Number(complete[2]) : -1;
    const next = baseContext.slice(declared, declared + 7);
    if (complete && declared <= baseContext.length && (declared === baseContext.length || next === '\n----- ' || baseContext.startsWith('\n\nBundle omissions:', declared))) sectionEnd = declared;
    else {
      // An excerpt runs to the next header line; its own lines are numbered, so none can look like one.
      sectionEnd = end;
      for (let probe = end + 1; probe < baseContext.length; probe = lineEnd(baseContext, probe) + 1) {
        const candidate = baseContext.slice(probe, lineEnd(baseContext, probe));
        if (candidate === 'Bundle omissions:' || completeHeader.test(candidate) || excerptHeader.test(candidate)) break;
        sectionEnd = lineEnd(baseContext, probe);
      }
    }
    const path = (complete ?? excerpt)![1];
    // A complete file is kept byte for byte; an excerpt loses only the blank line before the next header.
    if (!sections.has(path)) sections.set(path, '\n' + (complete && sectionEnd === declared ? baseContext.slice(cursor, sectionEnd) : baseContext.slice(cursor, sectionEnd).replace(/\n+$/, '\n')));
    cursor = sectionEnd + 1;
  }
  const inventory = baseContext.slice(start, inventoryEnd < 0 ? Math.min(cursor, baseContext.length) : inventoryEnd).replace(/\n+$/, '');
  const wanted = [...new Set(paths)];
  const missing = wanted.filter(path => !sections.has(path));
  // Keep the preamble: it tells the agent this is an existing app to preserve.
  const text = baseContext.slice(0, start) + inventory + wanted.filter(path => sections.has(path)).map(path => sections.get(path)).join('');
  return missing.length ? text.replace(/\n*$/, '\n\n') + missing.map(path => `${path}: not in the initial context`).join('\n') : text;
}
