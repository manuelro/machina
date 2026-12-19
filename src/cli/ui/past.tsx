import {Box, Text} from 'ink';
import type {RunReport} from '../../factory/controller.js';
import {cameBack, nextAction, type Failure} from '../../factory/diagnosis.js';
import {pastState, type PastRun, type PastState} from '../../factory/past-runs.js';
import {humanVerified, isConfirmed} from '../../factory/review-outcome.js';
import type {Choice} from './choices.js';
import {causeText} from './failure.js';
import {textRows} from './fit.js';
import type {Repair} from '../../factory/repair.js';
import {confirmedText, needsAttention, resultPresentation, verdictMark, type Criterion} from './result.js';
import {Tabs} from './tabs.js';
import {oneLine} from './terminal_text.js';
import {textStyle, type ThemeToken} from './theme.js';
import {clock, reportSpent, spentText} from './usage.js';

const states: Record<PastState, {mark: string; label: string; tone: ThemeToken}> = {
  needs_you: {mark: '?', label: 'Needs you', tone: 'warning'}, failed: {mark: '✖', label: 'Failed', tone: 'error'}, stopped: {mark: '■', label: 'Stopped', tone: 'muted'},
  complete: {mark: '✔', label: 'Complete', tone: 'success'}, unreadable: {mark: '·', label: 'Unreadable', tone: 'muted'},
};
export const pastFilters = [['All', undefined], ['Needs you', 'needs_you'], ['Failed', 'failed'], ['Stopped', 'stopped'], ['Complete', 'complete']] as const;
export const filterPast = (runs: PastRun[], filter: number) => {const state = pastFilters[filter][1]; return state ? runs.filter(run => run.state === state) : runs;};
/** For the main menu: only what is waiting for the operator. Past failures are history, not something to do. */
export const pastWaiting = (runs: PastRun[]) => {const count = runs.filter(run => run.state === 'needs_you').length; return count ? `${count} ${count === 1 ? 'needs' : 'need'} you` : '';};

export const day = (time: number, now: number) => {
  const date = new Date(time); const today = new Date(now); const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === today.toDateString() ? 'Today' : date.toDateString() === yesterday.toDateString() ? 'Yesterday'
    : date.toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric', ...(date.getFullYear() === today.getFullYear() ? {} : {year: 'numeric'})});
};
export const hour = (time: number) => new Date(time).toLocaleTimeString('en-US', {hour: 'numeric', minute: '2-digit'});
const facts = (run: PastRun) => [run.project, hour(run.ended), run.total ? `${run.met}/${run.total} met` : run.state === 'unreadable' ? '' : 'not reviewed', run.seconds !== undefined && clock(run.seconds), run.spent && spentText(run.spent, run.demo), run.pinned && 'pinned'].filter(Boolean).join(' · ');
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
/** A repair changes Machina, never the result of the run that failed. */
const sinceText = (run: PastRun) => run.since === 'applied' ? 'this repair was applied to Machina' : run.since === 'repaired' ? 'Machina has been repaired since; run the request again' : '';
/** Why it ended as it did and what is saved, shown for the selected run only. */
const notes = (run: PastRun) => [run.state === 'unreadable' ? 'The report cannot be read by this version of Machina' : !run.hasReport ? 'Machina stopped during this run' : run.state !== 'complete' && run.cause ? causeText[run.cause] : '', sinceText(run),
  run.healOptions ? `${plural(run.healOptions, 'Machina repair option')} saved` : '', run.resumable ? 'can be resumed' : run.continued ? 'continued in a later attempt' : '',
  run.cancelledAttempts ? `${plural(run.cancelledAttempts, 'later attempt')} cancelled` : '', run.repair ? 'a repair of Machina' : ''].filter(Boolean).join(' · ');

