import {criterionSchema, factoryCheckSchema, browserObservationSchema} from './evidence.js';
import {readFile, readdir, stat, writeFile, rename} from 'node:fs/promises';
import {basename, dirname, join, resolve, relative} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import {runsDirectory} from './settings.js';
import {workspaceMatchesBuild} from './source-state.js';
import {humanVerified, isVerificationPending} from './review-outcome.js';
import {loadConfirmations} from './confirmation.js';
import {RunUsage} from './usage.js';
import {ChangePlan} from './change-plan.js';
import {SourceNeed} from './messages.js';
import type {RunReport} from './controller.js';
import {readRunFile} from './run-files.js';
import {AccountWindows} from '../runtime/bridge.js';

const count = z.number().int().nonnegative();
const strings = z.array(z.string());
const Report = z.object({
  demo: z.boolean().optional(),
  externalProject: z.string().optional(),
  selfHeal: z.string().optional(), trial: z.object({passed: z.boolean(), summary: z.string()}).optional(), notes: z.array(z.string()).optional(),
  resumedFrom: z.string().optional(), account: AccountWindows.optional(),
  replay: z.object({from: z.string(), live_from: z.number().int().positive().optional()}).optional(),
  browserEvidence: z.array(browserObservationSchema).optional(),
  browserCaptures: count.optional(),
  browserBlocker: z.string().optional(),
  prompts: z.record(z.string(), z.object({file: z.string(), sha256: z.string()})).optional(),
  criteria: z.array(criterionSchema).optional(), checks: z.array(factoryCheckSchema).optional(),
  sourceChanges: z.object({added: z.array(z.string()), modified: z.array(z.string()), removed: z.array(z.string())}).optional(),
  changePlan: ChangePlan.optional(),
  verificationNeeded: z.array(z.object({id: z.string(), description: z.string(), evidence: z.string()})).optional(),
  workspaceMatchesBuild: z.boolean().nullable().optional(),
  baseApp: z.object({runDirectory: z.string(), source: z.string()}).optional(),
  status: z.enum(['agent_reviewed', 'verification_needed', 'limit_reached', 'blocked', 'error', 'interrupted']),
  reason: z.string(), runDirectory: z.string(), transcript: z.string(), report: z.string(),
  build: z.string().nullable(), reviewedSource: z.string().nullable(), latestWorkspace: z.string(),
  review: z.object({status: z.enum(['accepted', 'revise']), criteria: z.array(z.object({
    id: z.string(), verdict: z.enum(['met', 'unmet', 'uncertain']), evidence: z.string(), gap: z.enum(['none', 'source', 'tests', 'browser']).optional(),
  })), issues: strings, needs: z.array(SourceNeed).optional()}).nullable(),
  selfReported: z.object({status: z.enum(['ready_for_review', 'question', 'blocked']), summary: z.string(),
    changed_files: strings, commands: strings, outcomes: strings, gaps: strings, question: z.string(), reason: z.string()}).nullable(),
  buildPassed: z.boolean().nullable(), cost_usd: z.number().nonnegative().nullable(),
  elapsed_seconds: z.number().nonnegative(), waiting_seconds: z.number().nonnegative().optional(), usage: RunUsage.optional(), gaps: strings, known_cost_usd: z.number().nonnegative(),
  unknown_cost_calls: count, agent_calls: count, agent_call_limit: count,
  cycles_used: count, cycles_limit: count, questions_used: count, questions_limit: count,
});

const Capture = z.object({records: z.array(browserObservationSchema).optional(), plan: z.object({supersedes: strings.optional()})});
/** Rebuilds a run's browser evidence from its captures, merged in order exactly as the live run did. */
export async function savedBrowserEvidence(directory: string, captures: number) {
  const {mergeBrowserEvidence} = await import('./browser.js'); let evidence: NonNullable<RunReport['browserEvidence']> = [];
  for (let number = 1; number <= captures; number++) {
    const capture = Capture.parse(parse(await readRunFile(directory, `browser-capture-${number}.yml`)));
    if (capture.records) evidence = mergeBrowserEvidence(evidence, capture.records, capture.plan.supersedes);
  }
  return evidence;
}

