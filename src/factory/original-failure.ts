import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import type {SourceBundle} from './bundle.js';
import type {ReviewSummary} from './controller.js';
import {loadEvidence, loadFailure, recheckCalls, sourceFailure} from './diagnosis.js';
import {SourceNeed} from './messages.js';
import {askedSource, findSource, followUpRequest, followUpSource, reviewQuery, type NeedResult} from './review-source.js';
import {contextInputs, MAX_SOURCE_RETRIEVALS, readRunFile, requestsFile, runFileNames} from './run-files.js';
import {missingSourceRanges, requestedSourceRanges} from './source-context.js';
import {loadSavedRun} from './saved-run.js';

/** The failed run's own inputs, saved so that its failing step can be repeated after the project changes. */
export const FROZEN = 'self-heal-source';
const FREEZE_LIMIT = 5_000_000;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const Range = z.object({start: z.number().int().positive(), end: z.number().int().positive()});
const Entry = z.object({path: z.string(), bytes: z.number(), sha256: z.string(), ranges: z.array(Range).optional(), missingRanges: z.array(Range).optional()});
const Frozen = z.object({
  files: z.record(z.string(), z.string()), inventory: z.array(z.string()), wanted: z.array(Range.extend({path: z.string()})), query: z.string(), included: z.array(Entry),
  review: z.object({status: z.enum(['accepted', 'revise']), issues: z.array(z.string()), criteria: z.array(z.object({id: z.string(), verdict: z.enum(['met', 'unmet', 'uncertain']), evidence: z.string(), gap: z.enum(['none', 'source', 'tests', 'browser']).optional()})), needs: z.array(SourceNeed).optional()}),
  /** Retrievals the round had already used when it stopped. Absent when the failing step is the retrieval itself. */ passes: z.number().int().nonnegative().optional(),
  /** What those delivered, which the failing step builds on. */ earlier: z.array(z.unknown()).optional(), /** Names the project uses but Machina did not find. */ unfound: z.array(z.string()).optional(),
});
const Bundle = z.object({included: z.array(Entry), omitted: z.array(z.object({path: z.string()}))});
const inside = (path: string) => !path.startsWith('/') && !path.split('/').includes('..');

/**
 * Saves only the files that the reviewer cited or asked for. Right after the run they are current; later (`live: false`)
 * each must still match the checksum the run recorded. Returns why nothing was saved, if so.
 */