/** `choices` are the shown runs, then the way back. Only as many as fit are drawn, around the selected one. */
export function PastRunsView({runs, all, filter, selected, columns, rows, loading, noColor, now = Date.now()}: {runs: PastRun[]; all: PastRun[]; filter: number; selected: number; columns: number; rows: number; loading: boolean; noColor: boolean; now?: number}) {
  const names = pastFilters.map(([label], index) => `${label} ${filterPast(all, index).length}`); const onBack = selected >= runs.length;
  const anchor = Math.min(selected, runs.length - 1); const room = Math.max(6, rows - 14);
  const height = (from: number, to: number) => {
    let total = 0;
    for (let i = from; i < to; i++) total += 2 + (i === selected && notes(runs[i]) ? textRows(notes(runs[i]), columns - 6) : 0) + (i === from || day(runs[i].ended, now) !== day(runs[i - 1].ended, now) ? i === from ? 1 : 2 : 0);
    return total;
  };
  let start = Math.max(0, anchor); let end = Math.min(runs.length, start + 1);
  for (let grown = true; grown;) {
    grown = false;
    if (end < runs.length && height(start, end + 1) <= room) {end++; grown = true;}
    if (start > 0 && height(start - 1, end) <= room) {start--; grown = true;}
  }
  return <Box flexDirection="column" marginTop={1}>
    <Text bold>Past runs</Text>
    <Tabs names={names} current={names[filter]} noColor={noColor}/>
    {loading && !all.length ? <Text>Loading…</Text> : !runs.length ? <Text>{all.length ? 'No runs here.' : 'No past runs yet.'}</Text> : null}
    {start > 0 && <Text {...textStyle('muted', noColor)}>  ↑ {start} more</Text>}
    {runs.slice(start, end).map((run, offset) => {
      const index = start + offset; const current = index === selected; const {mark, label, tone} = states[run.state]; const heading = !offset || day(run.ended, now) !== day(runs[index - 1].ended, now);
      return <Box key={run.directory} flexDirection="column">
        {heading && <Box marginTop={offset ? 1 : 0}><Text bold>{day(run.ended, now)}</Text></Box>}
        <Box>
          <Box width={4} flexShrink={0}><Text {...textStyle('input', noColor)}>{current ? '❯ ' : '  '}</Text><Text {...textStyle(tone, noColor)}>{mark} </Text></Box>
          <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end" bold={current} {...textStyle(current ? 'input' : 'text', noColor)}>{oneLine(run.title)}</Text></Box>
          <Box marginLeft={2} flexShrink={0}><Text {...textStyle(tone, noColor)}>{run.confirmed ? 'Confirmed by you' : label}</Text>{run.since && <Text {...textStyle('success', noColor)}> · {run.since === 'applied' ? 'applied' : 'repaired since'}</Text>}</Box>
        </Box>
        <Box paddingLeft={4}><Text wrap="truncate-end" {...textStyle('muted', noColor)}>{oneLine(facts(run))}</Text></Box>
        {current && notes(run) && <Box paddingLeft={4}><Text>{notes(run)}</Text></Box>}
      </Box>;
    })}
    {end < runs.length && <Text {...textStyle('muted', noColor)}>  ↓ {runs.length - end} more</Text>}
    <Box marginY={1}><Text bold={onBack} {...textStyle(onBack ? 'input' : 'text', noColor)}>{onBack ? '❯ ' : '  '}Back to menu</Text>{!onBack && runs.length > 1 && <Text {...textStyle('muted', noColor)}>  Esc, or ↑ from the first run</Text>}</Box>
  </Box>;
}
/** Only the keys that do something for the selected run. */
export const pastHint = (run?: PastRun) => ['←/→ filter', '↑/↓ choose', 'Enter open', run?.resumable && 'r resume', run?.logged && 'd diagnosis', run?.healOptions && 'h Machina repair', run?.logged && (run.pinned ? 'p unpin' : 'p pin'), 'Esc back'].filter(Boolean).join(' · ');

