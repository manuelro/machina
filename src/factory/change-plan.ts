import {z} from 'zod/v4';

const path = z.string().min(1).refine(value => !value.startsWith('/') && !value.includes('\\') && !value.split('/').includes('..'), 'Use a relative app path');
export const ChangePlan = z.object({
  summary: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1).max(8),
  changes: z.array(z.object({
    title: z.string().default(''), // short line for the operator; empty in plans saved before titles existed
    module: z.string().min(1), paths: z.array(path).min(1).max(12),
    action: z.enum(['modify', 'add', 'remove', 'reuse']), description: z.string().min(1)}).strict()).min(1).max(16),
  preserved: z.array(z.string().min(1)).max(8),
  validation: z.array(z.string().min(1)).min(1).max(8),
  risks: z.array(z.string().min(1)).max(8),
}).strict();
export type ChangePlan = z.infer<typeof ChangePlan>;

/** Existing paths must be grounded in the supplied inventory, including directory groups. */
export function validatePlanPaths(plan: ChangePlan, inventory: string[]): void {
  for (const change of plan.changes) for (const path of change.paths) {
    const normalized = path.replace(/^\.\//, '').replace(/\/$/, '');
    const exists = inventory.some(file => file === normalized || file.startsWith(normalized + '/'));
    if (change.action !== 'add' && !exists) throw new Error(`Change plan references an unknown existing path: ${path}`);
    if (change.action === 'add' && exists) throw new Error(`Change plan marks an existing path as new: ${path}`);
  }
}
