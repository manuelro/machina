import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Every template in prompts/ and the inputs the controller supplies to it. */
export const promptInputs = {
  'working-agreement': ['agree', 'plan', 'build', 'review', 'check', 'explain', 'assess'],
  'self-introspect': ['scope', 'history', 'source', 'gaps', 'correction'],
  'browser-readiness': ['request', 'contract', 'source', 'browser_evidence', 'plan', 'problems'],
  'browser-plan': ['browser_criteria', 'request', 'contract', 'source', 'browser_evidence', 'required_viewports'],
  'policy': [],
  'external-policy': [],
  'execution-contract': ['node_version'],
  'external-execution-contract': ['node_version'],
  'existing-app': ['source', 'omissions'],
  'specifier-chat': ['execution_contract', 'starting_request', 'contract', 'existing_app', 'brief', 'conversation', 'message'],
  'specifier-contract': ['policy', 'execution_contract', 'request', 'previous_contract', 'existing_app'],
  'specifier-clarify': ['request', 'contract', 'clarifications', 'question', 'existing_app'],
  'source-needs': ['requests_left', 'results'],
  'specifier-review': ['prior_review', 'source_needs', 'criterion_ids', 'contract', 'clarifications', 'builder_report', 'build_summary', 'checks', 'source_changes', 'source', 'existing_app', 'browser_evidence'],
  'external-specifier-review': ['prior_review', 'source_needs', 'criterion_ids', 'contract', 'clarifications', 'builder_report', 'build_summary', 'checks', 'source_changes', 'source', 'existing_app', 'browser_evidence'],
  'specifier-review-correction': ['review_prompt', 'scope_errors'],
  'postmortem': ['request', 'diagnosis', 'undelivered', 'timeline', 'errors', 'references'],
  'self-heal': ['evidence_only', 'request', 'diagnosis', 'undelivered', 'timeline', 'errors', 'references', 'code_changed', 'source', 'facts', 'postmortem', 'earlier_attempts'],
  'self-heal-review': ['results', 'previous', 'edits'],
  'builder': ['execution_contract', 'request', 'contract', 'existing_app', 'clarifications', 'prior_cycle', 'issues', 'verdicts', 'previous_build', 'browser_evidence', 'verification_plan', 'model_limit', 'command_limit', 'repair', 'earlier_work'],
  'external-builder': ['execution_contract', 'request', 'contract', 'existing_app', 'clarifications', 'prior_cycle', 'issues', 'verdicts', 'previous_build', 'browser_evidence', 'verification_plan', 'model_limit', 'command_limit', 'repair', 'earlier_work'],
} as const;
export type PromptName = keyof typeof promptInputs;
/**
 * Every prompt sent to an agent starts with `prompts/working-agreement.md` and the lines in it for that step.
 * `null` is only for text placed inside another prompt, which already has it. A new template does not compile until it is listed.
 */
export const agreementSteps: Record<Exclude<PromptName, 'working-agreement'>, (typeof promptInputs)['working-agreement'][number] | null> = {
  'specifier-chat': 'agree', 'specifier-clarify': 'agree', 'specifier-contract': 'plan', 'builder': 'build', 'external-builder': 'build',
  'specifier-review': 'review', 'external-specifier-review': 'review', 'browser-plan': 'check', 'browser-readiness': 'check',
  'self-heal': 'explain', 'postmortem': 'explain', 'self-introspect': 'assess',
  'policy': null, 'external-policy': null, 'execution-contract': null, 'external-execution-contract': null, 'existing-app': null, 'self-heal-review': null, 'source-needs': null,
  'specifier-review-correction': null, // repeats the whole review prompt
};
/** The most the agreement may add to a prompt. Prompts with a size limit of their own allow this much on top, so it never displaces evidence. */
export const AGREEMENT_LIMIT = 4000;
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
    if (!allowed.includes(used)) throw new Error(`prompts/${name}.md uses unknown input {{${used}}}. Available: ${allowed.join(', ') || 'none'}. If Machina was updated while it was open, restart it`);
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
    if (name === 'working-agreement' && text.length > AGREEMENT_LIMIT) throw new Error(`prompts/${name}.md is over its limit of ${AGREEMENT_LIMIT} characters`);
    templates.set(name, {text, record: {file: `prompts/${name}.md`, sha256: createHash('sha256').update(raw).digest('hex')}});
  }
  const used: Record<string, PromptRecord> = {};
  const fill = (name: PromptName, inputs: Record<string, string>) => {
    const template = templates.get(name)!;
    used[name] = template.record;
    return renderTemplate(template.text, inputs);
  };
  return {
    render: (name, inputs) => {
      const text = fill(name, inputs); const step = name === 'working-agreement' ? null : agreementSteps[name as keyof typeof agreementSteps];
      if (!step) return text;
      const agreement = fill('working-agreement', Object.fromEntries(promptInputs['working-agreement'].map(input => [input, input === step ? 'yes' : ''])));
      return `${agreement.trimEnd()}\n\n${text}`;
    },
    used: () => ({...used}),
  };
}
