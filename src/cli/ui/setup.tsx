import {homedir} from 'node:os';
import {Box, Text} from 'ink';
import type {Check, Readiness, Runtime} from '../readiness.js';
import {terminalText} from './terminal_text.js';
import {textStyle} from './theme.js';

export const runtimeName = (runtime?: Runtime) => runtime === 'codex' ? 'Codex' : runtime === 'claude' ? 'Claude' : '';
const label = (name: string, runtime?: Runtime) => ({'Node/npm': 'Node and npm', 'Python/runtime/account': runtimeName(runtime) || 'Agent CLI', 'Runs location': 'Runs folder'})[name] ?? name;
const shorten = (text: string) => terminalText(text).replace(homedir(), '~');

/** One quiet word in the corner of the screens that start work. The reasons are on the Setup screen. */
export function SetupStatus({checking, readiness, demo, noColor}: {checking: boolean; readiness?: Readiness; demo: boolean; noColor: boolean}) {
  if (checking) return null;
  return readiness?.ready ? <Text {...textStyle('success', noColor)}>✔ Ready{!demo && readiness.runtime ? ` · ${runtimeName(readiness.runtime)}` : ''}</Text>
    : <Text {...textStyle('warning', noColor)}>! Setup needs attention</Text>;
}
/** Every check with what it found, problems first. `wanted` is what the operator chose before being sent here. */
export function SetupView({checks, runtime, wanted, noColor}: {checks: Check[]; runtime?: Runtime; wanted?: string; noColor: boolean}) {
  const blocked = checks.filter(check => check.state === 'blocked'); const sorted = [...blocked, ...checks.filter(check => check.state !== 'blocked')];
  return <Box flexDirection="column" marginTop={1}>
    <Text bold>Setup and tools</Text>
    {wanted && <Text {...textStyle('warning', noColor)}>{wanted} needs this fixed first. Recheck, and it continues.</Text>}
    <Box flexDirection="column" marginTop={1}>
      {!checks.length && <Text>The setup has not been checked. Choose Recheck readiness.</Text>}
      {sorted.map(check => <Box key={check.name}>
        <Box width={18} flexShrink={0}><Text {...textStyle(check.state === 'blocked' ? 'error' : 'success', noColor)}>{check.state === 'blocked' ? '✖' : '✔'} </Text><Text bold={check.state === 'blocked'}>{label(check.name, runtime)}</Text></Box>
        <Box flexShrink={1}><Text {...textStyle(check.state === 'blocked' ? 'error' : 'muted', noColor)}>{shorten(check.detail)}</Text></Box>
      </Box>)}
    </Box>
  </Box>;
}
