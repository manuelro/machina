import {relative} from 'node:path';
import {Box, Text} from 'ink';
import type {ContractPreview} from '../../factory/controller.js';
import type {RunEstimate} from '../../factory/estimate.js';
import {Bullets, ChangePlanPage, planPageCount} from './change-plan.js';
import {duration} from './progress.js';
import {dollars, spentText} from './usage.js';
import {listRows, textRows} from './fit.js';
import {Tabs} from './tabs.js';
import {oneLine, terminalText} from './terminal_text.js';
import {textStyle} from './theme.js';

type Criterion = ContractPreview['criteria'][number];
type ContractPage = {tab: 'Summary' | 'Change plan' | 'Full criteria'; index: number; criteria: Criterion[]; sections: SummarySection[]; sideBySide?: boolean};
export const methodLabel: Record<string, string> = {source: 'source review', test: 'test', build: 'build', browser: 'needs a browser'};
const ID_WIDTH = 8;

// Title, tabs, choices, hint and margins around a page, then the cost lines under it.
const FRAME_ROWS = 15; const COST_ROWS = 3; const HINT_WIDTH = 88;
/** In a short window the cost shows only on the first page, which leaves room for the lists. */
const isCompact = (rows: number) => rows < 28;

/** Pages sized to the window: the summary uses one column, then two, then more pages, whichever first fits. */
export function contractPages(contract: ContractPreview, columns: number, rows = Infinity): ContractPage[] {
  const width = columns - 2; const free = rows - FRAME_ROWS - (width < HINT_WIDTH ? 1 : 0);
  const first = Math.max(3, free - COST_ROWS); const other = Math.max(5, isCompact(rows) ? free + 1 : first);
  const pages: Criterion[][] = [[]]; let used = 0;
  for (const criterion of contract.criteria) {
    const size = 2 + textRows(criterion.description, width - ID_WIDTH);
    if (used && used + size > Math.min(18, other - 1)) {pages.push([]); used = 0;}
    pages.at(-1)!.push(criterion); used += size;
  }
  return [...summaryPages(contract, width, first, other),
    ...Array.from({length: contract.changePlan ? planPageCount(contract.changePlan) : 0}, (_, index) => ({tab: 'Change plan' as const, index, criteria: [], sections: []})),
    ...pages.map((criteria, index) => ({tab: 'Full criteria' as const, index, criteria, sections: []}))];
}

const name = (criterion: Criterion) => oneLine(criterion.title || criterion.description);
const number = (criterion: Criterion) => String(Number(criterion.id.replace(/^AC-/, '')));

/** What must be true, with how each item will be checked. */
function Requirements({criteria, noColor, automatic = false}: {criteria: Criterion[]; noColor: boolean; automatic?: boolean}) {
  const width = Math.max(...criteria.map(criterion => name(criterion).length)) + 3;
  return <>{criteria.map(criterion => <Box key={criterion.id}>
    <Box width={6} flexShrink={0}><Text {...textStyle('muted', noColor)}>{number(criterion).padStart(4)}</Text></Box>
    <Box width={width} flexShrink={1}><Text wrap="truncate-end">{name(criterion)}</Text></Box>
    <Box flexShrink={0}><Text {...textStyle(criterion.verification === 'browser' ? 'warning' : 'muted', noColor)}>{automatic && criterion.verification === 'browser' ? 'browser (automatic)' : methodLabel[criterion.verification ?? 'source']}</Text></Box>
  </Box>)}</>;
}

