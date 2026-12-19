import {lstat, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {hasNewSourceEvidence, retainsSourceSupport, sendable, sourceBundle, type SourceBundle} from './bundle.js';
import type {ReviewSummary} from './controller.js';
import type {SourceNeed} from './messages.js';
import {importsOf, missingSourceRanges, nameRanges, requestedSourceRanges, requestedSymbols, type SourceRange} from './source-context.js';

type Lines = SourceRange[] | 'whole';
export type SourceTarget = {path: string; lines: Lines; /** Lines in the file, for a whole-file request. */ total?: number};
/** What became of one request. `targets` is where Machina found it; `missing` is what the reviewer did not get of it. */
export type NeedResult = SourceNeed & {result: 'delivered' | 'did_not_fit' | 'not_found'; /** The reviewer had all of it before asking. */ repeated?: boolean; targets: SourceTarget[]; missing?: {path: string; ranges: SourceRange[]}[]; why?: string};
export type SourceRequests = {passes: number; /** Why no further request was made. */ stop: 'settled' | 'nothing_new' | 'requests_used' | 'run_limit'; delivered: NeedResult[]; /** What the last review still lacked. */ open: NeedResult[]};

const openSource = (review: ReviewSummary) => review.criteria.filter(criterion => criterion.verdict === 'uncertain' && criterion.gap === 'source');
export const lacksSource = (review: ReviewSummary) => openSource(review).length > 0;
/** Exact requests of criteria that are still open. A request for a settled criterion would only take space. */
export function openNeeds(review: ReviewSummary): SourceNeed[] {
  const open = new Set(openSource(review).map(criterion => criterion.id));
  return (review.needs ?? []).filter(need => open.has(need.id) && (need.path.trim() || need.name.trim()));
}
/** Requests read from the reviewer's words, for reviews without exact ones. Good enough to say what became of them, but they never claim space. */
function wordedNeeds(review: ReviewSummary, inventory: string[]): SourceNeed[] {
  return openSource(review).flatMap(({id, evidence}) => {
    const text = [evidence, ...review.issues.filter(issue => issue.includes(id))].join('\n'); const blank = {id, name: '', start: 0, end: 0};
    return inventory.filter(path => text.includes(path)).flatMap((path): SourceNeed[] => {
      const ranges = requestedSourceRanges(path, text); return ranges.length ? ranges.map(range => ({...blank, want: 'lines', path, ...range})) : [{...blank, want: 'file', path}];
    });
  }).slice(0, 40);
}
/** Everything the open criteria ask for: exact requests, or what their words name. */
export function askedSource(review: ReviewSummary, inventory: string[]): {exact: boolean; needs: SourceNeed[]} {
  const exact = openNeeds(review); return exact.length ? {exact: true, needs: exact} : {exact: false, needs: wordedNeeds(review, inventory)};
}
/** What the reviewer said it still needs in words, the files that names, and the files its verdicts already rest on. */
export function followUpRequest(review: ReviewSummary, bundle: Pick<SourceBundle, 'inventory' | 'included'>) {
  const requested = [...review.issues, ...review.criteria.filter(criterion => criterion.gap === 'source').map(criterion => criterion.evidence)].join('\n');
  const paths = bundle.inventory.filter(path => requested.includes(path) && !bundle.included.some(entry => entry.path === path && !entry.ranges));
  const support = review.criteria.map(criterion => criterion.evidence).join('\n');
  return {requested, paths, support, supportPaths: bundle.included.filter(entry => support.includes(entry.path))};
}

type Found = {targets: SourceTarget[]; why?: string};
const READ_LIMIT = 2_000_000; const SEARCH_LIMIT = 64_000_000;
/** Turns each request into files and lines of the project as it is now. Nothing is read outside its inventory. */
export async function findSource(project: string, needs: SourceNeed[], bundle: Pick<SourceBundle, 'inventory' | 'included'>): Promise<Found[]> {
  const files = new Set(bundle.inventory); const cache = new Map<string, string | undefined>();
  const read = async (path: string) => {
    if (!cache.has(path)) cache.set(path, await lstat(join(project, path)).then(info => info.isFile() && info.size <= READ_LIMIT ? readFile(join(project, path), 'utf8') : undefined, () => undefined));
    return cache.get(path);
  };
  /** The path as given, or the only project file that ends with it. */
  const locate = (given: string): string | undefined => {
    const path = given.trim().replace(/^\.\//, ''); if (files.has(path)) return path;
    const ending = path ? bundle.inventory.filter(file => file.endsWith(`/${path}`)) : []; return ending.length === 1 ? ending[0] : undefined;
  };
  /** The files most likely to declare a name come first: the one named, what it imports, then what the reviewer has. */
  const declared = async (name: string, path: string | undefined): Promise<SourceTarget[]> => {
    const raw = path ? await read(path) : undefined; const own = raw === undefined ? undefined : nameRanges(raw, name);
    if (own?.defined) return [{path: path!, lines: own.ranges}];
    const order = [...new Set([...(path && raw !== undefined ? importsOf(path, raw, files) : []), ...bundle.included.map(entry => entry.path), ...bundle.inventory])].filter(file => file !== path && sendable(file) && !/\.(md|txt|json|svg|lock)$/i.test(file));
    const found: SourceTarget[] = []; let searched = 0;
    for (const file of order) {
      const text = await read(file); if (text === undefined) continue; if ((searched += text.length) > SEARCH_LIMIT) break;
      const {defined, ranges} = nameRanges(text, name); if (defined) found.push({path: file, lines: ranges});
      if (found.length === 2) break;
    }
    // The uses in the named file show which of several declarations is meant, or are all there is.
    return [...found, ...(own?.ranges.length ? [{path: path!, lines: own.ranges}] : [])];
  };
  return Promise.all(needs.map(async (need): Promise<Found> => {
    const path = locate(need.path); const name = need.name.trim();
    if (need.want === 'name' && name) {
      const targets = await declared(name, path); return targets.length ? {targets} : {targets: [], why: `no file in the project mentions ${name}`};
    }
    if (!path) return {targets: [], why: need.path.trim() ? `${need.path.trim()} is not a file in the project` : 'the request names no file'};
    if (!sendable(path)) return {targets: [], why: `${path} is not a text file that can be sent`};
    const raw = await read(path); if (raw === undefined) return {targets: [], why: `${path} cannot be read, or is over 2 MB`};
    const total = raw.split('\n').length; if (need.want !== 'lines' || need.start < 1) return {targets: [{path, lines: 'whole', total}]};
    if (need.start > total) return {targets: [], why: `${path} has only ${total} lines`};
    return {targets: [{path, lines: [{start: need.start, end: Math.min(total, Math.max(need.start, need.end))}]}]};
  }));
}

/** The lines of a target that a bundle lacks. */
function lacking({path, lines, total = 1}: SourceTarget, bundle: Pick<SourceBundle, 'included'>): SourceRange[] {
  const entry = bundle.included.find(item => item.path === path); const wanted = lines === 'whole' ? [{start: 1, end: total}] : lines;
  return entry ? missingSourceRanges(wanted, entry.ranges) : wanted;
}
const add = (map: Map<string, Lines>, path: string, lines: Lines) => {const old = map.get(path); map.set(path, old === 'whole' || lines === 'whole' ? 'whole' : [...old ?? [], ...lines]);};
/**
 * One bounded retrieval after a review that lacked source. `usable` is false when it adds nothing that was asked for, or
 * drops proof of a completed verdict. SelfHeal runs this same function again to see whether a repair helps. `earlier` is
 * what previous retrievals of the round delivered, which stays if there is room. Undefined when the review names nothing.
 */
export async function followUpSource(project: string, review: ReviewSummary, bundle: SourceBundle, query: string, earlier: NeedResult[] = []): Promise<{bundle: SourceBundle; usable: boolean; needs: NeedResult[]} | undefined> {
  const {requested, paths, support, supportPaths} = followUpRequest(review, bundle); const {exact, needs: asked} = askedSource(review, bundle.inventory);
  if (!paths.length && !asked.length) return undefined;
  const found = await findSource(project, asked, bundle); const targets = found.flatMap(item => item.targets);
  const metSupport = review.criteria.filter(criterion => criterion.verdict === 'met').map(criterion => criterion.evidence).join('\n');
  const {required, proof, optional} = splitSource(review, bundle, metSupport);
  if (exact) for (const {path, lines} of targets) add(required, path, lines);
  const open = new Set(openSource(review).map(criterion => criterion.id));
  for (const {path, lines} of earlier.filter(need => open.has(need.id)).flatMap(need => need.targets)) if (!required.has(path) && lines !== 'whole') optional.set(path, [...optional.get(path) ?? [], ...lines]);
  // Fresh reads preserve cited proof as well as the missing ranges. Whole changed files cannot starve either.
  // Only the reviewer's own words name symbols, never the query.
  const symbols = {names: requestedSymbols(requested, bundle.inventory), paths: bundle.inventory.filter(path => requested.includes(path))};
  const recovered = await sourceBundle(project, 100_000, [...new Set([...supportPaths.map(entry => entry.path), ...paths, ...required.keys(), ...optional.keys()])], `${support}\n${requested}\n${query}`, {followUp: true, required, proof, optional, symbols});
  const kept = retainsSourceSupport(bundle, recovered, metSupport); let added = false;
  // Asking again for what did not fit can gain a few lines by chance, which is not worth another paid review.
  const same = (a: SourceNeed, b: SourceNeed) => a.want === b.want && a.path === b.path && a.name === b.name && a.start === b.start && a.end === b.end;
  const needs = asked.map((need, index): NeedResult => {
    const {targets: wanted, why} = found[index]; if (!wanted.length) return {...need, result: 'not_found', targets: [], ...(why ? {why} : {})};
    const before = wanted.map(target => lacking(target, bundle)); const repeated = before.every(ranges => !ranges.length);
    // Any asked-for line the reviewer did not have yet is progress, even when the rest does not fit.
    if (!earlier.some(old => same(old, need)) && wanted.some((target, at) => missingSourceRanges(before[at], lacking(target, recovered)).length)) added = true;
    const missing = wanted.map(target => ({path: target.path, ranges: kept ? lacking(target, recovered) : lacking(target, bundle)})).filter(item => item.ranges.length);
    return {...need, result: missing.length ? 'did_not_fit' : 'delivered', ...(repeated ? {repeated} : {}), targets: wanted, ...(missing.length ? {missing} : {})};
  });
  return {bundle: recovered, usable: kept && (exact && targets.length ? added : hasNewSourceEvidence(bundle, recovered, paths, requested)), needs};
}
/**
 * What the next review cannot do without: the proof that `retainsSourceSupport` checks, then the lines the reviewer named.
 * Excerpts that only an unfinished criterion mentions, without lines, are optional.
 */
function splitSource(review: ReviewSummary, bundle: SourceBundle, metSupport: string) {
  const {requested, support, supportPaths} = followUpRequest(review, bundle);
  const required = new Map<string, Lines>(); const proof = new Map<string, Lines>();
  for (const path of bundle.inventory) {
    const old = metSupport.includes(path) ? bundle.included.find(entry => entry.path === path) : undefined;
    const cited = requestedSourceRanges(path, metSupport);
    const kept = cited.length || !old ? cited : old.ranges ?? 'whole'; if (kept.length) proof.set(path, kept);
    const lines = kept === 'whole' ? kept : [...kept, ...requestedSourceRanges(path, requested)];
    if (lines.length) required.set(path, lines);
  }
  const optional = new Map(supportPaths.filter(entry => entry.ranges && !metSupport.includes(entry.path) && !requestedSourceRanges(entry.path, support).length)
    .map(entry => [entry.path, entry.ranges!]));
  return {required, proof, optional};
}
const span = ({start, end}: SourceRange) => start === end ? `line ${start}` : `lines ${start}-${end}`;
const place = ({path, lines}: SourceTarget) => `${path} ${lines === 'whole' ? '(whole file)' : lines.map(span).join(', ')}`;
export const needText = ({want, path, name, start, end}: SourceNeed) => want === 'name' ? `${name}${path ? ` in ${path}` : ''}` : want === 'lines' ? `${path}:${start}-${end}` : path;
/** One line per request, for the next review and for the diagnosis. */
export function needLine(need: NeedResult): string {
  const asked = `${need.id}: ${needText(need)}`;
  if (need.result === 'not_found') return `${asked} was not found: ${need.why ?? 'unknown reason'}`;
  if (need.result === 'did_not_fit') return `${asked} did not fit. Missing: ${need.missing!.map(item => `${item.path} ${item.ranges.map(span).join(', ')}`).join('; ')}`;
  return `${asked} ${need.repeated ? 'was already supplied' : 'is supplied'}: ${need.targets.map(place).join('; ')}`;
}
/** The same, for requests of a review that no other review followed: what Machina found for them was never sent. */
export const openLine = (need: NeedResult) => need.result === 'delivered' && !need.repeated ? needLine(need).replace(' is supplied: ', NEVER_SENT) : needLine(need);
const NEVER_SENT = ' was found but never sent: ';
/** Failures saved before `openLine` existed say "is supplied" for source that was never sent. */
export const correctOpenLines = (detail: string) => detail.replaceAll(' is supplied: ', NEVER_SENT);

export type PieceState = 'never sent' | 'did not fit' | 'not found' | 'already sent';
const pieceState = (need: NeedResult): PieceState => need.result === 'not_found' ? 'not found' : need.result === 'did_not_fit' ? 'did not fit' : need.repeated ? 'already sent' : 'never sent';
/** One place in the project that the last review still lacked. */
export type MissingPiece = {id: string; path: string; name: string; lines: string; state: PieceState};
/** What an operator needs to know about a round that ended without source: `counts` is per request, `pieces` per place. */
export type SourceGap = {used: number; stop: SourceRequests['stop']; counts: Partial<Record<PieceState, number>>; files: number; pieces: MissingPiece[]};
export function sourceGap({passes, stop, open}: SourceRequests): SourceGap {
  const counts: SourceGap['counts'] = {}; for (const need of open) counts[pieceState(need)] = (counts[pieceState(need)] ?? 0) + 1;
  const pieces = open.flatMap((need): MissingPiece[] => {
    const base = {id: need.id, name: need.want === 'name' ? need.name : '', state: pieceState(need)};
    const places = need.result === 'did_not_fit' ? need.missing!.map(({path, ranges}) => ({path, lines: ranges})) : need.targets;
    if (!places.length) return [{...base, path: need.path, lines: need.want === 'lines' ? `${need.start}-${need.end}` : ''}];
    return places.flatMap(({path, lines}) => lines === 'whole' ? [{...base, path, lines: 'whole file'}] : lines.map(({start, end}) => ({...base, path, lines: start === end ? `${start}` : `${start}-${end}`})));
  });
  // Requests overlap: each place is listed once, next to the others of its criterion and file.
  const groups = new Map<string, Map<string, MissingPiece>>(); for (const piece of pieces) {const key = JSON.stringify([piece.id, piece.path || piece.name]); groups.set(key, (groups.get(key) ?? new Map()).set(`${piece.lines} ${piece.state}`, piece));}
  const ids = [...new Set(pieces.map(piece => piece.id))]; const grouped = [...groups.values()].flatMap(group => [...group.values()]).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return {used: passes, stop, counts, files: new Set(pieces.map(piece => piece.path).filter(Boolean)).size, pieces: grouped};
}
/** The words that rank source for a review of an existing project. */
export const reviewQuery = (request: string, submission: {summary: string; outcomes: string[]; gaps: string[]}) => [request, submission.summary, ...submission.outcomes, ...submission.gaps].join('\n');