export type SavedRun = {file: string; modified: number};
export async function listSavedRuns(): Promise<SavedRun[]> {
  const reports: SavedRun[] = [];
  async function scan(directory: string, depth: number) {
    const entries = await readdir(directory, {withFileTypes: true});
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const folder = join(directory, entry.name); const file = join(folder, 'report.yml');
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile()) reports.push({file, modified: info.mtimeMs});
      else if (depth > 0) await scan(folder, depth - 1);
    }
  }
  await scan(runsDirectory(), 1).catch(error => {if (error.code !== 'ENOENT') throw error;});
  return reports.sort((a, b) => b.modified - a.modified || a.file.localeCompare(b.file));
}

/** Read an existing result without checking credentials, building or calling agents. */
export async function loadSavedRun(target: string): Promise<RunReport> {
  let file: string;
  if (target === 'latest') {
    const reports = await listSavedRuns();
    if (!reports.length) throw new Error(`No saved reports found in ${runsDirectory()}`);
    file = reports[0].file;
  } else {
    const path = resolve(target);
    file = (await stat(path)).isDirectory() ? join(path, 'report.yml') : path;
  }
  const parsed = Report.safeParse(parse(await readFile(file, 'utf8')));
  if (!parsed.success) throw new Error(`Invalid saved run report: ${file}`);
  const {browserCaptures, ...saved} = parsed.data; const report: RunReport = saved;
  if (browserCaptures !== undefined) report.browserEvidence = await savedBrowserEvidence(dirname(resolve(file)), browserCaptures);
  // Paths remain usable if a complete run folder was moved to another location.
  const oldRoot = resolve(report.runDirectory);
  const root = dirname(resolve(file));
  const relocate = (path: string) => path === oldRoot ? root
    : path.startsWith(oldRoot + '/') ? join(root, path.slice(oldRoot.length + 1)) : path;
  const currentWorkspace = relocate(report.latestWorkspace);
  const checkedSource = report.reviewedSource && relocate(report.reviewedSource);
  const loaded: RunReport = {...report, workspaceMatchesBuild: report.externalProject ? null : await workspaceMatchesBuild(currentWorkspace, checkedSource), runDirectory: root, report: resolve(file), transcript: relocate(report.transcript),
    latestWorkspace: relocate(report.latestWorkspace), reviewedSource: report.reviewedSource && relocate(report.reviewedSource),
    build: report.build && relocate(report.build)};
  const {confirmed, lapsed} = await loadConfirmations(loaded);
  return {...loaded, ...(confirmed.length ? {confirmed} : {}), ...(lapsed ? {confirmationLapsed: true} : {})};
}

