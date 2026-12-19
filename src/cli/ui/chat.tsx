import {Box, Text} from 'ink';
import {briefChanges, emptyBrief, type Brief, type BriefChanges, type BriefItem} from '../../factory/brief.js';
import type {Exchange} from '../../factory/chat.js';
import type {Spent} from '../../factory/usage.js';
import {listRows, textRows} from './fit.js';
import {oneLine} from './terminal_text.js';
import {textStyle, type ThemeToken} from './theme.js';
import {dollars, spentText} from './usage.js';

const SIDE_BY_SIDE = 84; // columns
const ITEM_WIDTH = 7; const WHO_WIDTH = 9;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const unchanged: BriefChanges = briefChanges(emptyBrief, emptyBrief);

function Item({item, mark, tone, noColor}: {item: BriefItem; mark: string; tone: ThemeToken; noColor: boolean}) {
  return <Box><Box width={ITEM_WIDTH} flexShrink={0}><Text {...textStyle(mark ? tone : 'muted', noColor)}> {mark.padEnd(1)}{String(item.number).padStart(3)}</Text></Box>
    <Box flexShrink={1}><Text strikethrough={mark === '-' && !noColor} {...textStyle(mark ? tone : 'text', noColor)}>{oneLine(item.text)}</Text></Box></Box>;
}
type Section = {title: string; rows: (width: number) => number; body: React.ReactNode};
function briefSections(brief: Brief, changes: BriefChanges, noColor: boolean): Section[] {
  const items = (title: string, list: BriefItem[], removed: BriefItem[] = []): Section[] => list.length + removed.length ? [{title,
    rows: width => 1 + listRows([...list, ...removed].map(item => item.text), width - ITEM_WIDTH),
    body: <>{list.map(item => <Item key={item.number} item={item} mark={changes.added.has(item.number) ? '+' : changes.changed.has(item.number) ? '~' : ''} tone={changes.added.has(item.number) ? 'success' : 'warning'} noColor={noColor}/>)}
      {removed.map(item => <Item key={`removed-${item.number}`} item={item} mark="-" tone="error" noColor={noColor}/>)}</>}] : [];
  const leftOut = brief.leave_out.map(item => `${changes.leftOut.has(item) ? '+ ' : ''}${oneLine(item)}`).join(' · ');
  return [...items('It must', brief.must, changes.removed), ...items('It must keep', brief.keep),
    ...(leftOut ? [{title: 'Leave out', rows: (width: number) => 1 + textRows(leftOut, width - 3), body: <Box paddingLeft={3}><Text>{leftOut}</Text></Box>}] : []),
    ...(changes.allowed.length ? [{title: 'No longer left out', rows: (width: number) => 1 + textRows(changes.allowed.join(' · '), width - 3), body: <Box paddingLeft={3}><Text {...textStyle('warning', noColor)}>{changes.allowed.map(oneLine).join(' · ')}</Text></Box>}] : []),
    ...(brief.open.length ? [{title: 'Still open', rows: (width: number) => 1 + listRows(brief.open, width - 5), body: <>{brief.open.map((item, index) =>
      <Box key={index}><Box width={5} flexShrink={0}><Text {...textStyle('warning', noColor)}>   ?</Text></Box><Text {...textStyle('warning', noColor)}>{oneLine(item)}</Text></Box>)}</>}] : [])];
}
const Sections = ({sections}: {sections: Section[]}) => <>{sections.map((section, index) => <Box key={section.title} flexDirection="column" marginTop={index ? 1 : 0}><Text bold>{section.title}</Text>{section.body}</Box>)}</>;
const sectionRows = (sections: Section[], width: number) => sections.reduce((total, section) => total + section.rows(width), Math.max(0, sections.length - 1));

export type ChatOption = {id: string; label: string; detail: string};
type Props = {name?: string; exchanges: Exchange[]; brief: Brief; changes?: BriefChanges; spent: Spent; lastCost?: number | null; limit: number; pending?: string; seconds: number;
  columns: number; rows: number; demo?: boolean; noColor?: boolean; children?: React.ReactNode};
