import {createHash} from 'node:crypto';
import {readFile, realpath, stat} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import type {Failure} from './diagnosis.js';
import {loadPostmortem, postmortemLines, POSTMORTEM} from './postmortem.js';
import {openLine, type SourceRequests} from './review-source.js';
import {contextInputs, MAX_SOURCE_RETRIEVALS, readRunFile, requestsFile, runFileNames} from './run-files.js';
import {redact} from './run-log.js';
import {missingSourceRanges, requestedSourceRanges, type SourceRange} from './source-context.js';

const count = z.number().int().nonnegative().safe();
const range = z.object({start: count.positive(), end: count.positive()}).refine(item => item.end >= item.start);
const ranges = z.array(range).max(1000);
const entry = z.object({path: z.string().max(500), bytes: count, sha256: z.string().regex(/^[a-f0-9]{64}$/), ranges: ranges.optional(), missingRanges: ranges.optional()});
const metadata = z.object({budget: count, used: count, included: z.array(entry).max(1000),
  omitted: z.array(z.object({path: z.string().max(500), missingRanges: ranges.optional()})).max(5000)}).refine(item => item.used <= item.budget);
const review = z.object({issues: z.array(z.string()).max(1000), criteria: z.array(z.object({gap: z.string().optional(), evidence: z.string()})).max(1000)});
const LIMIT = 8000;
const showRanges = (items: SourceRange[] | undefined) => items === undefined ? 'unknown' :
  items.slice(0, 24).map(item => `${item.start}-${item.end}`).join(',') + (items.length > 24 ? ` (${items.length - 24} more spans omitted)` : '');

async function artifact(directory: string, name: string): Promise<unknown> {
  const raw = await readRunFile(directory, name);
  if (raw.length > 2_000_000) throw new Error('artifact exceeds diagnostic read limit');
  return parse(raw);
}

/** No source text leaves this helper. Only an unchanged, bounded, contained file can supply size facts. */
async function currentSource(root: string | undefined, path: string): Promise<string | undefined> {
  if (!root || isAbsolute(path) || path.split(/[\\/]/).includes('..')) return undefined;
  try {
    const base = await realpath(root); const file = await realpath(resolve(base, path)); const rel = relative(base, file);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
    const info = await stat(file);
    if (!info.isFile() || info.size > 2_000_000) return undefined;
    return await readFile(file, 'utf8');
  } catch {return undefined;}
}

/** Read-only facts from existing artifacts. Missing records stay unknown; this never calls a model. */
export async function selfHealEvidence(directory: string, failure: Failure, sourceRoot?: string): Promise<{facts: string; postmortem: string; references: string[]}> {
  const lines: string[] = []; const references: string[] = [];
  const add = (text: string, refs: string[] = []) => {
    const safe = redact(text);
    if (lines.join('\n').length + safe.length + 1 > LIMIT - 100) return false;
    lines.push(safe); references.push(...refs); return true;
  };
  if (failure.cause === 'missing_context') {
    const names = await runFileNames(directory);
    const asked = names.filter(item => /^source-requests-\d+\.yml$/.test(item)).sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]))[0];
    const requests = asked ? await artifact(directory, asked).catch(() => undefined) as SourceRequests | undefined : undefined;
    if (requests) {
      add(`${asked}: the round used ${requests.passes} of ${MAX_SOURCE_RETRIEVALS} source requests allowed today and stopped because: ${requests.stop}. ${requests.delivered.length} requests were delivered.`, [asked!]);
      for (const need of requests.open.slice(0, 20)) add(`Last request, ${openLine(need)}`);
    }
    const candidates = names.filter(name => /^bundle-\d+-context\.yml$/.test(name)).sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
    // A diagnosis naming a bundle takes precedence over directory order.
    const name = candidates.find(name => failure.evidence.includes(name)) ?? candidates[0];
    if (!name) add('Source coverage: no saved follow-up bundle metadata; coverage and budget are unknown.');
    else {
      const parsed = await artifact(directory, name).then(value => metadata.safeParse(value)).catch(() => undefined);
      if (!parsed?.success) add(`${name}: unavailable or invalid; coverage and budget are unknown.`);
      else {
        const bundle = parsed.data; const unused = bundle.budget - bundle.used;
        add(`${name}: character budget=${bundle.budget}, used=${bundle.used}, unused=${unused}. Entry bytes are rendered section characters, not raw file size.`, [name]);
        const beforeName = contextInputs(names, name.match(/\d+/)![0]).review;
        const before = await artifact(directory, beforeName).then(value => review.safeParse(value)).catch(() => undefined);
        const request = before?.success ? [...before.data.issues, ...before.data.criteria.filter(item => item.gap === 'source').map(item => item.evidence)].join('\n') : undefined;
        const paths = [...new Set([...bundle.included, ...bundle.omitted].filter(item => item.missingRanges?.length).map(item => item.path))];
        if (!paths.length) add(`${name}: no missing ranges recorded; absence of recorded ranges does not prove complete delivery.`);
        for (const path of paths) {
          const supplied = bundle.included.find(item => item.path === path);
          const missing = supplied?.missingRanges ?? bundle.omitted.find(item => item.path === path && item.missingRanges?.length)?.missingRanges ?? [];
          const requested = request === undefined ? undefined : requestedSourceRanges(path, request);
          const previouslyRequested = requested?.length ? missingSourceRanges(missing, requested).length === 0 : request === undefined ? 'unknown (initial review unavailable)' : false;
          const raw = supplied && await currentSource(sourceRoot, path);
          const matches = typeof raw === 'string' ? createHash('sha256').update(raw).digest('hex') === supplied!.sha256 : undefined;
          let size = 'missing rendered characters=unknown (source unavailable or changed)';
          if (matches && typeof raw === 'string') {
            const sourceLines = raw.split('\n');
            if (missing.every(item => item.end <= sourceLines.length)) {
              const ordered = [...missing].sort((a, b) => a.start - b.start); let cursor = 0;
              const indices = sourceLines.map((_, i) => i + 1).filter(number => {
                while (ordered[cursor] && ordered[cursor].end < number) cursor++;
                return ordered[cursor] !== undefined && ordered[cursor].start <= number;
              });
              const chars = [...indices].reduce((sum, number) => sum + `${number}: ${sourceLines[number - 1]}\n`.length, 0);
              size = `missing lines=${indices.length}, missing rendered characters=${chars}, fits unused character budget=${chars <= unused} (content only; section headers and retained evidence also need space)`;
            }
          }
          if (!add(`${path}: delivered section characters=${supplied?.bytes ?? 0}; recorded SHA256=${supplied?.sha256 ?? 'unavailable'}; current source matches=${matches ?? 'unknown'}; delivered ranges=${supplied ? supplied.ranges ? showRanges(supplied.ranges) : 'whole file' : 'none'}; initially requested ranges=${showRanges(requested)}; missing=${showRanges(missing)}; all missing ranges requested before follow-up=${previouslyRequested}; ${size}.`, request === undefined ? [name] : [name, beforeName])) {
            add('Additional source coverage facts omitted by diagnostic packet limit.'); break;
          }
        }
      }
    }
  }
  const postmortem = await loadPostmortem(directory);
  const summary = postmortem ? redact(postmortemLines(postmortem).join('\n')).slice(0, 2000) : '';
  if (summary) references.push(POSTMORTEM);
  return {facts: lines.join('\n'), postmortem: summary, references: [...new Set(references)]};
}
