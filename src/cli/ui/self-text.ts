import {spokenMinutes} from '../../factory/clock.js';
import type {Fix} from '../../factory/run-index.js';
import type {SelfSession} from '../../factory/self.js';
import type {SelfSuggestion} from '../../factory/self-store.js';
import type {SelfLimits} from '../../factory/settings.js';
import {oneLine, terminalText} from './terminal_text.js';
import type {ThemeToken} from './theme.js';
import {clock, dollars} from './usage.js';

/** One statement on an introspection screen. Without a label it uses the whole width; an empty label keeps it under the one above. `raw` keeps the spacing of a saved file. */
export type Row = {label?: string; text: string; tone?: ThemeToken; bold?: boolean; /** An empty line above it. A soft one is given up when that keeps the section on one page. */ gap?: boolean | 'soft'; raw?: boolean};
/** Always starts on a page of its own. The name tells what the next page holds. */
export type Section = {name?: string; rows: Row[]};
export type Line = {/** A label on a line of its own, which must not end a page. */ heads?: boolean; /** Goes on from the line above. */ continues?: boolean; label: string; labelWidth: number; text: string; tone?: ThemeToken; bold?: boolean};
export type Page = {name?: string; lines: Line[]};

function wrap(text: string, width: number): string[] {
  const lines: string[] = []; let rest = text;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width); const cut = space > width / 3 ? space : width;
    lines.push(rest.slice(0, cut)); rest = rest.slice(cut).trimStart();
  }
  return [...lines, rest];
}
/** Lines that fit, so that a page never scrolls out of the window. Labels stand above their text when there is no room beside it. */
export function pagesOf(sections: Section[], columns: number, height: number): Page[] {
  const width = Math.max(12, Math.min(columns - 4, 100));
  return sections.flatMap(({name, rows}) => {
    const widest = Math.max(0, ...rows.map(row => row.label?.length ?? 0)); const beside = widest + (widest < 3 ? 2 : 3); const column = widest && width - beside >= 26 ? beside : 0;
    const build = (soft: boolean) => {const lines: Line[] = []; for (const {label, text, tone, bold, gap, raw} of rows) {
      const labelWidth = label === undefined ? 0 : column;
      const style = {...(tone ? {tone} : {}), ...(bold ? {bold} : {})};
      if (gap === 'soft' ? soft : gap) lines.push({label: '', labelWidth: 0, text: ''});
      if (label && !labelWidth) lines.push({label: '', labelWidth: 0, text: label, bold: true, heads: true});
      wrap(raw ? terminalText(text).replace(/\t/g, '  ') : oneLine(text), width - labelWidth).forEach((part, index) => lines.push({label: index || !labelWidth ? '' : label ?? '', labelWidth, text: part, ...style, ...(index ? {continues: true} : {})}));
    } return lines;};
    const roomy = build(true); const lines = roomy.length > height ? build(false) : roomy;
    const pages: Page[] = [];
    for (let at = 0; at < lines.length;) {
      while (at < lines.length && !lines[at].text && !lines[at].label) at++; // a page never opens with an empty line
      if (at >= lines.length) break;
      let end = Math.min(lines.length, at + height);
      let whole = end; while (whole < lines.length && whole > at && lines[whole].continues) whole--; // an item stays together, unless that would leave the page half empty
      if (whole - at > height / 2) end = whole;
      while (end < lines.length && end > at + 1 && (lines[end - 1].heads || !lines[end - 1].text)) end--;
      pages.push({...(name ? {name} : {}), lines: lines.slice(at, end)}); at = end;
    }
    return pages;
  });
}