/** The last recorded state of an opened run. It is read from the report, so a confirmation shows at once. */
export function PastRunHeader({run, report, repair, criteria, failure, noColor}: {run: PastRun; report?: RunReport; /** For a run that repaired Machina. */ repair?: Repair; criteria: Criterion[]; failure?: Failure; noColor: boolean}) {
  const state = report ? pastState(report, failure?.kind === 'operator_rejected') : run.state; const {mark, label, tone} = states[state]; const human = Boolean(report && humanVerified(report));
  const met = report?.review?.criteria.filter(item => item.verdict === 'met').length; const total = report?.review?.criteria.length; const open = criteria.filter(needsAttention);
  const when = new Date(run.ended).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
  const field = (name: string, text: string, color: ThemeToken = 'text') => <Box key={name + text}><Box width={11} flexShrink={0}><Text bold>{name}</Text></Box><Box flexShrink={1}><Text {...textStyle(color, noColor)}>{text}</Text></Box></Box>;
  return <Box flexDirection="column" marginY={1}>
    <Text wrap="truncate-end"><Text {...textStyle('muted', noColor)}>Past runs › </Text><Text bold>{oneLine(run.title)}</Text></Text>
    <Box marginTop={1} justifyContent="space-between">
      <Text bold {...textStyle(tone, noColor)}>{mark} {human ? 'Complete · confirmed by you' : label}{total ? ` · ${met}/${total} met${human ? ' by the reviewer' : ''}` : ''}</Text>
      <Text {...textStyle('muted', noColor)}>{[when, run.seconds !== undefined && clock(run.seconds), report && spentText(reportSpent(report), report.demo)].filter(Boolean).join(' · ')}</Text>
    </Box>
    <Box flexDirection="column" paddingLeft={2}>
      {report && <Text>{resultPresentation(report, Boolean(report.baseApp || report.externalProject), repair).subtitle}</Text>}
      {!report && <Text>{run.state === 'unreadable' ? 'The report cannot be read by this version of Machina. Its files are still in the run folder.' : 'Machina stopped during this run'}</Text>}
      {open.slice(0, 3).map(item => {const {mark: sign, tone: color} = verdictMark(item); return <Text key={item.id} wrap="truncate-end"><Text {...textStyle(color, noColor)}>{sign} {item.id}</Text>  {oneLine(item.title || item.description || item.evidence)}</Text>;})}
      {open.length > 3 && <Text {...textStyle('muted', noColor)}>and {open.length - 3} more</Text>}
      {report?.confirmed?.filter(item => isConfirmed(report, item.id)).map(item => field('Confirmed', confirmedText(item), 'success'))}
      {report?.confirmationLapsed && field('Confirmed', 'Your earlier check no longer counts: the source has changed', 'warning')}
      {failure && !human && field('Why', `${causeText[failure.cause]}${failure.seen_before ? ` · seen ${failure.seen_before} ${failure.seen_before === 1 ? 'time' : 'times'} before` : ''}${cameBack(failure) ? ' · returned after a fix' : ''}`, 'warning')}
      {failure?.feedback && field('You said', oneLine(failure.feedback))}
      {run.since && field('Since', run.since === 'applied' ? 'This repair was applied to Machina.' : 'Machina has been repaired for this failure.', 'success')}
      {failure && state === 'failed' && run.since !== 'applied' && field('Next', run.since ? 'Run the request again. This run keeps the result it ended with.' : nextAction(failure), 'input')}
      {run.continued && <Text {...textStyle('muted', noColor)}>A later attempt continued this run.</Text>}
      {run.cancelledAttempts > 0 && <Text {...textStyle('muted', noColor)}>{plural(run.cancelledAttempts, 'later attempt')} cancelled before any work.</Text>}
    </Box>
  </Box>;
}

/** Choices under short headings, with the detail beside each one. */
export function GroupedChoices({choices, selected, rows, size = Math.max(5, rows - 25), labelWidth = 34, noColor}: {choices: Choice[]; selected: number; rows: number; size?: number; labelWidth?: number; noColor: boolean}) {
  const start = Math.max(0, Math.min(selected - Math.floor(size / 2), choices.length - size)); const shown = choices.slice(start, start + size);
  return <Box flexDirection="column" marginBottom={1}>
    {start > 0 && <Text {...textStyle('muted', noColor)}>  ↑ {start} more</Text>}
    {shown.map((choice, offset) => {
      const current = start + offset === selected;
      return <Box key={choice.id} flexDirection="column" marginTop={choice.gap && offset ? 1 : 0}>
        {choice.group && choice.group !== shown[offset - 1]?.group && <Text bold {...textStyle('heading', noColor)}>{choice.group}</Text>}
        <Box>
          <Box width={labelWidth} flexShrink={0}><Text bold={current} {...textStyle(choice.disabled ? 'muted' : current ? 'input' : 'text', noColor)}>{current ? '❯ ' : '  '}{oneLine(choice.label)}{choice.disabled ? ' (unavailable)' : ''}</Text></Box>
          <Box flexShrink={1} marginLeft={2}><Text wrap="truncate-end" {...textStyle(choice.attention ? 'warning' : 'muted', noColor)}>{oneLine(choice.detail ?? '')}</Text></Box>
        </Box>
      </Box>;
    })}
    {start + size < choices.length && <Text {...textStyle('muted', noColor)}>  ↓ {choices.length - start - size} more</Text>}
  </Box>;
}
