import {readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {z} from 'zod/v4';
import {ChangePlan} from './change-plan.js';
import type {RunReport} from './controller.js';

/** `note` says what is wrong with the saved source, and is empty when nothing is. */
export type ProjectOverview = {title?: string; summary: string; stack: string[]; source: string; note: string; plan?: ChangePlan};
const Metadata = z.object({overview: z.object({title: z.string().optional(), summary: z.string(), stack: z.array(z.string())}), change_plan: ChangePlan.optional()});

/** Saved metadata only; opening a project never calls an agent or reads its source. */
export async function projectOverview(report: RunReport): Promise<ProjectOverview> {
  let spec: z.infer<typeof Metadata> | undefined;
  try {spec = Metadata.parse(parse(await readFile(join(report.runDirectory, 'spec.yml'), 'utf8')));} catch { /* Older or partial runs may lack a contract. */ }
  const source = report.externalProject ?? (report.status === 'agent_reviewed' && report.reviewedSource ? report.reviewedSource : report.latestWorkspace);
  const found = await stat(source).then(info => info.isDirectory(), () => false);
  return {...(spec?.overview.title ? {title: spec.overview.title} : {}), summary: spec?.overview.summary ?? report.selfReported?.summary ?? 'No saved app overview is available.',
    stack: spec?.overview.stack ?? [], source, note: found ? '' : 'The source folder cannot be found. The saved records can still be read.', plan: report.changePlan ?? spec?.change_plan};
}