type SummarySection = {title: string; criteria?: Criterion[]; items?: string[]; risk?: boolean};
function summarySections(contract: ContractPreview): SummarySection[] {
  const keep = contract.criteria.filter(criterion => criterion.scope === 'preservation');
  const change = contract.criteria.filter(criterion => criterion.scope !== 'preservation');
  return [{title: 'It must', criteria: change}, keep.length ? {title: 'It must keep', criteria: keep} : {title: 'It must keep', items: contract.changePlan?.preserved ?? []},
    {title: "Assumed, because you didn't say", items: contract.assumptions}, {title: 'Worth knowing', items: contract.changePlan?.risks ?? [], risk: true}]
    .filter(section => (section.criteria ?? section.items)!.length > 0);
}
const needsBrowser = (contract: ContractPreview) => contract.criteria.some(criterion => criterion.verification === 'browser');
const sectionRows = (section: SummarySection, width: number) => 2 + (section.criteria?.length ?? listRows(section.items!, width - 4));
const requirementWidth = (criteria: Criterion[]) => Math.max(...criteria.map(criterion => name(criterion).length + (methodLabel[criterion.verification ?? 'source'] ?? '').length)) + 9;
function summaryPages(contract: ContractPreview, width: number, first: number, other: number): ContractPage[] {
  const page = (index: number, sections: SummarySection[], sideBySide = false): ContractPage => ({tab: 'Summary', index, criteria: [], sections, sideBySide});
  const all = summarySections(contract); const fixed = textRows(contract.overview.summary, width) + (contract.resuming ? 1 + textRows(RESUME_NOTE, width) : 0) + (browserNote(contract) ? 1 + textRows(browserNote(contract), width) : 0);
  const total = (sections: SummarySection[], columns = width) => sections.reduce((rows, section) => rows + sectionRows(section, columns), 0);
  if (fixed + total(all) <= first) return [page(0, all)];
  // Side by side only when no requirement would be cut short.
  const half = Math.floor(width / 2) - 1;
  if (all.length > 1 && all.every(section => !section.criteria || requirementWidth(section.criteria) <= half) && half >= 41
    && fixed + Math.max(total(all.slice(0, 1), half), total(all.slice(1), half)) <= first) return [page(0, all, true)];
  const pages: SummarySection[][] = [[]]; let left = first - fixed;
  const next = () => {pages.push([]); left = other;};
  for (const section of all) {
    if (sectionRows(section, width) > left && (pages.length === 1 || pages.at(-1)!.length)) next();
    // A list longer than a whole page continues on the next one.
    let part: SummarySection = {...section, ...(section.criteria ? {criteria: []} : {items: []})};
    for (const item of section.criteria ?? section.items!) {
      const grown: SummarySection = section.criteria ? {...part, criteria: [...part.criteria!, item as Criterion]} : {...part, items: [...part.items!, item as string]};
      if (sectionRows(grown, width) > left && (part.criteria ?? part.items)!.length) {
        pages.at(-1)!.push(part); next(); part = {...section, title: `${section.title} (continued)`, ...(section.criteria ? {criteria: [item as Criterion]} : {items: [item as string]})};
      } else part = grown;
    }
    pages.at(-1)!.push(part); left -= sectionRows(part, width);
  }
  return pages.map((sections, index) => page(index, sections));
}
const RESUME_NOTE = 'Reusing the approved contract. Current files and checks will be refreshed; implementation runs only if verification finds a defect.';
const BROWSER_NOTE = 'Machina can\'t check items marked "needs a browser". Check them yourself after the build, or change your request.';
const browserNote = (contract: ContractPreview) => contract.browserVerification === 'automatic'
  ? needsBrowser(contract) ? 'Browser: automatic after approval. Machina will discover the app server, inspect the UI, and verify the change. Availability is checked during the run.'
    : 'Browser: not needed for this contract. Verification uses source review.'
  : needsBrowser(contract) ? BROWSER_NOTE : '';
function SummaryPage({contract, page, columns, noColor}: {contract: ContractPreview; page: ContractPage; columns: number; noColor: boolean}) {
  const draw = (sections: SummarySection[]) => sections.map(section => <Box key={section.title} flexDirection="column" marginTop={1}><Text bold>{section.title}</Text>
    {section.criteria ? <Requirements criteria={section.criteria} noColor={noColor} automatic={contract.browserVerification === 'automatic'}/> : <Bullets items={section.items!} {...(section.risk ? {mark: '!', tone: 'warning' as const} : {})} noColor={noColor}/>}</Box>);
  const half = Math.floor((columns - 2) / 2) - 1;
  return <>
    {page.index === 0 && <Text>{oneLine(contract.overview.summary)}</Text>}
    {page.sideBySide ? <Box><Box flexDirection="column" width={half} marginRight={2}>{draw(page.sections.slice(0, 1))}</Box><Box flexDirection="column" width={half}>{draw(page.sections.slice(1))}</Box></Box> : draw(page.sections)}
    {page.index === 0 && contract.resuming && <Box marginTop={1}><Text>{RESUME_NOTE}</Text></Box>}
    {page.index === 0 && browserNote(contract) && <Box marginTop={1}><Text {...textStyle('warning', noColor)}>{browserNote(contract)}</Text></Box>}
  </>;
}

