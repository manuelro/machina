import {omitSourceEntry} from './source-files.js';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import {ChangePlan} from './change-plan.js';
import type {RunReport} from './controller.js';

export type ProjectOverview = {summary: string; stack: string[]; modules: string[]; source: string; note: string; plan?: ChangePlan};
const Metadata = z.object({overview: z.object({summary: z.string(), stack: z.array(z.string())}), change_plan: ChangePlan.optional()});

/** Saved metadata and a source inventory only; opening a project never calls an agent. */
export async function projectOverview(report: RunReport): Promise<ProjectOverview> {
  let spec: z.infer<typeof Metadata> | undefined;
  try {spec = Metadata.parse(parse(await readFile(join(report.runDirectory, 'spec.yml'), 'utf8')));} catch { /* Older or partial runs may lack a contract. */ }
  const source = report.status === 'agent_reviewed' && report.reviewedSource ? report.reviewedSource : report.latestWorkspace;
  const modules = new Set<string>(); let files = 0; let note = '';
  async function walk(directory: string, prefix = ''): Promise<void> {
    for (const entry of (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      if (omitSourceEntry(entry.name) || entry.isSymbolicLink()) continue;
      if (files >= 5000) {note = 'Source inventory limited to 5,000 files.'; return;}
      const path = prefix + entry.name;
      if (entry.isDirectory()) await walk(join(directory, entry.name), path + '/');
      else if (entry.isFile()) {
        files++;
        const parts = path.split('/');
        modules.add(parts.length > 2 ? parts.slice(0, 2).join('/') + '/' : path);
      }
    }
  }
  try {await walk(source);} catch {note = 'Source inventory is unavailable; saved artifacts can still be inspected.';}
  return {summary: spec?.overview.summary ?? report.selfReported?.summary ?? 'No saved app overview is available.',
    stack: spec?.overview.stack ?? [], source, modules: [...modules].sort(), note, plan: report.changePlan ?? spec?.change_plan};
}
