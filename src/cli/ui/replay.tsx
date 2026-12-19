import {Box, Text} from 'ink';
import type {ReplayOutcome, ReplayStop} from '../../factory/replay.js';
import {textStyle} from './theme.js';
import {terminalText} from './terminal_text.js';

/** Shown on every screen while offline replay is on, so a replay can't be mistaken for a run. */
export function ReplayIndicator({liveFrom, noColor}: {liveFrom?: number; noColor: boolean}) {
  return liveFrom
    ? <Text {...textStyle('replayLive', noColor)}> ■ REPLAY → LIVE from call {liveFrom} · model calls active </Text>
    : <Text {...textStyle('replay', noColor)}> ■ OFFLINE REPLAY · recorded replies · no model calls </Text>;
}

const chars = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${(value / 1000).toFixed(1)}k`;
const money = (value: number | null) => value === null ? 'cost unknown' : `$${value.toFixed(2)}`;

export function stopLabel(stop: ReplayStop): string {
  return stop.capture ? `browser capture ${stop.capture}` : `call ${stop.call} (${stop.purpose})`;
}

export function ReplaySummary({outcome, noColor}: {outcome: ReplayOutcome; noColor: boolean}) {
  const {stop} = outcome;
  return <Box flexDirection="column" marginY={1}>
    <Text bold>Replay of {terminalText(outcome.source.split('/').at(-1) ?? outcome.source)}</Text>
    <Text {...textStyle(stop ? 'warning' : 'success', noColor)}>{terminalText(outcome.summary)}</Text>
    <Box flexDirection="column" marginTop={1}>
      <Text {...textStyle('muted', noColor)}>{'call  purpose                    recorded  current  status'}</Text>
      {outcome.rows.map(row => <Text key={row.call} {...textStyle(row.status === 'same' ? 'text' : row.status === 'live' ? 'warning' : 'error', noColor)}>
        {`${String(row.call).padEnd(5)} ${`${row.role}/${row.purpose}`.slice(0, 26).padEnd(26)} ${chars(row.recordedChars).padStart(8)}  ${chars(row.currentChars).padStart(7)}  ${row.status.padEnd(8)} ${money(row.cost_usd)}`}
      </Text>)}
    </Box>
    {stop && <Box flexDirection="column" marginTop={1}>
      <Text bold>Stopped at {stopLabel(stop)}</Text>
      <Text>Cause: {terminalText(stop.cause)}</Text>
      {stop.line !== undefined && <>
        <Text>First difference, line {stop.line}:</Text>
        <Text>  recorded: {terminalText(stop.recordedLine ?? '')}</Text>
        <Text>  current:  {terminalText(stop.currentLine ?? '')}</Text>
      </>}
      {stop.recordedPrompt && <Text {...textStyle('muted', noColor)}>Recorded prompt: {terminalText(stop.recordedPrompt)}</Text>}
      {stop.currentPrompt && <Text {...textStyle('muted', noColor)}>Current prompt: {terminalText(stop.currentPrompt)}</Text>}
    </Box>}
    {outcome.unused.map(call => <Text key={call.call} {...textStyle('warning', noColor)}>Not made: recorded call {call.call} ({call.purpose})</Text>)}
    <Box flexDirection="column" marginTop={1}>
      <Text>Recorded: {outcome.recorded.status} · {terminalText(outcome.recorded.reason)}</Text>
      <Text>Replay: {outcome.report.status} · {terminalText(outcome.report.reason)}</Text>
      <Text {...textStyle('muted', noColor)}>Output: {terminalText(outcome.report.runDirectory)}</Text>
    </Box>
  </Box>;
}

/** What continuing live will send, and the known-cost allowance it is held to. */
export function ContinueLive({outcome, noColor}: {outcome: ReplayOutcome; noColor: boolean}) {
  const stop = outcome.stop!;
  const spent = outcome.rows.filter(row => row.call < stop.call).reduce((total, row) => total + (row.cost_usd ?? 0), 0);
  const allowance = outcome.report.usage?.allowance_usd ?? null;
  return <Box flexDirection="column" marginY={1}>
    <Text bold>Continue live from {stopLabel(stop)}?</Text>
    <Text>The replay runs again from the start with recorded replies, then sends this call and any later Specifier calls to the model.</Text>
    <Text>Call: {stop.purpose} · {chars(stop.currentChars)} characters</Text>
    <Text>Known-cost allowance: {allowance === null ? 'not recorded' : `$${allowance.toFixed(2)}`} (from the recorded run's settings) · recorded spend before this call: ${spent.toFixed(2)}</Text>
    <Text {...textStyle('warning', noColor)}>The Builder is never called live: the replay stops if the change reaches implementation.</Text>
  </Box>;
}