function FullCriteria({contract, criteria, noColor}: {contract: ContractPreview; criteria: Criterion[]; noColor: boolean}) {
  const stack = contract.overview.stack.map(oneLine).join(', ');
  return <>
    {criteria.map(criterion => <Box key={criterion.id} marginBottom={1}>
      <Box width={ID_WIDTH} flexShrink={0}><Text bold>{terminalText(criterion.id)}</Text></Box>
      <Box flexDirection="column" flexShrink={1}>
        <Text>{oneLine(criterion.description)}</Text>
        <Text {...textStyle(criterion.verification === 'browser' ? 'warning' : 'muted', noColor)}>Checked by: {criterion.verification === 'browser' ? contract.browserVerification === 'automatic' ? 'Machina automatically, in Chromium' : 'you, in a browser' : methodLabel[criterion.verification ?? 'source']}</Text>
      </Box>
    </Box>)}
    {stack && <Text {...textStyle('muted', noColor)}>Likely built with: {stack}. The Builder decides.</Text>}
  </>;
}

/** "usually about $0.54 and 2 min, up to 13 min". Without past runs there is only a rough time, and it says so. */
export function estimateText(estimate?: RunEstimate, scripted = false): string {
  if (!estimate) return 'no estimate available';
  const typical = duration(estimate.typical); const high = duration(estimate.high);
  const time = `${typical}${high === typical ? '' : `, up to ${high}`}`;
  if (!estimate.samples && !scripted) return `no past runs to go by; roughly ${time}`;
  return `usually about ${estimate.cost_usd === undefined ? '' : `${dollars(estimate.cost_usd)}${scripted ? ' (sample)' : ''} and `}${time}`;
}
const Cost = ({label, children}: {label: string; children: string}) => <Box><Box width={15} flexShrink={0}><Text bold>{label}</Text></Box><Box flexShrink={1}><Text>{children}</Text></Box></Box>;

/** The operator's decision before any code is written: is this contract what they meant? */
export function ContractView({contract, page, columns, rows = Infinity, improving, estimate, runtime, rounds, allowance, scripted = false, noColor = false}: {
  contract: ContractPreview; page: number; columns: number; rows?: number; improving?: string; estimate?: RunEstimate; runtime: string; rounds?: number; allowance?: number; scripted?: boolean; noColor?: boolean;
}) {
  const pages = contractPages(contract, columns, rows); const current = pages[Math.min(page, pages.length - 1)];
  const parts = pages.filter(item => item.tab === current.tab).length;
  return <Box flexDirection="column">
    <Text bold>{contract.resuming ? 'Ready to resume verification' : improving ? `Ready to change ${oneLine(improving)}` : 'Ready to build'}: is this what you meant?</Text>
    <Tabs names={[...new Set(pages.map(item => item.tab))]} current={current.tab} part={parts > 1 ? `${current.index + 1}/${parts}` : undefined} noColor={noColor}/>
    {current.tab === 'Summary' ? <SummaryPage contract={contract} page={current} columns={columns} noColor={noColor}/>
      : current.tab === 'Change plan' ? <ChangePlanPage plan={contract.changePlan!} page={current.index} columns={columns} file={contract.planFile && relative(process.cwd(), contract.planFile)} noColor={noColor}/>
      : <FullCriteria contract={contract} criteria={current.criteria} noColor={noColor}/>}
    {(current === pages[0] || !isCompact(rows)) && <Box flexDirection="column" marginTop={1}>
      {!contract.resuming && contract.spent && <Cost label="Spent so far">{`${spentText(contract.spent, scripted)} ${contract.chatted ? 'to talk and write' : 'to write'} this contract`}</Cost>}
      <Cost label={contract.resuming ? "To verify" : "To build it"}>{estimateText(estimate, scripted)}</Cost>
      <Cost label={contract.resuming ? "New limits" : "Limits"}>{[allowance && !contract.spent?.unknown_calls && `${dollars(allowance)} in total`, rounds && `${rounds} ${rounds === 1 ? 'round' : 'rounds'}`, runtime].filter(Boolean).join(' · ')}</Cost>
    </Box>}
  </Box>;
}