const times = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const runtimeName = (runtime?: string) => runtime === 'codex' ? 'Codex' : runtime === 'claude' ? 'Claude' : 'not available';
export const suggestionLabels: Record<string, string> = {
  review_retrieval: 'Reviews keep missing source they need', readiness_diagnosis: 'Browser checks keep needing diagnosis',
  recurring_failure: 'The same failure keeps coming back', operator_rejection: 'You rejected a result it had accepted',
};
export function suggestionRows(suggestion: SelfSuggestion): Row[] {
  const note = (text: string): Row => ({text: `! ${text}`, tone: 'warning', gap: true});
  return [{text: suggestionLabels[suggestion.rule] ?? 'Something worth a look', bold: true},
    {label: 'Seen', text: `${times(suggestion.count, 'time')}, in ${times(suggestion.runs.length, 'run')}`, gap: true},
    {label: 'Cause', text: 'Not known. It may not be a fault in Machina.'},
    ...(suggestion.evidenceChanged ? [{label: 'Why again', text: 'It happened again after you put it aside.'}] : []),
    ...(suggestion.sharedRecovery ? [note('Some of these runs continue one another, so they count for less.')] : []),
    ...(suggestion.referencesOmitted ? [note('Some of the evidence is missing.')] : [])];
}

const FEW_RUNS = 5;
/** Everything that bears on paying for it, and nothing else. Codex gets one call: a correction needs the cost of the first.  `runs` is undefined while they are being counted. */
export function scopeRows({about, runs, limits, runtime, allowance, demo}: {about?: string; runs?: number; limits: SelfLimits; runtime?: string; allowance: number; demo?: boolean}): Row[] {
  return [{text: about ? `Let Machina look into this: ${about}?` : 'Let Machina look for ways to improve itself?', bold: true},
    {label: 'Reads', text: runs === undefined ? 'counting recent runs…' : runs ? `${times(runs, 'recent run')} and Machina's current code` : "Machina's current code; no runs are recorded yet", gap: true},
    {label: 'Gives you', text: 'findings to read; it changes nothing'},
    ...(demo ? [{label: 'Runs on', text: 'scripted replies, about sample runs'}, {label: 'Cost', text: `nothing here; a real one costs up to ${dollars(allowance)}, apart from your runs`}] : [
    {label: 'Runs on', text: `${runtimeName(runtime)} · up to ${spokenMinutes(limits.seconds)}, ${times(runtime === 'codex' ? 1 : limits.calls, 'call')}`},
    runtime === 'codex' ? {label: 'Cost', text: `! Codex doesn't report cost, so the ${dollars(allowance)} limit can't stop it`, tone: 'warning' as const} : {label: 'Cost', text: `up to ${dollars(allowance)}, apart from your runs`}]),
    ...(runs !== undefined && runs < FEW_RUNS ? [{text: `! ${runs ? `Only ${times(runs, 'run')} recorded` : 'No runs recorded'}, so it may just ask for more evidence`, tone: 'warning' as const, gap: true}] : [])];
}

/** For a window too small for all of it: the cost comes right after the question, so it is seen before paying. */
export const costFirst = ([question, ...rows]: Row[]): Row[] => {
  const cost = rows.filter(row => row.label === 'Cost').map(row => ({...row, gap: true}));
  return [question, ...cost, ...rows.filter(row => row.label !== 'Cost').map(row => row.label === 'Reads' ? {...row, gap: false} : row)];
};

const size = (bytes: number) => bytes >= 1048576 ? `${Number((bytes / 1048576).toFixed(1))} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`;
const count = (value: number) => Math.round(value).toLocaleString('en-US');
const limitText: Record<keyof SelfLimits, [string, (value: number) => string]> = {
  seconds: ['Whole introspection', clock], calls: ['Model calls', count], prompt_characters: ['Text sent, in characters', count],
  window_days: ['Days of history', count], runs: ['Runs, in summary', count], detailed_runs: ['Runs, in detail', count], reads: ['Run files read', count],
  history_bytes: ['Run data read', size], history_characters: ['Run text sent, in characters', count], retrieval_seconds: ['Time to read runs', clock],
  source_files: ['Code files', count], source_reads: ['Code files read', count], source_bytes: ['Code read', size], source_seconds: ['Time to read code', clock],
};
export const limitRows = (limits: SelfLimits): Row[] => (Object.keys(limitText) as (keyof SelfLimits)[]).map(name => ({label: limitText[name][0], text: limitText[name][1](limits[name])}));

