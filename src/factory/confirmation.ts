import {createHash} from 'node:crypto';
import {readFile, rename, writeFile} from 'node:fs/promises';
import {isAbsolute, join, normalize, relative} from 'node:path';
import {parse, stringify} from 'yaml';
import {z} from 'zod/v4';
import type {RunReport} from './controller.js';
import {readRunFile} from './run-files.js';

/** Criteria the operator checked themselves. Kept apart from report.yml, which stays what the agents and the factory recorded. */
export const CONFIRMED = 'confirmed.yml';
const Confirmation = z.object({id: z.string(), t: z.string(), note: z.string().optional()});
export type Confirmation = z.infer<typeof Confirmation>;
const Saved = z.object({version: z.literal(1), /** Hashes of the source the confirmations are about. */ source: z.record(z.string(), z.string()), confirmed: z.array(Confirmation)});
const Reviewed = z.object({included: z.array(z.object({path: z.string(), sha256: z.string().optional()}))});

const sourceRoot = (report: RunReport) => report.externalProject ?? report.latestWorkspace;
const MISSING = 'missing';
/** Hashed as the review bundle hashes a file, so the two can be compared. */
const hashFile = (root: string, path: string) => readFile(join(root, path), 'utf8').then(raw => createHash('sha256').update(raw).digest('hex'), () => MISSING);

/** The files a confirmation depends on: those the Builder changed and those the review cites, with the hash the reviewer saw. */
async function reviewedFiles(report: RunReport): Promise<Map<string, string | undefined>> {
  const files = new Map<string, string | undefined>(); const root = sourceRoot(report);
  for (const named of report.selfReported?.changed_files ?? []) {
    const path = normalize(isAbsolute(named) ? relative(root, named) : named);
    if (path !== '.' && !path.startsWith('..') && !isAbsolute(path)) files.set(path, undefined); // an agent wrote these paths
  }
  const cited = report.review?.criteria.map(criterion => criterion.evidence).join('\n') ?? '';
  for (const name of [`bundle-${report.cycles_used}.yml`, `bundle-${report.cycles_used}-context.yml`]) {
    const bundle = Reviewed.safeParse(await readRunFile(report.runDirectory, name).then(parse, () => undefined));
    for (const {path, sha256} of bundle.data?.included ?? []) if (files.has(path) || cited.includes(path)) files.set(path, sha256);
  }
  return files;
}

/** Confirmations that still describe the current source. `lapsed` ones were about files that have changed since. */
export async function loadConfirmations(report: RunReport): Promise<{confirmed: Confirmation[]; lapsed: boolean}> {
  const text = await readRunFile(report.runDirectory, CONFIRMED).catch(() => undefined);
  if (text === undefined) return {confirmed: [], lapsed: false};
  let saved: z.infer<typeof Saved>;
  try {saved = Saved.parse(parse(text));} catch {return {confirmed: [], lapsed: false};} // unreadable never counts as confirmed
  if (!saved.confirmed.length) return {confirmed: [], lapsed: false};
  const root = sourceRoot(report);
  const same = await Promise.all(Object.entries(saved.source).map(async ([path, hash]) => await hashFile(root, path) === hash));
  return same.every(Boolean) ? {confirmed: saved.confirmed, lapsed: false} : {confirmed: [], lapsed: true};
}

/** Saves the operator's own check of one criterion, or withdraws it when `note` is undefined. */
export async function saveConfirmation(report: RunReport, id: string, note: string | undefined): Promise<Confirmation[]> {
  const root = sourceRoot(report); const files = await reviewedFiles(report); const source: Record<string, string> = {};
  for (const [path, reviewed] of files) {
    source[path] = await hashFile(root, path);
    // The other verdicts would no longer describe this source, so the run could not honestly be called complete.
    if (note !== undefined && reviewed && reviewed !== source[path]) throw new Error(`${path} changed after the review. Resume verification, so that the review covers the current source.`);
  }
  if (note !== undefined && !files.size) throw new Error('The run did not record which source was reviewed, so a confirmation could not be tied to it.');
  const others = (await loadConfirmations(report)).confirmed.filter(item => item.id !== id);
  const confirmed = note === undefined ? others : [...others, {id, t: new Date().toISOString(), ...(note.trim() ? {note: note.trim().slice(0, 400)} : {})}];
  const file = join(report.runDirectory, CONFIRMED);
  await writeFile(`${file}.tmp`, stringify({version: 1, source, confirmed}), {mode: 0o600}); await rename(`${file}.tmp`, file);
  return confirmed;
}
