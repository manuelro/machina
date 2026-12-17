import {isVerificationPending, pendingChecks} from '../../factory/review-outcome.js';
import {homedir} from 'node:os';
import {relative} from 'node:path';
import type React from 'react';
import {Box, Text} from 'ink';
import type {RunReport} from '../../factory/controller.js';
import type {RunDetails} from '../../factory/run-details.js';
import {textStyle, type ThemeToken} from './theme.js';
import {terminalText} from './terminal_text.js';
import {reportSpent, spentText, timeText, TimeAndCost} from './usage.js';
import type {RunUsage} from '../../factory/usage.js';
import {methodLabel} from './contract.js';
import {Tabs} from './tabs.js';

type Signal = {label: string; value: string; tone: ThemeToken};
export function resultPresentation(report: RunReport, editing: boolean) {
  const noun = editing ? 'Update' : 'App creation';
  const verificationPending = isVerificationPending(report);
  const stale = report.workspaceMatchesBuild === false;
  const checksFailed = Boolean(report.checks?.some(check => !check.passed));
  const reviewed = report.review?.status === 'accepted' && report.review.criteria.length > 0 && report.review.criteria.every(criterion => criterion.verdict === 'met');
  const accepted = report.status === 'agent_reviewed' && report.buildPassed === true && reviewed && !stale && !checksFailed;
  const buildFailed = report.buildPassed === false;
  const tone: ThemeToken = accepted ? 'success' : report.status === 'interrupted' ? 'warning' : report.status === 'error' || buildFailed || checksFailed ? 'error' : 'warning';
  const title = verificationPending ? 'Build ready · verification pending' : accepted ? `${noun} complete` : report.status === 'interrupted' ? `${noun} cancelled`
    : report.status === 'error' || buildFailed || checksFailed ? `${noun} failed` : `${noun} incomplete`;
  const saved = Boolean(report.reviewedSource || report.selfReported?.changed_files.length);
  const signals: Signal[] = [
    {label: 'Implementation', value: saved ? 'Source saved' : 'Not confirmed', tone: saved ? 'success' : 'muted'},
    {label: 'Build', value: report.buildPassed === null ? 'Not checked' : buildFailed ? 'Failed'
      : stale ? 'Passed for a previous snapshot' : report.workspaceMatchesBuild === true ? 'Passed for current source' : 'Passed for last checked snapshot',
      tone: buildFailed ? 'error' : report.buildPassed ? 'success' : 'muted'},
  ];
  for (const check of report.checks ?? []) {
    if (check.kind === 'build') continue;
    signals.push({label: check.kind === 'test' ? 'Focused tests' : 'Typecheck', value: check.passed ? stale ? 'Passed for checked snapshot' : 'Passed' : 'Failed', tone: check.passed ? 'success' : 'error'});
  }
  if (stale) signals.push({label: 'Latest edits', value: 'Not checked since the last build', tone: 'warning'});
  const met = report.review?.criteria.filter(criterion => criterion.verdict === 'met').length ?? 0;
  const uncertain = report.review?.criteria.filter(criterion => criterion.verdict === 'uncertain').length ?? 0;
  const unmet = report.review?.criteria.filter(criterion => criterion.verdict === 'unmet').length ?? 0;
  signals.push({label: 'Review', value: !report.review ? 'Not completed' : accepted ? `Accepted · ${met}/${report.review.criteria.length} criteria met`
    : verificationPending ? `Awaiting evidence · ${met}/${report.review.criteria.length} met`
    : `Incomplete · ${met}/${report.review.criteria.length} met${uncertain ? ` · ${uncertain} uncertain` : ''}${unmet ? ` · ${unmet} unmet` : ''}`,
    tone: accepted ? 'success' : 'warning'});
  const subtitle = verificationPending ? 'The implementation builds. Outstanding checks need evidence before acceptance.' : accepted ? 'The build passed and the agent review accepted the work.'
    : stale ? 'A checked build is available, but newer edits still need verification.'
    : report.buildPassed ? 'The build passed; the full request is not yet accepted.'
    : saved ? 'Your source is preserved; this run did not produce an accepted build.' : 'This run stopped before a build could be verified.';
  const next = verificationPending ? 'Preview the build, then open View pending checks.' : report.buildPassed && report.build ? stale ? 'Preview the checked build, or continue editing the latest source.'
    : accepted ? 'Preview the app to inspect its behavior.' : 'Preview the build and address the outstanding checks.'
    : saved ? 'Continue from the saved source; open details for the failure evidence.' : 'Open details to inspect the blocker before trying again.';
  return {title, tone, subtitle, signals, next, accepted, stale, verificationPending};
}
const compact = (value: string, maximum = 220) => {const text = terminalText(value).replace(/\s+/g, ' ').trim(); return text.length > maximum ? text.slice(0, maximum - 1) + '…' : text;};