/** Brief on top for reference; the conversation sits right above the reply field passed as `children`. */
export function ChatView({name, exchanges, brief, changes, spent, lastCost, limit, pending, seconds, columns, rows, demo = false, noColor = false, children}: Props) {
  const width = columns - 2;
  const cost = !spent.known_usd && !spent.unknown_calls ? '' : ` · ${spentText(spent, demo)}${exchanges.length > 1 && lastCost ? `, last one ${dollars(lastCost)}` : ''}`;
  const sections = briefSections(brief, changes ?? unchanged, noColor);
  const right = sections.filter(section => section.title !== 'It must'); const left = sections.filter(section => section.title === 'It must');
  const two = width >= SIDE_BY_SIDE && left.length > 0 && right.length > 0; const half = Math.floor(width / 2) - 1;
  // Title, reply field, options, hint and margins take the rest of the window.
  const room = rows - (demo ? 18 : 17);
  const briefRows = 3 + textRows(brief.build, width) + (two ? Math.max(sectionRows(left, half), sectionRows(right, half)) : sectionRows(sections, width));
  const hasBrief = sections.length > 0;
  const size = (exchange: Exchange) => 1 + textRows(exchange.you, width - WHO_WIDTH) + textRows(exchange.machina, width - WHO_WIDTH);
  const last = pending !== undefined ? 1 + textRows(pending, width - WHO_WIDTH) + 1 : exchanges.length ? size(exchanges.at(-1)!) : 2;
  const short = hasBrief && briefRows + last > room;
  let used = (hasBrief ? short ? 3 : briefRows : 0) + (pending !== undefined ? last : 0); let first = exchanges.length;
  while (first > 0 && (used + size(exchanges[first - 1]) + (first > 1 ? 1 : 0) <= room || (first === exchanges.length && pending === undefined))) used += size(exchanges[--first]);
  return <Box flexDirection="column">
    <Box justifyContent="space-between"><Text bold>Shape the idea{name ? `: ${oneLine(name)}` : ''}</Text><Text {...textStyle('muted', noColor)}>{exchanges.length} of {limit} messages{cost}</Text></Box>
    {hasBrief && <Box flexDirection="column" marginTop={1} borderStyle="single" borderTop={false} borderLeft={false} borderRight={false} borderColor={textStyle('muted', noColor).color} borderDimColor={!noColor}>
      <Text><Text bold {...textStyle('heading', noColor)}>Brief</Text><Text {...textStyle(changes?.count ? 'warning' : 'muted', noColor)}>{changes ? changes.count ? ` · ${plural(changes.count, 'change')} since the contract` : ' · same as the contract' : ' · so far'}</Text></Text>
      {short ? <Text wrap="truncate-end">{oneLine(brief.build)} · {plural(brief.must.length + brief.keep.length, 'item')} (enlarge the window to see them)</Text> : <>
        <Box marginBottom={1}><Text>{oneLine(brief.build)}</Text></Box>
        {two ? <Box><Box flexDirection="column" width={half} marginRight={2}><Sections sections={left}/></Box><Box flexDirection="column" width={half}><Sections sections={right}/></Box></Box> : <Sections sections={sections}/>}
      </>}
    </Box>}
    <Box flexDirection="column" marginTop={hasBrief ? 0 : 1}>
      {first > 0 && <Text {...textStyle('muted', noColor)}>{plural(first, 'earlier message')} not shown</Text>}
      {exchanges.slice(first).map((exchange, index) => <Box key={index} flexDirection="column" marginBottom={1}>
        <Said who="You" noColor={noColor}>{exchange.you}</Said><Said who="Machina" noColor={noColor}>{exchange.machina}</Said></Box>)}
      {pending !== undefined && <Box flexDirection="column" marginBottom={1}><Said who="You" noColor={noColor}>{pending}</Said><Said who="Machina" noColor={noColor}>{`thinking… ${seconds}s`}</Said></Box>}
      {!exchanges.length && pending === undefined && <Box marginBottom={1}><Text>{changes ? 'What should be different? You can point at items, like "drop 2". Asking changes nothing.' : 'What do you have in mind? A rough idea is enough. Nothing is built while you talk.'}</Text></Box>}
    </Box>
    {children}
  </Box>;
}
const Said = ({who, children, noColor}: {who: 'You' | 'Machina'; children: string; noColor: boolean}) => <Box>
  <Box width={WHO_WIDTH} flexShrink={0}><Text bold {...textStyle(who === 'You' ? 'input' : 'heading', noColor)}>{who}</Text></Box><Box flexShrink={1}><Text>{oneLine(children)}</Text></Box></Box>;

/** The ways out, always visible. `selected` is -1 while the reply field has the keyboard. */
export function ChatOptions({options, selected, noColor = false}: {options: ChatOption[]; selected: number; noColor?: boolean}) {
  const width = Math.max(...options.map(option => option.label.length)) + 3;
  return <Box flexDirection="column">{options.map((option, index) => <Text key={option.id} wrap="truncate-end">
    <Text bold={index === selected} {...textStyle(index === selected ? 'input' : 'text', noColor)}>{index === selected ? '❯ ' : '  '}{option.label.padEnd(width)}</Text>
    <Text {...textStyle('muted', noColor)}>{option.detail}</Text></Text>)}</Box>;
}
