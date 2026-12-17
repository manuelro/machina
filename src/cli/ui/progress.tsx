import {Box, Text} from 'ink';
import {steps, type Progress, type RoundProgress, type Step} from '../../factory/progress.js';
import {textStyle, type ThemeToken} from './theme.js';
import {clock, dollars, spentText} from './usage.js';
import {oneLine} from './terminal_text.js';

export const duration = (seconds: number) => seconds < 90 ? `${Math.round(seconds)}s` : `${Math.round(seconds / 60)} min`;

const marks: Record<string, {mark: string; tone: ThemeToken}> = {
  accepted: {mark: '✔', tone: 'success'}, rejected: {mark: '✖', tone: 'error'}, pending: {mark: '?', tone: 'warning'}, stopped: {mark: '✖', tone: 'warning'},
};
const Failures = ({names, indent, noColor}: {names: string[]; indent: number; noColor: boolean}) => <>
  {names.slice(0, 3).map(name => <Box key={name} paddingLeft={indent}><Text {...textStyle('error', noColor)}>✖ {oneLine(name)}</Text></Box>)}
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
const working: Record<Step, string> = {build: 'Builder', check: 'installing, building and running tests…', review: 'Specifier'};
function ActiveStep({label, note, detail, time, noColor}: {label: string; note: string; detail?: string; time: string; noColor: boolean}) {
  return <Box flexDirection="column">
    <Box><Box width={21} flexShrink={0}><Text bold {...textStyle('input', noColor)}>  ● {label}</Text></Box><Box flexGrow={1} flexShrink={1}><Text>{note}</Text></Box><Box marginLeft={2} flexShrink={0}><Text>{time}</Text></Box></Box>
    {detail && <Box paddingLeft={21}><Text>{detail}</Text></Box>}
  </Box>;
}
function CurrentRound({round, now, noColor}: {round: RoundProgress; now: number; noColor: boolean}) {
  const active = steps.indexOf(round.step);
  return <Box flexDirection="column" marginTop={1}>
    <Text><Text bold>Round {round.number}</Text> of up to {round.limit}{round.number > 1 ? '   fixing what failed' : ''}</Text>
    {steps.map((step, index) => {
      if (index === active) {
        // A Builder question is the one note long enough to need its own line.
        return <ActiveStep key={step} label={labels[step]} note={round.note ? oneLine(round.note) : working[step]} detail={round.note && step === 'build' ? "waiting for the Specifier's answer…" : undefined}
          time={clock((now - round.started) / 1000)} noColor={noColor}/>;
      }
      if (index > active) return <Text key={step} {...textStyle('muted', noColor)}>  · {labels[step]}</Text>;
      const failed = step === 'check' && round.checked && !round.checked.passed;
      return <Box key={step} flexDirection="column">
        <Box><Box width={21} flexShrink={0}><Text><Text {...textStyle(failed ? 'error' : 'success', noColor)}>  {failed ? '✖' : '✔'}</Text> {labels[step]}</Text></Box>
          <Box flexGrow={1}><Text {...textStyle(failed ? 'error' : 'muted', noColor)}>{step === 'check' ? round.checked?.summary ?? '' : working[step]}</Text></Box>
          <Box marginLeft={2}><Text {...textStyle('muted', noColor)}>{clock((round.took[step] ?? 0) / 1000)}</Text></Box></Box>
        {failed && <Failures names={round.checked!.failures} indent={21} noColor={noColor}/>}
      </Box>;
    })}
  </Box>;
}

export function ProgressView({progress, title, now, demo = false, noColor = false}: {progress: Progress; title: string; now: number; demo?: boolean; noColor?: boolean}) {
  const {spent, allowance_usd} = progress;
  const cost = spent && `${spentText(spent)}${allowance_usd && !spent.unknown_calls ? ` of ${dollars(allowance_usd)}` : ''}${demo ? ' (sample)' : ''}`;
  const current = progress.rounds.find(round => !round.outcome);
  return <Box flexDirection="column">
    <Box><Box flexGrow={1} flexShrink={1}><Text bold wrap="truncate-end">{progress.improving ? 'Improving' : 'Building'}: {oneLine(title)}</Text></Box><Box marginLeft={2} flexShrink={0}><Text>{[clock((now - progress.started - (progress.waited ?? 0)) / 1000), cost].filter(Boolean).join(' · ')}</Text></Box></Box>
    <Box flexDirection="column" marginTop={1}>
      {progress.criteria === undefined && <ActiveStep label="Contract" note={progress.improving ? 'Specifier is planning the changes' : 'Specifier is turning your request into criteria'} time={clock((now - progress.started) / 1000)} noColor={noColor}/>}
      <ProgressSummary progress={progress} noColor={noColor}/>
    </Box>
    {current && <CurrentRound round={current} now={now} noColor={noColor}/>}
  </Box>;
}