export type Outcome = {mark: string; tone: ThemeToken; title: string; note?: string};
/** How it ended, in a few words. Used in the list and on the result, so that both always agree. */
export function introspectionOutcome({status, assessment, error}: Pick<SelfSession, 'status' | 'assessment' | 'error'>): Outcome {
  if (assessment) {
    const note = "an agent's opinion, not proven";
    return assessment.outcome === 'no_change' ? {mark: '✔', tone: 'success', title: 'No change recommended', note} : assessment.outcome === 'more_evidence' ? {mark: '?', tone: 'warning', title: 'More evidence needed', note}
      : {mark: '✔', tone: 'success', title: times(assessment.findings.length, 'finding'), note};
  }
  // Sessions saved before 2026-12-19 could call any error with "limit" in its text a limit.
  if (status === 'limit_reached' && /unknown input/.test(error ?? '')) status = 'error';
  return status === 'interrupted' ? {mark: '■', tone: 'muted', title: 'You stopped it'} : status === 'limit_reached' ? {mark: '■', tone: 'warning', title: 'Stopped at a limit'}
    : status === 'stale' ? {mark: '■', tone: 'warning', title: "Machina's code changed meanwhile"} : status === 'invalid' ? {mark: '✖', tone: 'error', title: 'The reply could not be used'}
    : status === 'error' ? {mark: '✖', tone: 'error', title: 'Stopped by an error'} : {mark: '■', tone: 'muted', title: 'Did not finish'};
}

