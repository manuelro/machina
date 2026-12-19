import {Box, Text} from 'ink';
import type {Choice} from './choices.js';
import {methodLabel} from './contract.js';
import {confirmedText, needsAttention, verdictMark, type Criterion} from './result.js';
import {Tabs} from './tabs.js';
import {oneLine, terminalText} from './terminal_text.js';
import {textStyle} from './theme.js';

const VIEWPORT = 8;
/** What is missing, from the reviewer's recorded gap. Its own explanation is long, so it waits on the criterion's page. */
const openReason = ({verdict, gap}: Criterion) => verdict === 'unmet' ? 'The reviewer found that this does not work'
  : gap === 'source' ? 'Not proven: the reviewer did not receive all the source it needed' : gap === 'browser' ? 'Not proven: nobody has seen this in a browser' : 'Not proven: the evidence is incomplete';

/** Every criterion as one line; only the ones that need the operator say more. */
export function CheckList({criteria, choices, selected, noColor}: {criteria: Criterion[]; choices: Choice[]; selected: number; noColor: boolean}) {
  const open = criteria.filter(needsAttention).length; const met = criteria.filter(item => item.verdict === 'met').length; const confirmed = criteria.filter(item => item.confirmed).length;
  const start = Math.max(0, Math.min(selected - Math.floor(VIEWPORT / 2), Math.max(0, criteria.length - VIEWPORT)));
  const shown = criteria.slice(start, start + VIEWPORT); const back = choices.at(-1)!; const onBack = selected === choices.length - 1;
  return <Box flexDirection="column" marginY={1}>
    <Text bold>{open ? `${open} ${open === 1 ? 'check needs' : 'checks need'} you` : 'No check needs you'} · {met} of {criteria.length} met by the reviewer{confirmed ? ` · ${confirmed} confirmed by you` : ''}</Text>
    <Box flexDirection="column" marginTop={1}>
      {start > 0 && <Text {...textStyle('muted', noColor)}>  ↑ {start} more</Text>}
      {shown.map((criterion, offset) => {
        const current = start + offset === selected; const {mark, tone} = verdictMark(criterion);
        return <Box key={criterion.id} flexDirection="column">
          <Box>
            <Box width={11} flexShrink={0}><Text bold={current} {...textStyle(current ? 'input' : tone, noColor)}>{current ? '❯ ' : '  '}{mark} {terminalText(criterion.id)}</Text></Box>
            <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end" bold={current} {...textStyle(current ? 'input' : 'text', noColor)}>{oneLine(criterion.title || criterion.description || criterion.evidence)}</Text></Box>
            <Box marginLeft={2} flexShrink={0}><Text {...textStyle('muted', noColor)}>{criterion.confirmed ? 'confirmed by you' : methodLabel[criterion.method] ?? ''}</Text></Box>
          </Box>
          {needsAttention(criterion) && <Box paddingLeft={11}><Text {...textStyle(tone, noColor)}>{openReason(criterion)}</Text></Box>}
        </Box>;
      })}
      {start + VIEWPORT < criteria.length && <Text {...textStyle('muted', noColor)}>  ↓ {criteria.length - start - VIEWPORT} more</Text>}
    </Box>
    <Box marginTop={1}><Text bold={onBack} {...textStyle(onBack ? 'input' : 'text', noColor)}>{onBack ? '❯ ' : '  '}{back.label}</Text></Box>
  </Box>;
}

/** Breaks text into lines itself, so a long text can continue on another page without losing a word. */
export function wrapLines(value: string, width: number): string[] {
  const lines: string[] = []; let line = '';
  for (let word of oneLine(value).split(' ')) {
    if (line && line.length + 1 + word.length > width) {lines.push(line); line = '';}
    while (word.length > width) {lines.push(word.slice(0, width)); word = word.slice(width);}
    line += (line ? ' ' : '') + word;
  }
  return line ? [...lines, line] : lines;
}
const tabs = ['Requirement', "Reviewer's evidence"] as const;
// Title, tabs, choices, confirmation, notice, hint and margins around the text.
const FRAME_ROWS = 20;
export type CheckPage = {tab: typeof tabs[number]; lines: string[]};
export function checkPages(criterion: Criterion, columns: number, rows: number): CheckPage[] {
  const width = Math.max(20, Math.min(columns - 6, 88)); const room = Math.max(4, rows - FRAME_ROWS);
  const split = (tab: CheckPage['tab'], text: string): CheckPage[] => {
    const lines = wrapLines(text, width);
    return Array.from({length: Math.max(1, Math.ceil(lines.length / room))}, (_, page) => ({tab, lines: lines.slice(page * room, (page + 1) * room)}));
  };
  return [...split(tabs[0], criterion.description || criterion.title || 'No wording was saved for this check.'), ...split(tabs[1], criterion.evidence || 'The run stopped before this was reviewed.')];
}
export function CheckDetail({criterion, pages, page, noColor}: {criterion: Criterion; pages: CheckPage[]; page: number; noColor: boolean}) {
  const current = pages[Math.min(page, pages.length - 1)]; const parts = pages.filter(item => item.tab === current.tab); const {mark, tone} = verdictMark(criterion);
  return <Box flexDirection="column" marginTop={1}>
    <Text bold><Text {...textStyle(tone, noColor)}>{mark} {terminalText(criterion.id)}</Text>  {oneLine(criterion.title)}</Text>
    <Tabs names={tabs} current={current.tab} part={parts.length > 1 ? `${parts.indexOf(current) + 1}/${parts.length}` : undefined} noColor={noColor}/>
    <Box flexDirection="column" paddingLeft={2}>{current.lines.map((line, index) => <Text key={index}>{line}</Text>)}</Box>
    {criterion.confirmed && <Box marginTop={1}><Text {...textStyle('success', noColor)}>Confirmed: {confirmedText(criterion.confirmed)}</Text></Box>}
    {criterion.verdict === 'uncertain' && !criterion.confirmed && !criterion.confirmable && <Box marginTop={1}><Text {...textStyle('muted', noColor)}>This cannot be confirmed here: the run has other unresolved problems, or its source has changed.</Text></Box>}
  </Box>;
}