export function ResultSummary({report, editing, usage, noColor = false}: {report: RunReport; editing: boolean; usage?: RunUsage; noColor?: boolean}) {
  const result = resultPresentation(report, editing);
  return <Box flexDirection="column" marginY={1}>
    <Box borderStyle="round" borderColor={textStyle(result.tone, noColor).color} flexDirection="column" paddingX={1}>
      <Text bold {...textStyle(result.tone, noColor)}>{result.title}</Text>
      <Text>{result.subtitle}</Text>
    </Box>
    <Box flexDirection="column" marginY={1}>
      {result.signals.map(signal => <Text key={signal.label}><Text bold>{signal.label.padEnd(16)}</Text><Text {...textStyle(signal.tone, noColor)}>{signal.value}</Text></Text>)}
      <Text><Text bold>{'Took'.padEnd(16)}</Text>{[timeText(report, usage), spentText(reportSpent(report), report.demo), report.cycles_used > 0 && plural(report.cycles_used, 'round')].filter(Boolean).join(' · ')}</Text>
    </Box>
    {!result.accepted && <Text {...textStyle(result.tone, noColor)}>Needs attention: {result.verificationPending ? `${pendingChecks(report).length} checks need evidence. Verify them before requesting further code changes.` : compact(report.reason.replace(/^Builder blocked:\s*/, ''))}</Text>}
    {result.accepted && <Text {...textStyle('muted', noColor)}>Agent review does not independently verify browser behavior.</Text>}
    <Text {...textStyle('input', noColor)}>Next: {result.next}</Text>
  </Box>;
}

type Criterion = {id: string; title: string; description: string; method: string; verdict: string; evidence: string};
const verdictOrder = ['unmet', 'uncertain', 'met'];
function reviewedCriteria(report: RunReport, details: RunDetails): Criterion[] {
  const reviewed = new Map(report.review?.criteria.map(c => [c.id, c]));
  const known = details.criteria.length ? details.criteria : [...reviewed.keys()].map(id => ({id, title: '', description: '', method: ''}));
  return known.map(({id, title = '', description, method}) => {
    const review = reviewed.get(id);
    return {id, title, method, verdict: review?.verdict ?? 'not reviewed', evidence: review?.evidence ?? '',
      description: description || report.verificationNeeded?.find(check => check.id === id)?.description || ''};
  }).sort((a, b) => verdictOrder.indexOf(a.verdict) - verdictOrder.indexOf(b.verdict)); // stable: contract order is kept within each group
}
const needsAttention = (criterion: Criterion) => criterion.verdict === 'unmet' || criterion.verdict === 'uncertain';

const tabs = ['What happened', 'Criteria', 'Time and cost', 'Files'] as const;
type DetailPage = {tab: typeof tabs[number]; criteria: Criterion[]};
/** Criteria that need attention also show evidence, so a long list continues on another page. */
export function detailPages(report: RunReport, details: RunDetails): DetailPage[] {
  const pages: Criterion[][] = [[]]; let used = 0;
  for (const criterion of reviewedCriteria(report, details)) {
    const size = needsAttention(criterion) ? 4 : 1;
    if (used + size > 14) {pages.push([]); used = 0;}
    pages.at(-1)!.push(criterion); used += size;
  }
  return [{tab: tabs[0], criteria: []}, ...pages.map(criteria => ({tab: tabs[1], criteria})), {tab: tabs[2], criteria: []}, {tab: tabs[3], criteria: []}];
}

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;
// Agents tend to state the actual gap last, so keep the end as well as the start.
const evidenceText = (value: string) => {const text = compact(value, Infinity); return text.length <= 240 ? text : `${text.slice(0, 80).trimEnd()} … ${text.slice(-155).trimStart()}`;};
function headline(report: RunReport, details: RunDetails): {text: string; tone: ThemeToken} {
  const {accepted, stale, verificationPending, tone} = resultPresentation(report, false);
  const rounds = details.rounds.length;
  const outcome = accepted ? `Accepted after ${plural(rounds, 'round')}`
    : verificationPending ? 'Built · waiting for evidence'
    : report.status === 'interrupted' ? 'Cancelled'
    : stale ? 'Newer edits not checked'
    : `Not accepted · stopped ${rounds ? `after ${plural(rounds, 'round')}` : 'before any check'}`;
  return {tone, text: [details.name, outcome, timeText(report, details.usage), spentText(reportSpent(report), report.demo)].filter(Boolean).join(' · ')};
}
const limitReached = (report: RunReport) => report.status === 'limit_reached' && report.cycles_used >= report.cycles_limit;
function stopReason(report: RunReport): string {
  if (isVerificationPending(report)) return `The build works, but ${plural(pendingChecks(report).length, 'criterion needs', 'criteria need')} evidence that Machina could not collect. See Criteria.`;
  if (limitReached(report)) return `The limit of ${plural(report.cycles_limit, 'round')} was reached.`;
  return compact(report.reason, 400);
}