const sentences = (text: string) => oneLine(text).split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
/** The first sentences of a text, as many as can be read at a glance. `cut` when there is more. */
function brief(text: string, room = 200): {text: string; cut: boolean} {
  const all = sentences(text); let count = 1; while (count < all.length && all.slice(0, count + 1).join(' ').length <= room) count++;
  return {text: all.slice(0, count).join(' '), cut: count < all.length};
}
/** A long text as one line for each sentence, with its paragraphs kept apart. */
const unfolded = (text: string): Row[] => text.split(/\n\s*\n/).flatMap(part => sentences(part).map((sentence, index) => ({label: '·', text: sentence, gap: !index})));
const pointLabels = {next: 'Do next', seen: 'Seen', repaired: 'Repairs', unknown: 'Not known'};
type Finding = NonNullable<SelfSession['assessment']>['findings'][number];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const actions: Record<Finding['recommendation']['action'], string> = {no_change: 'Change nothing.', collect_evidence: 'Collect more evidence first.', propose_experiment: 'Try an experiment.', self_heal: 'Repair Machina.'};
const causes: Record<Finding['current_cause'], string> = {present: "cause seen in today's code", absent: "cause no longer in today's code", unknown: "cause not confirmed in today's code"};
/** The failed run each finding cites. Undefined until the saved evidence is read. */
export type CitedFailures = ({run: string; repaired?: Fix} | undefined)[];
function repairRows(finding: Finding, cited: CitedFailures[number]): Row[] {
  if (cited?.repaired) return [{label: 'Already fixed', text: `A repair of this failure was recorded on ${new Date(cited.repaired.t).toLocaleString('en-US', {dateStyle: 'medium', timeStyle: 'short'})}, after the run it cites.`, tone: 'success', gap: true}];
  return finding.recommendation.action === 'self_heal' && !cited ? [{text: '! It cites no failed run, so there is no repair to open.', tone: 'warning', gap: true}] : [];
}
function findingSections(finding: Finding, index: number, total: number, cited?: CitedFailures): Section[] {
  const {experiment} = finding; const suggested = brief(finding.recommendation.description); const wrong = brief(finding.disproved_by);
  const more = [finding.alternatives.length && 'other explanations', experiment && 'draft experiment'].filter(Boolean).join(' and ');
  const title: Row = {text: `${total > 1 ? `${index + 1}/${total}  ` : ''}${finding.title}`, bold: true}; const whole = (name: string, text: string): Row[] => [{text: name, bold: true, gap: true}, ...unfolded(text).map(row => ({...row, gap: false}))];
  return [{name: `Finding ${index + 1}`, rows: [title,
    {label: 'Certainty', text: `${capital(finding.confidence)} confidence · ${finding.basis === 'observed' ? 'seen in the evidence' : 'a hypothesis'} · ${causes[finding.current_cause]}`, ...(finding.confidence === 'high' && finding.basis === 'observed' ? {} : {tone: 'warning' as const}), gap: true},
    {label: 'Suggested', text: `${actions[finding.recommendation.action]} ${suggested.text}${suggested.cut ? ' …' : ''}`, gap: true}, ...(cited ? repairRows(finding, cited[index]) : []), {label: 'Wrong if', text: `${wrong.text}${wrong.cut ? ' …' : ''}`, gap: true}]},
  ...(suggested.cut || wrong.cut ? [{name: 'Full text', rows: [title, ...(suggested.cut ? whole('Suggested', finding.recommendation.description) : []), ...(wrong.cut ? whole('Wrong if', finding.disproved_by) : [])]}] : []),
  ...(more ? [{name: capital(more), rows: [title,
    ...finding.alternatives.map((text, at) => ({label: at ? '' : 'Or else', text, gap: at ? 'soft' as const : true})),
    ...(experiment ? [{text: 'Draft experiment, not run', bold: true, gap: true}, {label: 'Change', text: experiment.change}, {label: 'Hoped for', text: experiment.expected_benefit}, {label: 'Must keep', text: experiment.quality_constraints},
      {label: 'Cheapest proof', text: experiment.cheapest_proof}, {label: 'Compare', text: experiment.comparison}, {label: 'Accept if', text: experiment.accept}, {label: 'Reject if', text: experiment.reject}] : [])]}] : [])];
}
const usedText: Record<string, [string, (value: number) => string]> = {
  reads: ['Run files read', count], historyBytes: ['Run data read', size], historyCharacters: ['Run text sent, in characters', count], sourceReads: ['Code files read', count], sourceBytes: ['Code read', size], promptCharacters: ['Text sent, in characters', count],
};
/** The answer first, then what to do, then why. Whatever does not fit a glance comes last, in full. */
function answerSections({message, points, findings}: NonNullable<SelfSession['assessment']>, missing: boolean): {short: Section; full: Section[]} {
  const headline = brief(message, 160); const order = Object.keys(pointLabels) as (keyof typeof pointLabels)[];
  const shown = order.flatMap(about => points.filter(point => point.about === about).slice(0, 1)).map(point => ({...point, ...brief(point.text, 240)}));
  const rows: Row[] = shown.length ? shown.map(({about, text, cut}, index) => ({label: pointLabels[about], text: `${text}${cut ? ' …' : ''}`, gap: index ? 'soft' : true, ...(about === 'next' ? {tone: 'input' as const} : {})}))
    : findings.length ? [{label: 'Do next', text: actions[findings[0].recommendation.action], tone: 'input', gap: true}] : [];
  const titles: Row[] = findings.length > 1 || findings.length && !shown.length ? findings.map(({title}, index) => ({label: index ? '' : findings.length > 1 ? 'Findings' : 'Finding', text: findings.length > 1 ? `${index + 1}  ${title}` : title, gap: index ? false : 'soft'})) : [];
  const long = headline.cut || shown.some(point => point.cut) || points.length > shown.length;
  return {short: {name: 'In short', rows: [{text: headline.text, bold: true}, ...rows, ...titles, ...(missing ? [{text: 'Some evidence was missing. Evidence says what.', tone: 'muted' as const, gap: true}] : [])]},
    full: long ? [{name: 'Full explanation', rows: [{text: 'Full explanation, in its own words', bold: true}, ...unfolded([message, ...points.map(point => point.text)].join('\n\n'))]}] : []};
}
/** The three sections of a saved introspection. `excerpts` are what the agent was given, word for word. */
export function resultSections(result: SelfSession, excerpts: Section[], failures?: CitedFailures, demo = false): {name: string; sections: Section[]}[] {
  const {assessment} = result; const findings = assessment?.findings ?? []; const outcome = introspectionOutcome(result); const {calls} = result.budgets;
  const list = (label: string, items: string[], tone?: ThemeToken): Row[] => items.map((text, index) => ({label: index ? '' : label, gap: !index, text, ...(tone ? {tone} : {})}));
  const cost = !calls ? 'nothing; no model call was made' : result.unknownCostCalls ? `${result.knownCostUsd ? `${dollars(result.knownCostUsd)} and ` : ''}${times(result.unknownCostCalls, 'call')} with no reported cost` : dollars(result.knownCostUsd);
  const questions = assessment?.open_questions.length ? [{name: 'Open questions', rows: [{text: 'Still unclear', bold: true}, ...assessment.open_questions.map((text, index): Row => ({label: `${index + 1}`, text, gap: index ? 'soft' : true}))]}] : [];
  const answer = assessment ? answerSections(assessment, result.status === 'partial') : undefined;
  const main: Section[] = !assessment ? [{rows: [...(result.status === 'interrupted' && calls ? [] : [{label: 'Why', text: result.error ?? (result.rejected[0] ? `The reply broke the rules: ${result.rejected[0]}` : 'No reason was saved.'), ...(outcome.tone === 'error' ? {tone: 'error' as const} : {})}]), {label: 'Cost', text: cost}]}]
    : [answer!.short, ...findings.flatMap((finding, index) => findingSections(finding, index, findings.length, failures)), ...questions, ...answer!.full];
  const cited = findings.flatMap(finding => finding.evidence.map(({id, start, end}) => `${id}${start ? `, lines ${start}-${end}` : ''}: ${finding.title}`));
  return [{name: 'Result', sections: main},
    {name: 'Evidence', sections: [{name: 'What it read', rows: [
      ...(result.selection.length ? result.selection.map(({id, reason}, index) => ({label: index ? '' : 'Runs', text: `${id} · ${reason}`})) : [{label: 'Runs', text: 'none'}]),
      {label: 'Up to', text: new Date(result.cutoff).toLocaleString('en-US', {dateStyle: 'medium', timeStyle: 'short'}), gap: true}, {label: "Machina's code", text: result.sourceFresh ? 'read, and unchanged at the end' : 'not checked again at the end', ...(result.sourceFresh ? {} : {tone: 'warning' as const})},
      ...list('Cited', cited), ...list('Not covered', result.gaps, 'muted'), ...list('Rejected', result.rejected, 'warning')]}, ...excerpts]},
    {name: 'Time and cost', sections: [{rows: [{label: 'Runs on', text: demo ? 'scripted replies' : runtimeName(result.runtime)}, {label: 'Time', text: `${clock(result.elapsedSeconds)} of ${clock(result.limits.seconds)}`},
      {label: 'Cost', text: `${cost}${calls ? ` · limit ${dollars(result.allowanceUsd)}` : ''}${demo ? ' (sample)' : ''}`},
      ...result.calls.map((call, index) => ({label: `Call ${index + 1}`, gap: !index, text: [call.status === 'ok' ? 'finished' : call.status.replaceAll('_', ' '), clock(call.seconds), call.model ?? 'model not reported', call.tokens ? `${count(call.tokens.input)} tokens in (${count(call.tokens.cached)} reused), ${count(call.tokens.output)} out` : 'tokens not reported'].join(' · ')})),
      ...Object.entries(usedText).map(([key, [label, format]], index) => ({label, gap: !index, text: format(result.budgets[key as keyof typeof result.budgets]), tone: 'muted' as const}))]}]}];
}
