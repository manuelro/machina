import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Every template in prompts/ and the inputs the controller supplies to it. */
export const promptInputs = {
  'policy': [],
  'execution-contract': ['node_version'],
  'existing-app': ['source', 'omissions'],
  'specifier-chat': ['execution_contract', 'starting_request', 'contract', 'existing_app', 'brief', 'conversation', 'message'],
  'specifier-contract': ['policy', 'execution_contract', 'request', 'previous_contract', 'existing_app'],
  'specifier-clarify': ['request', 'contract', 'clarifications', 'question', 'existing_app'],
  'specifier-review': ['criterion_ids', 'contract', 'clarifications', 'builder_report', 'build_summary', 'checks', 'source_changes', 'source', 'existing_app'],
  'specifier-review-correction': ['review_prompt', 'scope_errors'],
  'builder': ['execution_contract', 'request', 'contract', 'existing_app', 'clarifications', 'prior_cycle', 'issues', 'verdicts', 'previous_build'],
} as const;
export type PromptName = keyof typeof promptInputs;
export type PromptRecord = {file: string; sha256: string};
type Inputs<Name extends PromptName> = Record<(typeof promptInputs)[Name][number], string>;
export type PromptSet = {
  render: <Name extends PromptName>(name: Name, inputs: Inputs<Name>) => string;
  /** Templates rendered so far, for the run report. */
  used: () => Record<string, PromptRecord>;
};

// {{name}} inserts an input. {{#name}}…{{/name}} is kept when the input is not
// empty, {{^name}}…{{/name}} when it is.
const TOKEN = /\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}|\{\{(\w+)\}\}/g;

/** Inserted values are never scanned again, so `{{…}}` in user text stays literal. */
export function renderTemplate(template: string, inputs: Record<string, string>): string {
  const value = (name: string): string => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`Missing prompt input: ${name}`);
    return inputs[name];
  };
  return template.replace(TOKEN, (_match, kind: string | undefined, section: string, body: string, name: string) =>
    kind ? ((value(section) !== '') === (kind === '#') ? renderTemplate(body, inputs) : '') : value(name));
}

function checkTemplate(name: string, template: string, allowed: readonly string[]): void {
  const rest = template.replace(TOKEN, (_match, kind: string | undefined, section: string, body: string, input: string) => {
    const used = kind ? section : input;
    if (!allowed.includes(used)) throw new Error(`prompts/${name}.md uses unknown input {{${used}}}. Available: ${allowed.join(', ') || 'none'}`);
    if (kind) checkTemplate(name, body, allowed);
    return '';
  });
  if (/\{\{|\}\}/.test(rest)) throw new Error(`prompts/${name}.md has an unmatched or malformed {{…}} tag`);
}

export const promptsDirectory = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** Read and check every template up front, before any paid call. */
export async function loadPrompts(directory = promptsDirectory): Promise<PromptSet> {
  const templates = new Map<string, {text: string; record: PromptRecord}>();
  for (const [name, allowed] of Object.entries(promptInputs)) {
    let raw: string;
    try {raw = await readFile(join(directory, `${name}.md`), 'utf8');}
    catch {throw new Error(`Cannot read prompts/${name}.md`);}
    const text = raw.replace(/\r?\n$/, '');
    if (!text.trim()) throw new Error(`prompts/${name}.md is empty`);
    checkTemplate(name, text, allowed);
    templates.set(name, {text, record: {file: `prompts/${name}.md`, sha256: createHash('sha256').update(raw).digest('hex')}});
  }
  const used: Record<string, PromptRecord> = {};
  return {
    render: (name, inputs) => {
      const template = templates.get(name)!;
      used[name] = template.record;
      return renderTemplate(template.text, inputs);
    },
    used: () => ({...used}),
  };
}