const checkLabel = {build: 'Build', typecheck: 'Types', test: 'Tests'};
function WhatHappened({report, details, noColor}: {report: RunReport; details: RunDetails; noColor: boolean}) {
  const {accepted} = resultPresentation(report, false);
  const total = report.review?.criteria.length ?? 0;
  const outcome = (index: number): string => {
    const round = details.rounds[index];
    if (index < details.rounds.length - 1) return 'sent back to the Builder';
    if (report.status === 'agent_reviewed') return `accepted, ${total} of ${total} criteria met`;
    if (isVerificationPending(report)) return 'waiting for evidence';
    return limitReached(report) ? 'round limit reached' : round.unmet === null ? 'not reviewed' : 'not accepted';
  };
  const failedLogs = details.rounds.at(-1)?.checks.filter(check => !check.passed && check.log).map(check => check.log!) ?? [];
  return <>
    {!details.rounds.length && <Text>The run stopped before the factory could check any code.</Text>}
    {details.rounds.map((round, index) => {
      const failures = round.checks.flatMap(check => check.failures);
      // A failed check already explains the round; otherwise name what the review rejected.
      const reasons = failures.length ? failures : round.checks.every(check => check.passed) ? (round.unmet ?? []).map(id => {
        const criterion = details.criteria.find(c => c.id === id); return criterion ? `${id} ${criterion.title || criterion.description}` : id;
      }) : [];
      return <Box key={round.number} flexDirection="column">
        <Text><Text bold>{`Round ${round.number}`.padEnd(10)}</Text>{round.checks.map(check => <Text key={check.kind} {...textStyle(check.passed ? 'success' : 'error', noColor)}>{`${checkLabel[check.kind]} ${check.passed ? 'passed' : 'FAILED'}`.padEnd(15)}</Text>)}→ {outcome(index)}</Text>
        {reasons.slice(0, 3).map(reason => <Box key={reason} paddingLeft={10}><Text {...textStyle('error', noColor)}>✖ {compact(reason, 160)}</Text></Box>)}
        {!reasons.length && round.unproven > 0 && round.checks.every(check => check.passed) && <Box paddingLeft={10}><Text {...textStyle('warning', noColor)}>? {plural(round.unproven, 'criterion', 'criteria')} not proven</Text></Box>}
        {reasons.length > 3 && <Box paddingLeft={10}><Text>and {reasons.length - 3} more</Text></Box>}
      </Box>;
    })}
    {!accepted && <Box flexDirection="column" marginTop={1}>
      <Row label="Why it stopped"><Text>{stopReason(report)}</Text></Row>
      {failedLogs.length > 0 && <Row label="See"><Text>{terminalText(failedLogs.join(', '))}</Text></Row>}
    </Box>}
    {report.buildPassed && <Box marginTop={1}><Text {...textStyle('muted', noColor)}>Not checked: how the app behaves in a real browser.</Text></Box>}
  </>;
}

const Row = ({label, children}: {label: string; children: React.ReactNode}) =>
  <Box><Box width={17} flexShrink={0}><Text bold>{label}</Text></Box><Box flexGrow={1} flexShrink={1}>{children}</Box></Box>;