export async function freezeSource(target: string, live = false): Promise<string | undefined> {
  const directory = resolve(target); const folder = join(directory, FROZEN);
  if (await lstat(folder).catch(() => undefined)) return undefined;
  const report = await loadSavedRun(directory).catch(() => undefined); const names = await runFileNames(directory); const round = report?.cycles_used;
  const read = async (name: string) => parse(await readRunFile(directory, name)); const project = report?.externalProject ?? report?.reviewedSource ?? report?.latestWorkspace;
  const unsaved = 'this run did not save what its source selection was based on'; if (!report?.selfReported || !report.review || !round || !project || !names.includes(`bundle-${round}.yml`)) return unsaved;
  const paths = contextInputs(names, round); const context = `bundle-${round}-context.yml`; const requests = names.includes(requestsFile(round)) ? await read(requestsFile(round)) as {passes: number; delivered: NeedResult[]; open: NeedResult[]} : undefined;
  const bundleOf = async (name: string) => Bundle.safeParse(await read(name)).data; const unversioned = 'this run was saved before Machina recorded which version of each file the reviewer saw';
  const second = names.includes(context) ? await bundleOf(context) : undefined; if (!second && names.includes(context)) return unversioned; const cut = requests ? [] : second?.included.flatMap(entry => (entry.missingRanges ?? []).map(range => ({path: entry.path, ...range}))) ?? [];
  // Older runs: lines that were cut off belong to the retrieval, which is repeated from the review that asked for it.
  const retrieval = cut.length > 0; if (retrieval && !names.includes(paths.review)) return unsaved;
  const first = await bundleOf(retrieval ? paths.bundle : second ? context : `bundle-${round}.yml`); if (!first) return unversioned; const review = Frozen.shape.review.parse(retrieval ? await read(paths.review) : report.review);
  const inventory = [...new Set([...first.included, ...first.omitted].map(entry => entry.path))].filter(inside).sort(); const passes = retrieval ? undefined : requests?.passes ?? (second ? paths.pass : 0);
  const request = followUpRequest(review, {inventory, included: first.included}); const found = await findSource(project, askedSource(review as ReviewSummary, inventory).needs, {inventory, included: first.included});
  const targets = [...found.flatMap(item => item.targets), ...(requests?.delivered ?? []).flatMap(need => need.targets)]; let wanted = cut; let unfound: string[] = [];
  if (!retrieval) {
    const asked = found.flatMap(item => item.targets).flatMap(target => (target.lines === 'whole' ? [{start: 1, end: target.total ?? 1}] : target.lines).map(range => ({path: target.path, ...range})));
    const said = requests ? [] : inventory.flatMap(path => requestedSourceRanges(path, request.requested).map(range => ({path, ...range})));
    wanted = [...asked, ...said].flatMap(({path, ...range}) => {const entry = first.included.find(item => item.path === path); return (entry ? missingSourceRanges([range], entry.ranges) : [range]).map(gap => ({path, ...gap}));});
    // A name Machina could not find is a failure only if the project really has it.
    for (const need of requests?.open ?? []) if (need.result === 'not_found' && need.want === 'name') for (const path of inventory) if ((await readFile(join(project, path), 'utf8').catch(() => '')).includes(need.name)) {unfound.push(need.name); targets.push({path, lines: 'whole'});}
    unfound = [...new Set(unfound)];
    if (!wanted.length && !unfound.length) return requests ? 'the reviewer had everything the project could offer, so only a model can repeat this' : 'the missing source was not recorded as exact lines';
  }
  const needed = [...new Set([...request.supportPaths.map(entry => entry.path), ...request.paths, ...first.included.map(entry => entry.path), ...(retrieval ? second!.included.map(entry => entry.path) : []), ...targets.map(target => target.path)])];
  const temporary = await mkdtemp(join(directory, '.self-heal-source-'));
  try {
    const files: Record<string, string> = {}; let size = 0;
    for (const path of needed) {
      const source = join(project, path); const info = inside(path) ? await lstat(source).catch(() => undefined) : undefined;
      if (!info?.isFile()) return `${path} is no longer in the project`;
      if ((size += info.size) > FREEZE_LIMIT) return 'the files it needs are over 5 MB';
      const data = await readFile(source); const known = [...second?.included ?? [], ...first.included].find(entry => entry.path === path)?.sha256;
      if (known ? sha(data) !== known : !live) return `${path} changed after the run`;
      files[path] = sha(data); await mkdir(dirname(join(temporary, 'files', path)), {recursive: true}); await writeFile(join(temporary, 'files', path), data, {mode: 0o600});
    }
    const frozen: z.infer<typeof Frozen> = {files, inventory, wanted, query: reviewQuery(String((await read('request.yml'))?.request ?? ''), report.selfReported), included: first.included, review,
      ...(passes === undefined ? {} : {passes, earlier: requests?.delivered ?? [], unfound})};
    await writeFile(join(temporary, 'evidence.yml'), stringify(frozen), {mode: 0o600}); await rename(temporary, folder); return undefined;
  } finally {await rm(temporary, {recursive: true, force: true});}
}

