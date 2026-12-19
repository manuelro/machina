import {Box, Text} from 'ink';
import {textStyle} from './theme.js';

/** Page names with the open one in brackets. `part` numbers a page that continues, such as "1/2". */
export function Tabs({names, current, part, noColor}: {names: readonly string[]; current: string; part?: string; noColor: boolean}) {
  return <Box marginY={1} justifyContent="space-between">
    <Text>{names.map(name => name === current
      ? <Text key={name} bold {...textStyle('heading', noColor)}>{`[ ${name}${part ? ` ${part}` : ''} ] `}</Text>
      : <Text key={name} {...textStyle('muted', noColor)}>{`  ${name}   `}</Text>)}</Text>
    <Text {...textStyle('muted', noColor)}>←/→ switch</Text>
  </Box>;
}