const verdictMark: Record<string, {mark: string; tone: ThemeToken}> = {met: {mark: '✔', tone: 'success'}, unmet: {mark: '✖', tone: 'error'}, uncertain: {mark: '?', tone: 'warning'}};
function CriteriaPage({report, details, criteria, noColor}: {report: RunReport; details: RunDetails; criteria: Criterion[]; noColor: boolean}) {
  const methods = new Set(details.criteria.map(c => c.method));
  return <>
    {!criteria.length && <Text>No criteria were written before the run stopped.</Text>}
    {criteria.map(criterion => {
      const {mark, tone} = verdictMark[criterion.verdict] ?? {mark: '·', tone: 'muted' as const};
      return <Box key={criterion.id} flexDirection="column">
        <Box>
          <Box width={9} flexShrink={0}><Text {...textStyle(tone, noColor)}>{mark} {terminalText(criterion.id)}</Text></Box>
          <Box flexGrow={1} flexShrink={1}><Text wrap={needsAttention(criterion) ? 'wrap' : 'truncate-end'}>{compact((!needsAttention(criterion) && criterion.title) || criterion.description || criterion.evidence)}</Text></Box>
          <Box marginLeft={2} flexShrink={0}><Text {...textStyle('muted', noColor)}>{methodLabel[criterion.method] ?? ''}</Text></Box>
        </Box>
        {needsAttention(criterion) && criterion.description && <Box paddingLeft={9}><Text {...textStyle(tone, noColor)}>{criterion.verdict === 'unmet' ? 'Not met' : 'Not proven'}: {evidenceText(criterion.evidence)}</Text></Box>}
      </Box>;
    })}
    <Box flexDirection="column" marginTop={1}>
      {!report.review && criteria.length > 0 && <Text {...textStyle('muted', noColor)}>The run stopped before these were reviewed.</Text>}
      {criteria.some(c => !needsAttention(c)) && <Text {...textStyle('muted', noColor)}>Full wording and evidence: spec.yml and report.yml.</Text>}
      {methods.has('test') && <Text {...textStyle('muted', noColor)}>Tests were written by the Builder and run by the factory.</Text>}
      {methods.has('source') && <Text {...textStyle('muted', noColor)}>"Source review" means an agent read the code; nothing was run.</Text>}
    </Box>
  </>;
}

function FilesPage({report, noColor}: {report: RunReport; noColor: boolean}) {
  const home = homedir();
  const short = (path: string) => terminalText(path === home || path.startsWith(home + '/') ? '~' + path.slice(home.length) : path);
  const inRun = (path: string) => terminalText(relative(report.runDirectory, path) || '.');
  const hasSource = Boolean(report.reviewedSource || report.selfReported);
  const same = report.workspaceMatchesBuild === true;
  return <>
    <Text {...textStyle('input', noColor)}>{short(report.runDirectory)}</Text>
    <Box flexDirection="column" marginTop={1}>
      {hasSource && <Row label={same ? 'App source' : 'Latest source'}><Text>{inRun(report.latestWorkspace)}/{report.workspaceMatchesBuild === false ? '   not checked since it changed' : ''}</Text></Row>}
      {!same && report.reviewedSource && <Row label="Checked source"><Text>{inRun(report.reviewedSource)}/</Text></Row>}
      {report.build && <Row label="Built app"><Text>{inRun(report.build)}/</Text></Row>}
      {report.baseApp && <Row label="Improves"><Text>{short(report.baseApp.runDirectory)}</Text></Row>}
      {report.sourceChanges && <Row label="Files changed"><Text>{report.sourceChanges.added.length} added · {report.sourceChanges.modified.length} modified · {report.sourceChanges.removed.length} removed</Text></Row>}
      {report.changePlan && <Row label="Change plan"><Text>change-plan.yml</Text></Row>}
      {report.usage?.calls.some(call => call.stage === 'chat') && <Row label="Chat"><Text>{'chat/chat.yml'.padEnd(19)}what you discussed, and the brief</Text></Row>}
      <Row label="Conversation"><Text>{inRun(report.transcript).padEnd(19)}every handoff, with links to prompts</Text></Row>
      <Row label="Full report"><Text>{inRun(report.report).padEnd(19)}limits, cost and all evidence</Text></Row>
    </Box>
  </>;
}

export function ResultDetails({report, details, page, noColor = false}: {report: RunReport; details: RunDetails; page: number; noColor?: boolean}) {
  const pages = detailPages(report, details); const current = pages[Math.min(page, pages.length - 1)];
  const parts = pages.filter(item => item.tab === current.tab);
  const title = headline(report, details);
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle(title.tone, noColor)}>{terminalText(title.text)}</Text>
    <Tabs names={tabs} current={current.tab} part={parts.length > 1 ? `${parts.indexOf(current) + 1}/${parts.length}` : undefined} noColor={noColor}/>
    {current.tab === 'What happened' ? <WhatHappened report={report} details={details} noColor={noColor}/>
      : current.tab === 'Criteria' ? <CriteriaPage report={report} details={details} criteria={current.criteria} noColor={noColor}/>
      : current.tab === 'Time and cost' ? <TimeAndCost report={report} usage={details.usage} noColor={noColor}/>
      : <FilesPage report={report} noColor={noColor}/>}
  </Box>;
}