/** `size` is how much is still missing, so that a partial repair can be told from none. */
const Observed = z.object({state: z.enum(['failing', 'passing', 'unavailable']), size: z.number().optional(), text: z.string()});
export type Observed = z.infer<typeof Observed>;
/** Wanted lines that are not in the text the reviewer would get. Read from the text itself, not from what Machina says it sent. */
export function undelivered(text: string, path: string, raw: string, wanted: {start: number; end: number}[]): number {
  const at = text.indexOf(`\n----- ${path} (`); const lines = raw.split('\n'); const all = wanted.flatMap(({start, end}) => Array.from({length: Math.max(0, Math.min(end, lines.length) - start + 1)}, (_, index) => start + index));
  if (at < 0) return all.length;
  if (text.startsWith(`\n----- ${path} (${raw.length} chars, complete file) -----\n${raw}`, at)) return 0;
  const next = text.indexOf('\n----- ', at + 7); const section = new Set(text.slice(at, next < 0 ? undefined : next).split('\n'));
  return all.filter(number => !section.has(`${number}: ${lines[number - 1]}`)).length;
}
/** Repeats the source selection with this copy of Machina. The other files exist only as names, because it never sends them. */
export async function selectAgain(target: string): Promise<Observed> {
  const folder = join(resolve(target), FROZEN); const frozen = Frozen.parse(parse(await readFile(join(folder, 'evidence.yml'), 'utf8'))); const project = await mkdtemp(join(tmpdir(), 'machina-original-'));
  try {
    const raw = new Map<string, string>();
    for (const path of new Set([...frozen.inventory, ...Object.keys(frozen.files)])) {
      if (!inside(path)) throw new Error('A saved path is not valid');
      const known = frozen.files[path]; const data = known ? await readFile(join(folder, 'files', path)) : ''; if (known && sha(data) !== known) return {state: 'unavailable', text: `the saved copy of ${path} was changed`};
      await mkdir(dirname(join(project, path)), {recursive: true}); await writeFile(join(project, path), data); if (known) raw.set(path, data.toString());
    }
    const bundle = {budget: 0, used: 0, text: '', inventory: frozen.inventory, included: frozen.included, omitted: [], manifests: []} as SourceBundle;
    const lacking = (size: number, why = ''): Observed => ({state: 'failing', size, text: `${size} requested ${size === 1 ? 'line' : 'lines'} missing${why}`});
    const all = frozen.wanted.reduce((sum, range) => sum + range.end - range.start + 1, 0) + (frozen.unfound?.length ?? 0);
    if (frozen.passes !== undefined && frozen.passes >= MAX_SOURCE_RETRIEVALS) return lacking(all, `: the round had used ${frozen.passes} of ${MAX_SOURCE_RETRIEVALS} requests`);
    const found = await followUpSource(project, frozen.review as ReviewSummary, bundle, frozen.query, frozen.earlier as NeedResult[] | undefined);
    const hidden = (frozen.unfound ?? []).filter(name => !found?.needs.some(need => need.name === name && need.result === 'delivered')); if (hidden.length) return {state: 'failing', size: all, text: `not found: ${hidden.join(', ')}`};
    const size = [...new Set(frozen.wanted.map(range => range.path))].reduce((sum, path) => sum + undelivered(found?.usable ? found.bundle.text : '', path, raw.get(path) ?? '', frozen.wanted.filter(range => range.path === path)), 0);
    return size ? lacking(size) : {state: 'passing', size, text: 'every requested line supplied'};
  } finally {await rm(project, {recursive: true, force: true});}
}

/** Repeats the failing step of a saved run with the Machina in `root`. Free, and it never changes the run. */
export async function repeatFailure(target: string, root: string, signal?: AbortSignal): Promise<Observed> {
  const directory = resolve(target); const failure = await loadFailure(directory);
  if (failure && sourceFailure(failure.kind)) {
    if (!await lstat(join(directory, FROZEN)).catch(() => undefined)) return {state: 'unavailable', text: await freezeSource(directory).catch(() => undefined) ?? 'the source this run used was not saved'};
    try {
      const {CI: _ci, NODE_TEST_CONTEXT: _context, ...env} = process.env;
      const {stdout} = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/factory/original-failure.ts', directory], {cwd: root, env, timeout: 120_000, maxBuffer: 10_000_000, ...(signal ? {signal} : {})});
      return Observed.parse(JSON.parse(stdout.trim().split('\n').at(-1)!));
    } catch {signal?.throwIfAborted(); return {state: 'unavailable', text: 'the source selection could not be repeated with this code'};}
  }
  const {failedCall} = await loadEvidence(directory); if (!failedCall) return {state: 'unavailable', text: 'this kind of failure cannot be repeated without a model'};
  const call = join(directory, failedCall.name); const result = (await recheckCalls([call], root)).get(call);
  return result?.status === 'accepted' ? {state: 'passing', text: 'the saved reply is accepted'} : result?.status === 'rejected' ? {state: 'failing', text: 'the saved reply is rejected'} : {state: 'unavailable', text: result?.reason ?? 'the saved reply could not be checked'};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await selectAgain(process.argv[2])));
