import {constants} from 'node:fs';
import {lstat, open, readdir, readFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {createGunzip, gunzip} from 'node:zlib';

const unzip = promisify(gunzip);
/** Reads a run file whether or not storage has compressed it since. Missing files fail with ENOENT, as `readFile` does. */
export async function readRunFile(directory: string, name: string): Promise<string> {
  try {return await readFile(join(directory, name), 'utf8');}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const packed = await readFile(join(directory, `${name}.gz`)).catch(() => undefined);
    if (!packed) throw error;
    return (await unzip(packed)).toString('utf8');
  }
}
/** File names as they were first saved, without the compression suffix. */
export async function runFileNames(directory: string): Promise<string[]> {
  return [...new Set((await readdir(directory)).map(name => name.replace(/\.gz$/, '')))];
}

/** How often one round may fetch source that the reviewer says it still lacks. Each time costs one more review. */
export const MAX_SOURCE_RETRIEVALS = 3;
/** Files of one retrieval in a round. `latest` always describes the last source the reviewer received; `pass` stays as that call received it. `review` asked for it. */
export const contextFiles = (round: number | string, pass: number) => ({latest: `bundle-${round}-context.yml`, pass: `bundle-${round}-context-${pass}.yml`, review: `agent-review-${round}-before-context${pass > 1 ? `-${pass}` : ''}.yml`});
/** What `bundle-N-context.yml` was selected from: the review that asked for it, and the bundle that review had been given. */
export function contextInputs(names: string[], round: number | string): {review: string; bundle: string; pass: number} {
  let pass = 1; while (names.includes(contextFiles(round, pass + 1).review)) pass++;
  return {review: contextFiles(round, pass).review, bundle: pass > 1 ? contextFiles(round, pass - 1).pass : `bundle-${round}.yml`, pass};
}
/** Every request for missing source in a round, what each returned, and why the requests ended. */
export const requestsFile = (round: number | string) => `source-requests-${round}.yml`;

export type BoundedRunRead = {text: string; bytes: number; truncated: boolean; compressed: boolean};
/** Streaming read for Self evidence. Never inflates a whole artifact before truncating.
 * The caller charges attempts (including failures), bytes and elapsed time to its session.
 * A deadline is absolute, so repeated reads cannot reset the retrieval allowance. */
export async function readBoundedRunFile(directory: string, name: string, options: {
  maxBytes: number; deadline: number; signal?: AbortSignal; compressed?: boolean;
}): Promise<BoundedRunRead> {
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0 || !Number.isFinite(options.deadline)) throw new Error('Invalid evidence read limits');
  if (!name || isAbsolute(name) || name.includes('\\') || name.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid evidence path');
  const root = resolve(directory); const file = resolve(root, name);
  const check = () => {
    options.signal?.throwIfAborted();
    if (Date.now() >= options.deadline) throw new Error('Evidence read deadline reached');
  };
  check();
  let parent = dirname(file);
  while (true) {
    const info = await lstat(parent); check();
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Evidence directories cannot be links');
    if (dirname(parent) === parent) break;
    parent = dirname(parent);
  }
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let compressed = false;
  const handle = await open(file, flags).catch(async error => {
    if (error.code !== 'ENOENT' || options.compressed === false) throw error;
    compressed = true; return open(`${file}.gz`, flags);
  });
  let source: ReturnType<typeof handle.createReadStream> | undefined;
  let decoded: ReturnType<typeof createGunzip> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Evidence must be a regular file');
    check();
    const cancellation = new AbortController();
    const abort = () => cancellation.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', abort, {once: true});
    timer = setTimeout(() => cancellation.abort(new Error('Evidence read deadline reached')), Math.min(2_147_483_647, Math.max(1, options.deadline - Date.now())));
    source = handle.createReadStream({autoClose: false, highWaterMark: 16 * 1024, signal: cancellation.signal});
    if (compressed) {decoded = createGunzip(); source.on('error', error => decoded?.destroy(error)); source.pipe(decoded);}
    const chunks: Buffer[] = []; let bytes = 0; let truncated = false;
    try {
      for await (const chunk of decoded ?? source) {
        check(); const data = Buffer.from(chunk);
        const available = options.maxBytes - bytes;
        if (data.length > available) {chunks.push(data.subarray(0, available)); bytes += available; truncated = true; break;}
        chunks.push(data); bytes += data.length;
      }
      // A partial UTF-8 sequence at the byte boundary is not supplied as fabricated text.
      const text = new TextDecoder('utf-8').decode(Buffer.concat(chunks, bytes), {stream: truncated});
      return {text, bytes, truncated, compressed};
    } finally {options.signal?.removeEventListener('abort', abort);}
  } finally {
    if (timer) clearTimeout(timer);
    decoded?.destroy(); source?.destroy(); await handle.close();
  }
}
