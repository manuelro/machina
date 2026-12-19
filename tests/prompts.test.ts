import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AGREEMENT_LIMIT, agreementSteps, loadPrompts, promptInputs, promptsDirectory, renderTemplate, type PromptName} from '../src/factory/prompts.js';
import {ImprovementSpec, Spec, Submission, Clarification, Review, ChatReply, BrowserPlanReply, BrowserReadinessDiagnosis, wireSchema} from '../src/factory/messages.js';

async function withPrompts(change: (directory: string) => Promise<void>, run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'machina-prompts-'));
  try {await cp(promptsDirectory, directory, {recursive: true}); await change(directory); await run(directory);}
  finally {await rm(directory, {recursive: true, force: true});}
}

test('templates insert values and keep or drop optional sections', () => {
  assert.equal(renderTemplate('Hi {{name}}{{#note}} ({{note}}){{/note}}{{^note}} (none){{/note}}', {name: 'A', note: ''}), 'Hi A (none)');
  assert.equal(renderTemplate('Hi {{name}}{{#note}} ({{note}}){{/note}}{{^note}} (none){{/note}}', {name: 'A', note: 'n'}), 'Hi A (n)');
  assert.throws(() => renderTemplate('{{missing}}', {}), /Missing prompt input: missing/);
});
test('inserted text is never treated as a template or a replacement pattern', () => {
  assert.equal(renderTemplate('{{a}}|{{b}}', {a: '{{b}} $& $1', b: 'secret'}), '{{b}} $& $1|secret');
});
test('shipped templates load, and only rendered ones are recorded with their hash', async () => {
  const prompts = await loadPrompts();
  assert.deepEqual(prompts.used(), {});
  assert.match(prompts.render('execution-contract', {node_version: '24.0.0'}), /24\.0\.0/);
  const raw = await readFile(join(promptsDirectory, 'execution-contract.md'));
  assert.deepEqual(prompts.used(), {'execution-contract': {file: 'prompts/execution-contract.md', sha256: createHash('sha256').update(raw).digest('hex')}});
});
test('every prompt sent to an agent starts with the working agreement for its step; inserted parts do not repeat it', async () => {
  const prompts = await loadPrompts(); const render = prompts.render as (name: PromptName, inputs: Record<string, string>) => string;
  const steps = new Set<string>();
  for (const [name, step] of Object.entries(agreementSteps) as [keyof typeof agreementSteps, string | null][]) {
    const text = render(name, Object.fromEntries(promptInputs[name].map(input => [input, 'x'])));
    assert.equal(text.startsWith('Working agreement.'), step !== null, name); assert.equal(text.split('In this step:').length, step ? 2 : 1, name);
    if (step) {steps.add(step); assert.match(text, /Stay in scope\./); assert.match(text, /Fix causes, not symptoms\./); assert.match(text, /Never hide a gap/);}
  }
  assert.deepEqual([...steps].sort(), [...promptInputs['working-agreement']].sort()); assert.ok(prompts.used()['working-agreement']);
  // A correction carries the review prompt, and with it one copy of the agreement.
  const review = render('specifier-review', Object.fromEntries(promptInputs['specifier-review'].map(input => [input, 'x'])));
  assert.equal(render('specifier-review-correction', {review_prompt: review, scope_errors: 'x'}).split('Working agreement.').length, 2);
  await withPrompts(directory => writeFile(join(directory, 'working-agreement.md'), 'x'.repeat(AGREEMENT_LIMIT + 1)), async directory => {await assert.rejects(loadPrompts(directory), /over its limit/);});
  await withPrompts(directory => rm(join(directory, 'working-agreement.md')), async directory => {await assert.rejects(loadPrompts(directory), /Cannot read prompts\/working-agreement\.md/);});
});
test('a broken template is rejected on load with the file named', async () => {
  for (const [content, expected] of [
    ['Use {{requst}}', /builder\.md uses unknown input \{\{requst\}\}/],
    ['{{#issues}}open', /builder\.md has an unmatched/],
    ['{{#issues}}{{typo}}{{/issues}}', /unknown input \{\{typo\}\}/],
    ['  \n', /builder\.md is empty/],
  ] as const) {
    await withPrompts(directory => writeFile(join(directory, 'builder.md'), content), async directory => {
      await assert.rejects(loadPrompts(directory), expected);
    });
  }
  await withPrompts(directory => rm(join(directory, 'policy.md')), async directory => {
    await assert.rejects(loadPrompts(directory), /Cannot read prompts\/policy\.md/);
  });
});
test('wire schemas are strict, and only improvements ask for a change plan', () => {
  const check = (node: unknown): void => {
    if (Array.isArray(node)) {node.forEach(check); return;}
    if (!node || typeof node !== 'object') return;
    const value = node as Record<string, unknown>;
    if (value.type === 'object') {
      assert.equal(value.additionalProperties, false);
      assert.deepEqual([...(value.required as string[])].sort(), Object.keys(value.properties as object).sort());
    }
    Object.values(value).forEach(check);
  };
  for (const schema of [Spec, ImprovementSpec, Submission, Clarification, Review, ChatReply, BrowserPlanReply, BrowserReadinessDiagnosis]) {
    const wire = wireSchema(schema); check(wire);
    assert.doesNotMatch(JSON.stringify(wire), /"(default|pattern|\$schema)":/);
  }
  assert.ok(!('change_plan' in (wireSchema(Spec).properties as object)));
  assert.ok('change_plan' in (wireSchema(ImprovementSpec).properties as object));
});
