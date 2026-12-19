import {Box, Text} from 'ink';
import type {RunReport} from '../../factory/controller.js';
import {callSeconds, totals, type CallUsage, type RunUsage, type Spent} from '../../factory/usage.js';
import {oneLine} from './terminal_text.js';
import {textStyle} from './theme.js';

/** Live and recorded times keep their seconds: "1m 54s". */
export const clock = (seconds: number) => {const s = Math.max(0, Math.floor(seconds)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;};
export const dollars = (usd: number) => usd > 0 && usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`;
/** Never turns an unreported cost into a number. Demo amounts are always marked. */
export function spentText({known_usd, unknown_calls}: Spent, demo = false): string {
  if (unknown_calls) return known_usd > 0 ? `at least ${dollars(known_usd)}, rest not reported` : 'cost not reported';
  return `${dollars(known_usd)}${demo && known_usd > 0 ? ' (sample)' : ''}`;
}
const tokenCount = (value: number) => value < 1000 ? String(value) : value < 1_000_000 ? `${(value / 1000).toFixed(1)}k` : `${(value / 1_000_000).toFixed(1)}M`;

/** Older reports only have a total that includes reading time, so their agents' own time is shown instead. */
export function timeText(report: RunReport, usage?: RunUsage): string {
  if (report.waiting_seconds !== undefined) return `${clock(report.elapsed_seconds - report.waiting_seconds)} of work`;
  return usage?.calls.length ? `${clock(callSeconds(usage.calls))} of agent work` : `${clock(report.elapsed_seconds)} in total`;
}
export const reportSpent = (report: RunReport): Spent => report.cost_usd !== null ? {known_usd: report.cost_usd, unknown_calls: 0}
  : {known_usd: report.known_cost_usd, unknown_calls: Math.max(1, report.unknown_cost_calls)};

type Line = {round: string; step: string; seconds: number; calls?: CallUsage[]};
function usageLines(usage: RunUsage): Line[] {
  const lines: Line[] = [];
  const chat = usage.calls.filter(call => call.stage === 'chat');
  if (chat.length) lines.push({round: 'Chat', step: '', seconds: callSeconds(chat), calls: chat});
  const contract = usage.calls.filter(call => call.stage === 'contract');
  if (contract.length) lines.push({round: 'Contract', step: '', seconds: callSeconds(contract), calls: contract});
  const rounds = [...new Set([...usage.calls.map(call => call.round), ...usage.checks.map(check => check.round)])].filter(round => round > 0).sort((a, b) => a - b);
  for (const round of rounds) {
    const add = (step: string, seconds: number, calls?: CallUsage[]) => lines.push({round: lines.some(line => line.round === `Round ${round}`) ? '' : `Round ${round}`, step, seconds, calls});
    const stage = (name: CallUsage['stage']) => usage.calls.filter(call => call.round === round && call.stage === name);
    if (stage('build').length) add('Build', callSeconds(stage('build')), stage('build'));
    if (stage('question').length) add('Questions', callSeconds(stage('question')), stage('question'));
    for (const check of usage.checks.filter(item => item.round === round)) add('Checks', check.seconds);
    const reviews = stage('review');
    for (const [purpose, label] of [['browser_plan', 'Browser plan'], ['browser_diagnosis', 'Diagnosis']] as const) {
      const calls = reviews.filter(call => call.purpose === purpose);
      if (calls.length) add(label, callSeconds(calls), calls);
    }
    const formal = reviews.filter(call => call.purpose !== 'browser_plan' && call.purpose !== 'browser_diagnosis');
    if (formal.length) add('Review', callSeconds(formal), formal);
  }
  return lines;
}

const Cells = ({cells, bold = false, muted = false, noColor}: {cells: string[]; bold?: boolean; muted?: boolean; noColor: boolean}) =>
  <Text bold={bold} {...textStyle(muted ? 'muted' : 'text', noColor)} wrap="truncate-end">{cells[0].padEnd(10)}{cells[1].padEnd(11)}{cells[2].padStart(8)}{cells[3].padStart(15)}{cells[4].padStart(12)}{cells[5].padStart(9)}</Text>;
const Fact = ({label, children}: {label: string; children: React.ReactNode}) =>
  <Box><Box width={24} flexShrink={0}><Text bold>{label}</Text></Box><Box flexShrink={1}><Text>{children}</Text></Box></Box>;

export function TimeAndCost({report, usage, noColor}: {report: RunReport; usage?: RunUsage; noColor: boolean}) {
  if (!usage?.calls.length) return <Text>No agent calls were recorded for this run.</Text>;
  const all = totals(usage.calls); const recorded = report.waiting_seconds !== undefined;
  const cost = (spent: Spent) => spent.unknown_calls ? 'not reported' : dollars(spent.known_usd);
  const tokens = (value: typeof all.tokens) => value ? [tokenCount(value.input), tokenCount(value.output)] : ['–', '–'];
  const models = [...new Set(usage.calls.flatMap(call => call.model ?? []))];
  const limits = [usage.allowance_usd !== null && !all.spent.unknown_calls && `${dollars(all.spent.known_usd)} of ${dollars(usage.allowance_usd)}`, `${report.agent_calls} of ${report.agent_call_limit} agent calls`].filter(Boolean);
  return <>
    <Cells cells={['', '', 'Time', 'Cost', 'Tokens in', 'Out']} muted noColor={noColor}/>
    {usageLines(usage).map((line, index) => {
      const part = line.calls && totals(line.calls);
      return <Cells key={index} cells={[line.round, line.step, clock(Math.round(line.seconds)), part ? cost(part.spent) : '–', ...part ? tokens(part.tokens) : ['–', '–']]} noColor={noColor}/>;
    })}
    <Cells cells={['Total', '', clock(recorded ? report.elapsed_seconds - report.waiting_seconds! : all.seconds), cost(all.spent), ...tokens(all.tokens)]} bold noColor={noColor}/>
    <Box flexDirection="column" marginTop={1}>
      {recorded && report.waiting_seconds! > 0 && <Fact label="Waiting for your reply">{clock(report.waiting_seconds!)}, not counted above</Fact>}
      {all.tokens && all.tokens.input > 0 && <Fact label="Reused from cache">{Math.round(100 * all.tokens.cached / all.tokens.input)}% of input tokens, billed at a lower rate</Fact>}
      <Fact label="Model">{report.demo ? 'none, the agents are scripted' : models.map(oneLine).join(', ') || 'not reported'}</Fact>
      <Fact label="Limits used">{limits.join(' · ')}</Fact>
    </Box>
    <Box flexDirection="column" marginTop={1}>
      <Text {...textStyle(report.demo ? 'warning' : 'muted', noColor)}>{report.demo ? 'Costs and tokens are sample numbers. The demo is free. Times are real.'
        : all.spent.unknown_calls === usage.calls.length ? 'This runtime did not report a cost, only tokens.'
        : all.spent.unknown_calls ? 'Some calls did not report a cost, so no total can be given.' : 'Cost is at list price. With a subscription, it may not be what you pay.'}</Text>
      {!recorded && <Text {...textStyle('muted', noColor)}>This older run did not record the time spent on checks or waiting for you.</Text>}
    </Box>
  </>;
}