export type SavedApp = SavedRun & {name: string; projectDirectory: string; versions: number; verificationPending?: boolean};
const Library = z.object({version: z.literal(1), hiddenProjects: z.array(z.string()), names: z.record(z.string(), z.string().min(1))});
const libraryFile = () => join(runsDirectory(), '.app-library.json');
async function readLibrary(): Promise<z.infer<typeof Library>> {
  try {return Library.parse(JSON.parse(await readFile(libraryFile(), 'utf8')));}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {version: 1, hiddenProjects: [], names: {}}; throw error;}
}
const projectKey = (directory: string) => relative(runsDirectory(), directory);
async function appManifest(report: RunReport): Promise<Record<string, unknown> | undefined> {
  if (report.externalProject) {
    try {
      const manifest = JSON.parse(await readFile(join(report.externalProject, 'package.json'), 'utf8'));
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) return manifest;
    } catch { /* A local project need not use npm or have a package manifest. */ }
    return {name: basename(report.externalProject)};
  }
  for (const source of [report.reviewedSource, report.latestWorkspace]) {
    if (!source) continue;
    try {
      const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) continue;
      const entries = await readdir(source);
      if (entries.some(name => ['index.html', 'src', 'app', 'pages', 'components'].includes(name))) return manifest;
    } catch { /* Contract-only or missing workspaces are not saved apps. */ }
  }
}
async function friendlyName(report: RunReport, manifest: Record<string, unknown>): Promise<string> {
  const configured = manifest.displayName ?? manifest.productName ?? manifest.name;
  let name = typeof configured === 'string' ? configured.replace(/^@[^/]+\//, '') : '';
  if (!name || ['app', 'my-app', 'vite-project', 'next-app', 'fixture-app'].includes(name)) {
    try {const request = parse(await readFile(join(report.runDirectory, 'request.yml'), 'utf8')); name = typeof request?.name === 'string' ? request.name : '';}
    catch { /* Fall back to the run's descriptive name without its random suffix. */ }
  }
  if (!name) name = basename(report.runDirectory).replace(/-[A-Za-z0-9]{6}$/, '');
  return name.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}
/** The name shown in Saved apps, or one derived from the app's manifest or request. */
export async function appName(report: RunReport): Promise<string> {
  const {names} = await readLibrary();
  return names[projectKey(report.runDirectory)] ?? (report.baseApp && names[projectKey(report.baseApp.runDirectory)])
    ?? friendlyName(report, await appManifest(report) ?? {});
}
async function projectGroups() {
  const rows: {file: string; modified: number; report: RunReport; originalDirectory: string}[] = [];
  for (const entry of await listSavedRuns()) {
    try {
      const original = parse(await readFile(entry.file, 'utf8'));
      if (original.demo || original.selfHeal) continue; // demo runs and repairs of Machina are not the operator's apps
      rows.push({...entry, report: await loadSavedRun(entry.file), originalDirectory: resolve(original.runDirectory)});
    } catch { /* Malformed run artifacts cannot become app entries. */ }
  }
  const aliases = new Map(rows.flatMap(row => [[row.report.runDirectory, row], [row.originalDirectory, row]] as const));
  const groups = new Map<string, typeof rows>();
  const externalRoots = new Map<string, string>();
  for (const row of [...rows].reverse()) if (row.report.externalProject && !externalRoots.has(row.report.externalProject)) externalRoots.set(row.report.externalProject, row.report.runDirectory);
  for (const row of rows) {
    if (row.report.externalProject) {
      const key = externalRoots.get(row.report.externalProject)!;
      const group = groups.get(key) ?? []; group.push(row); groups.set(key, group); continue;
    }
    let root = row; const seen = new Set<string>();
    while (root.report.baseApp && !seen.has(root.report.runDirectory)) {
      seen.add(root.report.runDirectory);
      const parent = aliases.get(resolve(root.report.baseApp.runDirectory));
      if (!parent) break;
      root = parent;
    }
    if (root.report.baseApp) continue; // orphaned/cyclic improvements are not new apps
    const group = groups.get(root.report.runDirectory) ?? [];
    group.push(row); groups.set(root.report.runDirectory, group);
  }
  return {rows, groups};
}

/** One entry per generated app or external source directory, with its run history. */
export async function listSavedApps(): Promise<SavedApp[]> {
  const library = await readLibrary(); const {rows, groups} = await projectGroups();
  const apps: SavedApp[] = [];
  for (const [directory, group] of groups) {
    if (library.hiddenProjects.includes(projectKey(directory))) continue;
    const root = rows.find(row => row.report.runDirectory === directory)!;
    const manifest = await appManifest(root.report);
    if (!manifest) continue;
    // Open the latest accepted or current, passing verification-pending build.
    // Requests and failed implementation attempts never replace the app.
    let current = root;
    for (const row of group) {
      if (((row.report.status === 'agent_reviewed' && (row.report.externalProject || row.report.buildPassed)) || isVerificationPending(row.report) || humanVerified(row.report)) && await appManifest(row.report)) {current = row; break;}
    }
    apps.push({file: current.file, modified: current.modified, projectDirectory: directory, versions: group.length, verificationPending: isVerificationPending(current.report),
      name: library.names[projectKey(directory)] ?? await friendlyName(root.report, manifest)});
  }
  return apps.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
}

/** Remove other existing apps from the library while preserving their artifacts. */
export async function keepOnlySavedApp(directory: string, name: string): Promise<void> {
  const target = resolve(directory); const {rows, groups} = await projectGroups();
  const kept = rows.find(row => row.report.runDirectory === target && !row.report.baseApp);
  if (!kept || !await appManifest(kept.report)) throw new Error('The app to keep must have generated source.');
  const library = await readLibrary();
  library.hiddenProjects = [...new Set([...library.hiddenProjects, ...[...groups.keys()].map(projectKey)])].filter(key => key !== projectKey(target));
  library.names[projectKey(target)] = name;
  const temporary = libraryFile() + '.tmp';
  await writeFile(temporary, JSON.stringify(library, null, 2) + '\n'); await rename(temporary, libraryFile());
}
