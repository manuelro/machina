/** Run from the repository root: node --import tsx examples/custom-check.ts */
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkBuild} from '../src/factory/check.js';
import {createApp, type CheckFn} from '../src/factory/controller.js';
import {Settings} from '../src/factory/settings.js';
import {demoAgent, demoRequest} from '../src/demo/agent.js';

const expectedTitle = process.env.MACHINA_EXAMPLE_TITLE ?? 'Habit tracker';
const output = await mkdtemp(join(tmpdir(), 'machina-custom-check-'));
const settings = Settings.parse({runtime: 'claude', limits: {
  cycles: 2, questions: 2, agent_seconds: 60, run_seconds: 600,
  check_seconds: 300, allowance_usd: 5, minimum_call_usd: 0.25,
}});

// Preserve the standard checks and append one observation about their built output.
const check: CheckFn = async (...args) => {
  const result = await checkBuild(...args);
  if (!result.passed || !result.dist) return result;
  const html = await readFile(join(result.dist, 'index.html'), 'utf8');
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1];
  const passed = title === expectedTitle;
  const reason = passed ? 'Built page title matches the expected title'
    : `Built page title was ${JSON.stringify(title ?? null)}; expected ${JSON.stringify(expectedTitle)}`;
  const log = join(result.directory, 'title-check.log');
  await writeFile(log, reason + '\n');
  return {...result, passed, reason, checks: [...result.checks, {
    kind: 'build', passed, command: ['in-process', 'built-page-title'], log, reason,
  }]};
};

const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
console.log(`Temporary artifacts: ${output}`);
try {
  const report = await createApp(demoRequest, settings, controller.signal,
    event => console.log(event.message), {
      agent: demoAgent('new app', 0), check, demo: true, runsDirectory: output,
      confirm: async preview => {
        assert.equal(preview.criteria.length, 5);
        return true; // Only this fixed, scripted demonstration is auto-approved.
      },
    });
  console.log(`Result: ${report.status}`);
  console.log(`Report: ${report.report}`);
  if (report.status !== 'agent_reviewed') process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', cancel);
}
