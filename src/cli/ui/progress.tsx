import {Box, Text} from 'ink';
import {steps, type Progress, type RoundProgress, type Step} from '../../factory/progress.js';
import {textStyle, type ThemeToken} from './theme.js';
import {clock, dollars, spentText} from './usage.js';
import {accountText} from '../../factory/account.js';
import {oneLine} from './terminal_text.js';

export const duration = (seconds: number) => seconds < 90 ? `${Math.round(seconds)}s` : `${Math.round(seconds / 60)} min`;

const marks: Record<string, {mark: string; tone: ThemeToken}> = {
  accepted: {mark: '✔', tone: 'success'}, rejected: {mark: '✖', tone: 'error'}, pending: {mark: '?', tone: 'warning'}, stopped: {mark: '✖', tone: 'warning'},
};
const brief = (value: string) => {const text = oneLine(value); return text.length > 120 ? text.slice(0, 119) + '…' : text;};
const Failures = ({names, indent, noColor}: {names: string[]; indent: number; noColor: boolean}) => <>
  {names.slice(0, 3).map((name, index) => <Box key={index} paddingLeft={indent}><Text wrap="truncate-end" {...textStyle('error', noColor)}>✖ {brief(name)}</Text></Box>)}
  {names.length > 3 && <Box paddingLeft={indent}><Text>and {names.length - 3} more</Text></Box>}
</>;

/** Contract and finished rounds, one line each. Also what stays in the terminal after the run. */
export function ProgressSummary({progress, noColor = false}: {progress: Progress; noColor?: boolean}) {
  const {criteria} = progress;
  return <Box flexDirection="column">
    {criteria !== undefined ? <Text><Text {...textStyle('success', noColor)}>✔</Text> Contract   {criteria} {criteria === 1 ? 'criterion' : 'criteria'}{progress.byOperator ? ', approved by you' : ''}</Text>
      : progress.stopped && <Text><Text {...textStyle('warning', noColor)}>✖</Text> Contract   Stopped: {progress.stopped}</Text>}
    {criteria !== undefined && progress.stopped && <Text><Text {...textStyle('warning', noColor)}>✖</Text> Stopped: {progress.stopped}</Text>}
    {progress.rounds.filter(round => round.outcome).map(round => {
      const {mark, tone} = marks[round.outcome!.result];
      return <Box key={round.number} flexDirection="column">
        <Text><Text {...textStyle(tone, noColor)}>{mark}</Text> {`Round ${round.number}`.padEnd(10)} {round.outcome!.text}</Text>
        <Failures names={round.outcome!.failures} indent={13} noColor={noColor}/>
      </Box>;
    })}
  </Box>;
}

