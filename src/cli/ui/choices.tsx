import {Box, Text} from 'ink';
import {textStyle} from './theme.js';
import {terminalText} from './terminal_text.js';

export type Choice = {id: string; label: string; detail?: string; disabled?: boolean; /** Heading above it, where a menu has headings. */ group?: string; /** An empty line above it. */ gap?: boolean; /** The detail asks for attention. */ attention?: boolean};
const VIEWPORT = 8;
/** Bounded scrolling list copied/adapted from thesis-cli's document library. */
export function Choices({choices, selected, noColor}: {choices: Choice[]; selected: number; noColor: boolean}) {
  const start = Math.max(0, Math.min(selected - Math.floor(VIEWPORT / 2), Math.max(0, choices.length - VIEWPORT)));
  const visible = choices.slice(start, start + VIEWPORT);
  return <Box flexDirection="column" marginY={1}>
    {start > 0 && <Text {...textStyle('muted', noColor)}>  ↑ {start} more</Text>}
    {visible.map((choice, offset) => {
      const isSelected = start + offset === selected;
      return <Box key={choice.id} flexDirection="column">
        <Text {...textStyle(choice.disabled ? 'muted' : isSelected ? 'input' : 'text', noColor)} bold={isSelected}>
          {isSelected ? '❯ ' : '  '}{terminalText(choice.label)}{choice.disabled ? ' (unavailable)' : ''}
        </Text>
        {choice.detail && <Text {...textStyle('muted', noColor)}>  {terminalText(choice.detail)}</Text>}
      </Box>;
    })}
    {start + VIEWPORT < choices.length && <Text {...textStyle('muted', noColor)}>  ↓ {choices.length - start - VIEWPORT} more</Text>}
  </Box>;
}
