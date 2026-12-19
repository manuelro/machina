import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToString} from 'ink';
import {ContractView, contractPages} from '../src/cli/ui/contract.js';
import type {ContractPreview} from '../src/factory/controller.js';
import {Spec, wireSchema} from '../src/factory/messages.js';

const overview = {summary: 'A habit tracker.', stack: ['TypeScript', 'Vite'], reuses_existing_assets: false, assets_note: 'greenfield build'};
const contract: ContractPreview = {overview, assumptions: ['Habits are daily', 'Not included:\nediting, un-marking'], criteria: [
  {id: 'AC-01', title: 'Add a habit by name', description: 'Submitting a non-blank name adds it', scope: 'change', verification: 'test'},
  {id: 'AC-02', title: 'Show a visible error', description: 'A visible message appears', scope: 'change', verification: 'browser'}]};
const draw = (value: ContractPreview, page = 0, columns = 80) => renderToString(<ContractView contract={value} page={page} columns={columns} runtime="Claude" rounds={3} noColor/>, {columns});

test('the summary shows every requirement, how it is checked, and every assumption', () => {
  const text = draw(contract);
  assert.match(text, /1 {2}Add a habit by name\s+test/); assert.match(text, /2 {2}Show a visible error\s+needs a browser/);
  assert.match(text, /•\s+Habits are daily/); assert.match(text, /•\s+Not included: editing, un-marking/);
  assert.match(text, /Machina can't check items marked "needs a browser"/);
  assert.doesNotMatch(text, /TypeScript|greenfield|Submitting/);
  assert.match(draw(contract, 1), /AC-01\s+Submitting a non-blank name adds it\s+Checked by: test/);
  assert.match(draw(contract, 1), /Likely built with: TypeScript, Vite/);
});

test('untitled criteria fall back to their wording on one line, and narrow terminals keep the check visible', () => {
  const text = draw({...contract, criteria: [{id: 'AC-01', description: 'A very long sentence '.repeat(20), verification: 'test'}]}, 0, 50);
  assert.match(text, /1 {2}A very long.*…\s*test/);
});

test('long criteria continue on another page without losing any', () => {
  const criteria = Array.from({length: 9}, (_, i) => ({id: `AC-0${i + 1}`, description: 'x'.repeat(300)}));
  const pages = contractPages({...contract, criteria}, 80).filter(page => page.tab === 'Full criteria');
  assert.ok(pages.length > 1); assert.deepEqual(pages.flatMap(page => page.criteria.map(c => c.id)), criteria.map(c => c.id));
});

test('preserved behavior is separate from new work, using contract criteria before plan notes', () => {
  const criteria = [contract.criteria[0], {id: 'AC-02', title: 'Saved habits', description: 'Still load', scope: 'preservation' as const, verification: 'test' as const}];
  assert.match(draw({...contract, criteria}), /It must\s+1 {2}Add a habit by name\s+test\s+It must keep\s+2 {2}Saved habits\s+test/);
});

test('agents must send titles, while contracts saved without them still load', () => {
  const schema = wireSchema(Spec) as {properties: {criteria: {items: {required: string[]}}}};
  assert.ok(schema.properties.criteria.items.required.includes('title'));
  assert.equal(Spec.parse({overview, assumptions: [], criteria: [{id: 'AC-01', description: 'Old'}]}).criteria[0].title, '');
});

test('the change plan lists each path once, pages long plans, and leaves reused parts out', () => {
  const change = (action: 'add' | 'modify' | 'remove' | 'reuse', paths: string[], title = '') => ({title, module: 'Part', paths, action, description: 'A long explanation for the Builder'});
  const changePlan = {summary: 'S', steps: ['Internal step'], preserved: ['Saved data'], validation: ['Run the build'], risks: ['Nobody will check the look.'],
    changes: [change('add', ['a.ts'], 'Adds a rule'), change('modify', ['b.ts', 'c.ts'], 'Uses the rule'), change('remove', ['d.ts']), change('reuse', ['e.ts'], 'Kept')]};
  const text = draw({...contract, changePlan, planFile: '/runs/one/change-plan.yml'}, 1);
  assert.match(text, /1 new · 2 changed · 1 removed/); assert.match(text, /\+ a\.ts\s+Adds a rule\s+~ b\.ts\s+Uses the rule\s+~ c\.ts\s+- d\.ts\s+A long explanation/);
  assert.match(text, /Won't change\s+•\s+Saved data/); assert.match(text, /Full plan: .*change-plan\.yml/); assert.doesNotMatch(text, /e\.ts|Internal step|Run the build/);
  assert.match(draw({...contract, changePlan}), /Worth knowing\s+!\s+Nobody will check the look\./);
  const long = {...changePlan, changes: Array.from({length: 13}, (_, i) => change('add', [`file-${i}.ts`], 'Adds it'))};
  assert.equal(contractPages({...contract, changePlan: long}, 80).filter(page => page.tab === 'Change plan').length, 2);
  assert.match(draw({...contract, changePlan: long}, 2), /Change plan 2\/2[\s\S]*file-12\.ts[\s\S]*Won't change/);
});

test('the contract summary never grows past the window', () => {
  const many = {overview: {summary: 'S'.repeat(120), stack: [], reuses_existing_assets: false, assets_note: ''}, assumptions: Array.from({length: 5}, (_, i) => `Assumption ${i} `.repeat(7)),
    criteria: Array.from({length: 8}, (_, i) => ({id: `AC-0${i + 1}`, title: `Item ${i}`, description: 'D'.repeat(200), scope: i < 5 ? 'change' as const : 'preservation' as const}))};
  const summary = (columns: number, rows?: number) => contractPages(many, columns, rows).filter(page => page.tab === 'Summary');
  assert.equal(summary(100).length, 1); assert.equal(summary(100)[0].sideBySide, false);
  assert.equal(summary(140, 37)[0].sideBySide, true); assert.ok(summary(70, 30).length > 1);
  assert.deepEqual([...new Set(summary(70, 30).flatMap(page => page.sections.map(section => section.title.replace(' (continued)', ''))))], ['It must', 'It must keep', "Assumed, because you didn't say"]);
  assert.equal(summary(70, 24).flatMap(page => page.sections.flatMap(section => section.criteria ?? [])).length, 8); // nothing is lost between pages
});


test('external contracts announce automatic browser use before approval without claiming readiness', () => {
  const automatic: ContractPreview = {...contract, browserVerification: 'automatic'};
  const text = draw(automatic);
  assert.match(text, /browser \(automatic\)/);
  assert.match(text, /Browser: automatic after approval/);
  assert.match(text.replace(/\s+/g, ' '), /Availability is checked during the run/);
  assert.doesNotMatch(text, /Check them yourself|Machina can't check/);
  const fullPage = contractPages(automatic, 80).findIndex(page => page.tab === 'Full criteria');
  assert.match(draw(automatic, fullPage), /Machina automatically, in Chromium/);
  const source = draw({...automatic, criteria: [{id: 'AC-01', description: 'Update a utility', verification: 'source'}]});
  assert.match(source, /Browser: not needed for this contract/);
});