const labels: Record<Step, string> = {build: 'Build the app', check: 'Check it', review: 'Review it'};
/** Wider than the others, so its column is too. */
const repairLabels: Record<Step, string> = {build: 'Repair Machina', check: 'Check the repair', review: 'Review the repair'};
const working: Record<Step, string> = {build: 'Builder', check: 'installing, building and running tests…', review: 'Specifier'};
function ActiveStep({label, note, detail, time, width = 21, noColor}: {label: string; note: string; detail?: string; time: string; width?: number; noColor: boolean}) {
  return <Box flexDirection="column">
    <Box><Box width={width} flexShrink={0}><Text bold {...textStyle('input', noColor)}>  ● {label}</Text></Box><Box flexGrow={1} flexShrink={1}><Text>{note}</Text></Box><Box marginLeft={2} flexShrink={0}><Text>{time}</Text></Box></Box>
    {detail && <Box paddingLeft={width}><Text>{detail}</Text></Box>}
  </Box>;
}
function CurrentRound({round, now, noColor, external, improving, repair}: {round: RoundProgress; now: number; noColor: boolean; external: boolean; improving: boolean; repair: boolean}) {
  const width = repair ? 23 : 21;
  const active = steps.indexOf(round.step);
  const stepLabels = repair ? repairLabels : external ? {...labels, build: 'Make the change', check: /browser|server|Chromium|rendered/i.test(`${round.note ?? ''} ${round.checked?.summary ?? ''}`) ? 'Verify' : 'Read source'} : improving ? {...labels, build: 'Make the change'} : labels;
  return <Box flexDirection="column" marginTop={1}>
    <Text><Text bold>Round {round.number}</Text> of up to {round.limit}{round.number > 1 ? '   fixing what failed' : ''}</Text>
    {steps.map((step, index) => {
      if (index === active) {
        // A Builder question is the one note long enough to need its own line.
        return <ActiveStep key={step} label={stepLabels[step]} note={round.note ? oneLine(round.note) : working[step]} detail={round.note && step === 'build' ? "waiting for the Specifier's answer…" : undefined}
          time={clock((now - round.started) / 1000)} width={width} noColor={noColor}/>;
      }
      if (index > active) return <Text key={step} {...textStyle('muted', noColor)}>  · {stepLabels[step]}</Text>;
      const failed = step === 'check' && round.checked && !round.checked.passed;
      const incomplete = failed && /blocked|incomplete/i.test(round.checked!.summary);
      const tone = incomplete ? 'warning' : failed ? 'error' : 'success';
      return <Box key={step} flexDirection="column">
        <Box><Box width={width} flexShrink={0}><Text><Text {...textStyle(tone, noColor)}>  {incomplete ? '?' : failed ? '✖' : '✔'}</Text> {stepLabels[step]}</Text></Box>
          <Box flexGrow={1}><Text {...textStyle(incomplete ? 'warning' : failed ? 'error' : 'muted', noColor)}>{step === 'check' ? round.checked?.summary ?? '' : working[step]}</Text></Box>
          <Box marginLeft={2}><Text {...textStyle('muted', noColor)}>{clock((round.took[step] ?? 0) / 1000)}</Text></Box></Box>
        {incomplete && round.checked!.failures[0] && <Box paddingLeft={width}><Text wrap="truncate-end" {...textStyle('warning', noColor)}>{brief(round.checked!.failures[0])}</Text></Box>}
        {failed && !incomplete && <Failures names={round.checked!.failures} indent={width} noColor={noColor}/>}
      </Box>;
    })}
  </Box>;
}

/** `repair` is the fix that Machina is making to itself, when that is what runs. */
export function ProgressView({progress, title, now, demo = false, noColor = false, external = false, repair}: {progress: Progress; title: string; now: number; demo?: boolean; noColor?: boolean; external?: boolean; repair?: string}) {
  const {spent, allowance_usd} = progress;
  const cost = spent && `${spentText(spent)}${allowance_usd && !spent.unknown_calls ? ` of ${dollars(allowance_usd)}` : ''}${demo ? ' (sample)' : ''}`;
  const current = progress.rounds.find(round => !round.outcome);
  return <Box flexDirection="column">
    <Box><Box flexGrow={1} flexShrink={1}><Text bold wrap="truncate-end">{repair !== undefined ? 'Machina is repairing itself' : `${progress.improving ? 'Improving' : 'Building'}: ${oneLine(title)}`}</Text></Box><Box marginLeft={2} flexShrink={0}><Text>{[clock((now - progress.started - (progress.waited ?? 0)) / 1000), cost, progress.account && accountText(progress.account, {reset: false})].filter(Boolean).join(' · ')}</Text></Box></Box>
    {repair && <Text wrap="truncate-end">Fix: {oneLine(repair)}</Text>}
    {repair !== undefined && !demo && <Text {...textStyle('muted', noColor)}>Working in Mirror, a copy. Your Machina changes only if you apply the repair.</Text>}
    <Box flexDirection="column" marginTop={1}>
      {progress.criteria === undefined && <ActiveStep label="Contract" note={repair !== undefined ? 'Specifier is planning the repair' : progress.improving ? 'Specifier is planning the changes' : 'Specifier is turning your request into criteria'} time={clock((now - progress.started) / 1000)} noColor={noColor}/>}
      <ProgressSummary progress={progress} noColor={noColor}/>
    </Box>
    {current && <CurrentRound round={current} now={now} noColor={noColor} external={external} improving={progress.improving} repair={repair !== undefined}/>}
  </Box>;
}
