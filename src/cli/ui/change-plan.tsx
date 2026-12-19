import {Box, Text} from 'ink';
import type {ChangePlan} from '../../factory/change-plan.js';
import {oneLine} from './terminal_text.js';
import {textStyle, type ThemeToken} from './theme.js';

type Change = ChangePlan['changes'][number];
/** `text` is empty for further paths of the same change. */
type Row = {action: Change['action']; path: string; text: string; titled: boolean};
const ROWS_PER_PAGE = 12;
const signs: Record<Change['action'], {sign: string; tone: ThemeToken}> = {
  add: {sign: '+', tone: 'success'}, modify: {sign: '~', tone: 'warning'}, remove: {sign: '-', tone: 'error'}, reuse: {sign: ' ', tone: 'muted'},
};

/** Reused parts are not changes, so they stay in the saved plan only. */
function planRows(plan: ChangePlan): Row[] {
  return plan.changes.filter(change => change.action !== 'reuse').flatMap(change => change.paths.map((path, index) =>
    ({action: change.action, path, text: index ? '' : oneLine(change.title || change.description), titled: Boolean(change.title)})));
}
/** A long plan gets its own page for what it leaves alone and its risks, so that each page fits. */
const notesApart = (plan: ChangePlan) => planRows(plan).length % ROWS_PER_PAGE + plan.preserved.length + plan.risks.length > 8;
export const pastPlanPages = (plan?: ChangePlan) => plan ? planPageCount(plan) + (notesApart(plan) ? 1 : 0) : 1;
export const planPageCount = (plan: ChangePlan) => Math.max(1, Math.ceil(planRows(plan).length / ROWS_PER_PAGE));

export const Bullets = ({items, mark = '•', tone = 'text', noColor}: {items: string[]; mark?: string; tone?: ThemeToken; noColor: boolean}) => <>{items.map((item, index) =>
  <Box key={index}><Box width={4} flexShrink={0}><Text {...textStyle(tone, noColor)}>  {mark}</Text></Box><Box flexShrink={1}><Text>{oneLine(item)}</Text></Box></Box>)}</>;

/** Which files the plan touches and what it leaves alone. Steps and checks are for the Builder, in change-plan.yml. */
export function ChangePlanPage({plan, page, columns, file, noColor = false}: {plan: ChangePlan; page: number; columns: number; file?: string; noColor?: boolean}) {
  const rows = planRows(plan); const pages = planPageCount(plan);
  const count = (action: Change['action']) => new Set(rows.filter(row => row.action === action).map(row => row.path)).size;
  const width = Math.min(Math.max(0, ...rows.map(row => oneLine(row.path).length)) + 3, Math.max(16, Math.floor(columns * 0.45)));
  return <Box flexDirection="column">
    <Text>{rows.length ? `${count('add')} new · ${count('modify')} changed · ${count('remove')} removed` : 'No file changes planned.'}</Text>
    <Box flexDirection="column" marginTop={1}>
      {rows.slice(page * ROWS_PER_PAGE, (page + 1) * ROWS_PER_PAGE).map((row, index) => <Box key={index}>
        <Box width={4} flexShrink={0}><Text {...textStyle(signs[row.action].tone, noColor)}>  {signs[row.action].sign}</Text></Box>
        <Box width={width} flexShrink={0} paddingRight={2}><Text wrap="truncate-middle">{oneLine(row.path)}</Text></Box>
        <Box flexShrink={1}><Text wrap={row.titled ? 'wrap' : 'truncate-end'}>{row.text}</Text></Box>
      </Box>)}
    </Box>
    {page === pages - 1 && plan.preserved.length > 0 && <Box flexDirection="column" marginTop={1}><Text bold>Won't change</Text><Bullets items={plan.preserved} noColor={noColor}/></Box>}
    {file && <Box marginTop={1}><Text {...textStyle('muted', noColor)}>Full plan: {oneLine(file)}</Text></Box>}
  </Box>;
}

/** A plan whose work is over. It says so, because its warnings were written before anything was built or reviewed. */
export function PastPlan({plan, summary, page, columns, noColor}: {plan?: ChangePlan; summary: string; page: number; columns: number; noColor: boolean}) {
  if (!plan) return <><Text>{oneLine(summary)}</Text><Box marginTop={1}><Text {...textStyle('muted', noColor)}>No change plan was saved for this run.</Text></Box></>;
  const changes = planPageCount(plan); const notes = page === pastPlanPages(plan) - 1;
  return <Box flexDirection="column">
    <Text {...textStyle('muted', noColor)}>As planned, before the work began</Text>
    {page === 0 && <Text>{oneLine(summary)}</Text>}
    {page < changes && <Box marginTop={1}><ChangePlanPage plan={{...plan, preserved: []}} page={page} columns={columns} noColor={noColor}/></Box>}
    {notes && plan.preserved.length > 0 && <Box flexDirection="column" marginTop={1}><Text bold>Meant to stay the same</Text><Bullets items={plan.preserved} noColor={noColor}/></Box>}
    {notes && plan.risks.length > 0 && <Box flexDirection="column" marginTop={1}><Text bold>Risks noted at the time</Text><Bullets items={plan.risks} mark="!" noColor={noColor}/></Box>}
  </Box>;
}
