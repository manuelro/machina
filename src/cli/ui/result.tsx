import {confirmableChecks, humanVerified, isConfirmed, isVerificationPending, openChecks} from '../../factory/review-outcome.js';
import {homedir} from 'node:os';
import {basename, relative} from 'node:path';
import type React from 'react';
import {Box, Text} from 'ink';
import type {RunReport} from '../../factory/controller.js';
import type {Confirmation} from '../../factory/confirmation.js';
import type {ChangePlan} from '../../factory/change-plan.js';
import {PastPlan, pastPlanPages} from './change-plan.js';
import type {RunDetails} from '../../factory/run-details.js';
import {textStyle, type ThemeToken} from './theme.js';
import {terminalText} from './terminal_text.js';
import {reportSpent, spentText, timeText, TimeAndCost} from './usage.js';
import type {RunUsage} from '../../factory/usage.js';
import {methodLabel} from './contract.js';
import {Tabs} from './tabs.js';
import {FailureSummary} from './failure.js';
import {canContinue, type Repair} from '../../factory/repair.js';
import {nextAction, repairAction, type Failure} from '../../factory/diagnosis.js';

type Signal = {label: string; value: string; tone: ThemeToken};
/** What became of a repair, from its own record. `run` is the run that built it. */
function repairStatus(run: string, repair: Repair | undefined, demo: boolean): {subtitle: string; next: string} {
  const check = 'Choose Check this repair'; const unchanged = 'Machina itself is unchanged.';
  if (!repair) return {subtitle: 'A repair changes Machina only after you apply it.', next: `${check} to see its state.`};
  if (basename(repair.run) !== basename(run)) return {subtitle: 'A later repair for the same failure replaced this one.', next: `${check} to see the later one.`};
  if (repair.undone) return {subtitle: 'It was applied and then undone. The previous files are back.', next: `${check} to see what it changed.`};
  if (repair.discarded) return {subtitle: `It was discarded. ${unchanged}`, next: 'Start again from the failed run if you still need it.'};
  if (repair.applied) return repair.applied.complete ? {subtitle: demo ? 'Applied to the stand-in.' : 'Applied to Machina.', next: `${check} to see its proof or undo it.`} : {subtitle: 'Applying it stopped partway.', next: `${check}, then undo it before anything else.`};
  if (repair.proof) return repair.proof.verdict === 'failed' ? {subtitle: `It did not pass the full proof. ${unchanged}`, next: `${check} to see what failed.`} : {subtitle: `The full proof has run. ${unchanged}`, next: `${check}, then decide whether to apply it.`};
  if (canContinue(repair)) return {subtitle: `It stopped before it was finished. The work so far is in Mirror, and ${unchanged}`, next: `${check}, then continue it, prove it as it is, or discard it.`};
  return {subtitle: `The full proof has not run yet, and ${unchanged}`, next: `${check}, then Prove the repair.`};
}
export function resultPresentation(report: RunReport, editing: boolean, repair?: Repair) {
  const noun = report.selfHeal ? 'Machina repair' : editing ? 'Update' : 'App creation';
  const external = Boolean(report.externalProject && report.buildPassed === null);
  const browserRound = Math.max(report.cycles_used, ...(report.browserEvidence ?? []).filter(record => record.stage === 'after').map(record => record.round));
  const browserChecked = Boolean(report.browserEvidence?.some(record => record.stage === 'after'));
  const browserRequested = Boolean(report.criteria?.some(criterion => criterion.verification === 'browser') || browserChecked || report.browserBlocker);
  const sourceOnly = external && !browserRequested;
  const browserCriteriaMet = Boolean(report.criteria?.length && report.criteria.every(criterion => criterion.verification === 'source' || (criterion.verification === 'browser' && !report.browserBlocker && report.browserEvidence?.some(record => !record.superseded && record.stage === 'after' && record.round === browserRound && record.criterionIds.includes(criterion.id) && record.outcome === 'passed' && record.purpose !== 'readiness') && !report.browserEvidence?.some(record => !record.superseded && record.stage === 'after' && record.round === browserRound && record.criterionIds.includes(criterion.id) && ['failed', 'blocked'].includes(record.outcome)))));
  const sourceCriteria = Boolean(report.criteria?.length && report.criteria.every(criterion => criterion.verification === 'source'));
  const verificationPending = isVerificationPending(report);
  const stale = report.workspaceMatchesBuild === false;
  const human = humanVerified(report); const confirmed = (report.confirmed ?? []).filter(item => isConfirmed(report, item.id));
  const checksFailed = Boolean(report.checks?.some(check => !check.passed));
  const reviewed = report.review?.status === 'accepted' && report.review.criteria.length > 0 && report.review.criteria.every(criterion => criterion.verdict === 'met');
  const accepted = human || report.status === 'agent_reviewed' && (report.buildPassed === true || (external && (sourceCriteria || browserCriteriaMet))) && reviewed && !stale && !checksFailed;
  const buildFailed = report.buildPassed === false;
  const tone: ThemeToken = accepted ? 'success' : report.status === 'interrupted' ? 'warning' : report.status === 'error' || buildFailed || checksFailed ? 'error' : 'warning';
  const title = verificationPending ? report.selfHeal ? 'Machina repair needs verification' : external ? 'Update needs verification' : 'Build ready · verification pending' : human ? `${noun} complete · ${plural(confirmed.length, 'check')} confirmed by you` : accepted ? `${noun} complete` : report.status === 'interrupted' ? `${noun} cancelled`
    : report.status === 'error' || buildFailed || checksFailed ? `${noun} failed` : `${noun} incomplete`;
  const saved = Boolean(report.reviewedSource || report.selfReported?.changed_files.length || (report.resumedFrom && report.selfReported?.status === 'ready_for_review'));
  const signals: Signal[] = [
    {label: 'Implementation', value: saved ? 'Source saved' : 'Not confirmed', tone: saved ? 'success' : 'muted'},
    ...(!external ? [{label: 'Build', value: report.buildPassed === null ? 'Not checked' : buildFailed ? 'Failed'
      : stale ? 'Passed for a previous snapshot' : report.workspaceMatchesBuild === true ? 'Passed for current source' : 'Passed for last checked snapshot',
      tone: buildFailed ? 'error' as const : report.buildPassed ? 'success' as const : 'muted' as const}] : []),
  ];
  for (const check of report.checks ?? []) {
    if (check.kind === 'build') continue;
    signals.push({label: check.kind === 'test' ? 'Focused tests' : 'Typecheck', value: check.passed ? stale ? 'Passed for checked snapshot' : 'Passed' : 'Failed', tone: check.passed ? 'success' : 'error'});
  }
  if (browserRequested) {
    const current = report.browserEvidence?.filter(record => !record.superseded && record.stage === 'after' && record.round === browserRound) ?? [];
    const count = (outcome: string) => current.filter(record => record.purpose !== 'readiness' && record.outcome === outcome).length;
    signals.push({label: 'Browser', value: report.browserBlocker ? report.browserBlocker : !browserChecked ? 'Not checked' : `${count('passed')} assertions passed${count('failed') ? ` · ${count('failed')} failed` : ''}${count('blocked') ? ` · ${count('blocked')} blocked` : ''}`, tone: accepted ? 'success' : 'warning'});
  }
  if (stale) signals.push({label: 'Latest edits', value: 'Not checked since the last build', tone: 'warning'});
  const met = report.review?.criteria.filter(criterion => criterion.verdict === 'met').length ?? 0;
  const uncertain = report.review?.criteria.filter(criterion => criterion.verdict === 'uncertain').length ?? 0;
  const unmet = report.review?.criteria.filter(criterion => criterion.verdict === 'unmet').length ?? 0;
  signals.push({label: 'Review', value: !report.review ? 'Not completed' : human ? `${met}/${report.review.criteria.length} met by the reviewer` : accepted ? `${sourceOnly ? 'Source reviewed' : 'Accepted'} · ${met}/${report.review.criteria.length} criteria met`
    : verificationPending ? `Awaiting evidence · ${met}/${report.review.criteria.length} met`
    : `Incomplete · ${met}/${report.review.criteria.length} met${uncertain ? ` · ${uncertain} uncertain` : ''}${unmet ? ` · ${unmet} unmet` : ''}`,
    tone: accepted ? 'success' : 'warning'});
  for (const [index, item] of confirmed.entries()) signals.push({label: index ? '' : 'Confirmed', value: confirmedText(item), tone: 'success'});
  if (report.confirmationLapsed) signals.push({label: 'Confirmed', value: 'Your earlier check no longer counts: the source has changed', tone: 'warning'});
  // Name what was missing. Saying the browser failed when every assertion passed would send the operator the wrong way.
  const sourceGap = verificationPending && Boolean(report.review) && report.review!.criteria.filter(criterion => criterion.verdict === 'uncertain').every(criterion => criterion.gap === 'source');
  const subtitle = human ? 'You confirmed what the review could not prove. The reviewer\'s own verdicts are unchanged.' : sourceGap && external ? 'The change is saved. The reviewer found no defect, but lacked the source to prove every check.' : external && !sourceOnly ? report.browserBlocker && !report.review ? 'Browser evidence is incomplete. Verification stopped before formal review.' : report.status === 'limit_reached' ? 'The run reached a limit before verification could finish. Your source edits are retained.' : accepted ? 'Source review and browser verification accepted the change. No builds or tests were run.' : 'Browser verification did not establish every required behavior.' : sourceOnly ? accepted ? 'The agent reviewed the implementation. No builds or tests were run.' : 'Source review only; Machina does not run this project.' : verificationPending ? 'The implementation builds. Outstanding checks need evidence before acceptance.' : accepted ? 'The build passed and the agent review accepted the work.'
    : stale ? 'A checked build is available, but newer edits still need verification.'
    : report.buildPassed ? 'The build passed; the full request is not yet accepted.'
    : saved ? 'Your source is preserved; this run did not produce an accepted build.' : 'This run stopped before a build could be verified.';
  const next = human ? report.build ? 'Preview the app, or continue with the next change.' : 'Review the changes in your project.' : sourceGap && external ? 'Open View pending checks to read what is unproven, and confirm it if you checked it yourself.' : external && !sourceOnly ? accepted ? 'Review the recorded browser evidence in details.' : 'Open details for the browser observations and blockers.' : sourceOnly ? accepted ? 'Review the changes in your project.' : verificationPending ? 'Open View pending checks for the missing source evidence.' : 'Continue editing, or open details for the review evidence.' : verificationPending ? 'Preview the build, then open View pending checks.' : report.buildPassed && report.build ? stale ? 'Preview the checked build, or continue editing the latest source.'
    : accepted ? 'Preview the app to inspect its behavior.' : 'Preview the build and address the outstanding checks.'
    : saved ? 'Continue from the saved source; open details for the failure evidence.' : 'Open details to inspect the blocker before trying again.';
  // A repair is only a candidate until Machina has proven it, whatever the agents say.
  if (report.selfHeal) {
    const status = repairStatus(report.runDirectory, repair, Boolean(report.demo)); const built = report.status === 'agent_reviewed'; const notes = report.notes?.length ?? 0;
    if (built && notes) signals[signals.length - 1] = {label: 'Review', value: `${met}/${report.review!.criteria.length} criteria met · ${notes} noted for you`, tone: 'warning'};
    if (report.trial) signals.push({label: 'Free checks', value: report.trial.summary, tone: report.trial.passed ? 'success' : 'error'});
    return {title: built ? 'Repair built in Mirror' : 'Repair not finished', tone: built ? 'success' as const : tone, subtitle: status.subtitle, signals,
      next: built ? status.next : repairAction, accepted: built, stale, verificationPending: false};
  }
  return {title, tone, subtitle, signals, next, accepted, stale, verificationPending};
}
const compact = (value: string, maximum = 220) => {const text = terminalText(value).replace(/\s+/g, ' ').trim(); return text.length > maximum ? text.slice(0, maximum - 1) + '…' : text;};

export function ResultSummary({report, editing, usage, failure, repair, noColor = false}: {report: RunReport; editing: boolean; repair?: Repair; usage?: RunUsage; failure?: Failure; noColor?: boolean}) {
  const result = resultPresentation(report, editing, repair);
  return <Box flexDirection="column" marginY={1}>
    <Box borderStyle="round" borderColor={textStyle(result.tone, noColor).color} flexDirection="column" paddingX={1}>
      <Text bold {...textStyle(result.tone, noColor)}>{result.title}</Text>
      <Text>{result.subtitle}</Text>
    </Box>
    <Box flexDirection="column" marginY={1}>
      {result.signals.map(signal => <Text key={signal.label}><Text bold>{signal.label.padEnd(16)}</Text><Text {...textStyle(signal.tone, noColor)}>{signal.value}</Text></Text>)}
      <Text><Text bold>{'Took'.padEnd(16)}</Text>{[timeText(report, usage), spentText(reportSpent(report), report.demo), report.cycles_used > 0 && plural(report.cycles_used, 'round')].filter(Boolean).join(' · ')}</Text>
    </Box>
    {!result.accepted && <Text {...textStyle(result.tone, noColor)}>Needs attention: {result.verificationPending ? report.externalProject ? `${plural(openChecks(report).length, 'check lacks', 'checks lack')} evidence. Open pending checks to read and confirm.` : `${plural(openChecks(report).length, 'check needs', 'checks need')} evidence. Verify before requesting further code changes.` : compact(report.reason.replace(/^Builder blocked:\s*/, ''))}</Text>}
    {failure && !humanVerified(report) && <FailureSummary failure={failure} noColor={noColor}/>}
    {result.accepted && !report.selfHeal && !report.browserEvidence?.length && <Text {...textStyle('muted', noColor)}>Agent review does not independently verify browser behavior.</Text>}
    <Text {...textStyle('input', noColor)}>Next: {failure && !report.selfHeal && !humanVerified(report) ? nextAction(failure) : result.next}</Text>
  </Box>;
}

/** `confirmed` is the operator's own check, shown beside the reviewer's verdict and never instead of it. */
export type Criterion = {id: string; title: string; description: string; method: string; verdict: string; evidence: string; gap?: string; confirmed?: Confirmation; confirmable: boolean};
export const confirmedText = ({id, t, note}: Confirmation) => [`${id} by you`, new Date(t).toLocaleDateString('en-US', {month: 'short', day: 'numeric'}), note && `"${compact(note, 120)}"`].filter(Boolean).join(' · ');
const verdictOrder = ['unmet', 'uncertain', 'met'];
export function reviewedCriteria(report: RunReport, details: RunDetails): Criterion[] {
  const reviewed = new Map(report.review?.criteria.map(c => [c.id, c]));
  const confirmable = confirmableChecks(report);
  const known = details.criteria.length ? details.criteria : [...reviewed.keys()].map(id => ({id, title: '', description: '', method: ''}));
  return known.map(({id, title = '', description, method}) => {
    const review = reviewed.get(id);
    return {id, title, method, verdict: review?.verdict ?? 'not reviewed', evidence: review?.evidence ?? '', gap: review?.gap, confirmable: confirmable.includes(id), confirmed: isConfirmed(report, id) ? report.confirmed!.find(item => item.id === id) : undefined,
      description: description || report.verificationNeeded?.find(check => check.id === id)?.description || ''};
  }).sort((a, b) => verdictOrder.indexOf(a.verdict) - verdictOrder.indexOf(b.verdict)); // stable: contract order is kept within each group
}
export const needsAttention = (criterion: Criterion) => !criterion.confirmed && (criterion.verdict === 'unmet' || criterion.verdict === 'uncertain');

const tabs = ['Plan', 'What happened', 'Criteria', 'Time and cost', 'Files'] as const;
type DetailPage = {tab: typeof tabs[number]; criteria: Criterion[]};
/** The plan a run started from, shown before its result. */
export type PlanBefore = {summary: string; plan?: ChangePlan};
/** Criteria that need attention also show evidence, so a long list continues on another page. */
export function detailPages(report: RunReport, details: RunDetails, before?: PlanBefore): DetailPage[] {
  const pages: Criterion[][] = [[]]; let used = 0;
  for (const criterion of reviewedCriteria(report, details)) {
    const size = needsAttention(criterion) ? 4 : 1;
    if (used + size > 14) {pages.push([]); used = 0;}
    pages.at(-1)!.push(criterion); used += size;
  }
  return [...(before ? Array.from({length: pastPlanPages(before.plan)}, () => ({tab: tabs[0], criteria: []})) : []), {tab: tabs[1], criteria: []}, ...pages.map(criteria => ({tab: tabs[2], criteria})), {tab: tabs[3], criteria: []}, {tab: tabs[4], criteria: []}];
}

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;
// Agents tend to state the actual gap last, so keep the end as well as the start.
const evidenceText = (value: string) => {const text = compact(value, Infinity); return text.length <= 240 ? text : `${text.slice(0, 80).trimEnd()} … ${text.slice(-155).trimStart()}`;};
function headline(report: RunReport, details: RunDetails): {text: string; tone: ThemeToken} {
  const {accepted, stale, verificationPending, tone} = resultPresentation(report, false);
  const rounds = details.rounds.length;
  const outcome = humanVerified(report) ? `Complete · ${plural(report.confirmed!.length, 'check')} confirmed by you` : accepted ? `Accepted after ${plural(rounds, 'round')}`
    : verificationPending ? report.externalProject ? report.criteria?.some(criterion => criterion.verification === 'browser') ? 'Browser verification · waiting for evidence' : 'Source review · waiting for evidence' : 'Built · waiting for evidence'
    : report.status === 'interrupted' ? 'Cancelled'
    : stale ? 'Newer edits not checked'
    : `Not accepted · stopped ${rounds ? `after ${plural(rounds, 'round')}` : 'before any check'}`;
  return {tone, text: [details.name, outcome, timeText(report, details.usage), spentText(reportSpent(report), report.demo)].filter(Boolean).join(' · ')};
}
const limitReached = (report: RunReport) => report.status === 'limit_reached' && report.cycles_used >= report.cycles_limit;
function stopReason(report: RunReport): string {
  if (isVerificationPending(report) && report.externalProject && !report.review) return report.reason;
  if (isVerificationPending(report)) return `${report.externalProject ? 'Source was reviewed, but' : 'The build works, but'} ${plural(openChecks(report).length, 'criterion needs', 'criteria need')} evidence that Machina could not collect. See Criteria.`;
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
    if (humanVerified(report)) return `complete, ${plural(report.confirmed!.length, 'check')} confirmed by you`;
    if (report.status === 'agent_reviewed') return `accepted, ${total} of ${total} criteria met`;
    if (isVerificationPending(report) && report.externalProject && !report.review) return report.reason;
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
        {report.browserEvidence?.some(record => !record.superseded && record.round === round.number && record.stage === 'after') && <Box paddingLeft={10}><Text>Browser: {report.browserEvidence.filter(record => !record.superseded && record.round === round.number && record.stage === 'after' && record.outcome === 'passed' && record.purpose !== 'readiness').length} assertions passed · observations: browser-{round.number}-after.yml</Text></Box>}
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

const marks: Record<string, {mark: string; tone: ThemeToken}> = {met: {mark: '✔', tone: 'success'}, unmet: {mark: '✖', tone: 'error'}, uncertain: {mark: '?', tone: 'warning'}};
export const verdictMark = ({verdict, confirmed}: Criterion) => confirmed ? marks.met : marks[verdict] ?? {mark: '·', tone: 'muted' as const};
function CriteriaPage({report, details, criteria, noColor}: {report: RunReport; details: RunDetails; criteria: Criterion[]; noColor: boolean}) {
  const methods = new Set(details.criteria.map(c => c.method));
  return <>
    {!criteria.length && <Text>No criteria were written before the run stopped.</Text>}
    {criteria.map(criterion => {
      const {mark, tone} = verdictMark(criterion);
      return <Box key={criterion.id} flexDirection="column">
        <Box>
          <Box width={9} flexShrink={0}><Text {...textStyle(tone, noColor)}>{mark} {terminalText(criterion.id)}</Text></Box>
          <Box flexGrow={1} flexShrink={1}><Text wrap={needsAttention(criterion) ? 'wrap' : 'truncate-end'}>{compact(criterion.title || criterion.description || criterion.evidence)}</Text></Box>
          <Box marginLeft={2} flexShrink={0}><Text {...textStyle('muted', noColor)}>{criterion.confirmed ? 'confirmed by you' : methodLabel[criterion.method] ?? ''}</Text></Box>
        </Box>
        {needsAttention(criterion) && criterion.description && <Box paddingLeft={9}><Text {...textStyle(tone, noColor)}>{criterion.verdict === 'unmet' ? 'Not met' : 'Not proven'}: {evidenceText(criterion.evidence)}</Text></Box>}
      </Box>;
    })}
    <Box flexDirection="column" marginTop={1}>
      {!report.review && criteria.length > 0 && <Text {...textStyle('muted', noColor)}>The run stopped before these were reviewed.</Text>}
      {criteria.length > 0 && <Text {...textStyle('muted', noColor)}>Choose Read checks in full for the whole wording and evidence.</Text>}
      {methods.has('test') && <Text {...textStyle('muted', noColor)}>Tests were written by the Builder and run by the factory.</Text>}
      {methods.has('source') && <Text {...textStyle('muted', noColor)}>"Source review" means an agent read the code; nothing was run.</Text>}
    </Box>
  </>;
}

function FilesPage({report, logged, diagnosed, noColor}: {report: RunReport; logged: boolean; diagnosed: boolean; noColor: boolean}) {
  const home = homedir();
  const short = (path: string) => terminalText(path === home || path.startsWith(home + '/') ? '~' + path.slice(home.length) : path);
  const inRun = (path: string) => terminalText(relative(report.runDirectory, path) || '.');
  const hasSource = Boolean(report.reviewedSource || report.selfReported);
  const same = report.workspaceMatchesBuild === true;
  return <>
    <Text {...textStyle('input', noColor)}>{short(report.runDirectory)}</Text>
    <Box flexDirection="column" marginTop={1}>
      {hasSource && <Row label={same ? 'App source' : 'Latest source'}><Text>{report.externalProject ? short(report.latestWorkspace) : inRun(report.latestWorkspace)}/{report.workspaceMatchesBuild === false ? '   not checked since it changed' : ''}</Text></Row>}
      {!same && report.reviewedSource && <Row label="Checked source"><Text>{inRun(report.reviewedSource)}/</Text></Row>}
      {report.build && <Row label="Built app"><Text>{inRun(report.build)}/</Text></Row>}
      {report.externalProject && <Row label="Project"><Text>{short(report.externalProject)}</Text></Row>}
      {report.resumedFrom && <Row label="Resumes"><Text>{short(report.resumedFrom)}</Text></Row>}
      {report.baseApp && <Row label="Improves"><Text>{short(report.baseApp.runDirectory)}</Text></Row>}
      {report.sourceChanges && <Row label="Files changed"><Text>{report.sourceChanges.added.length} added · {report.sourceChanges.modified.length} modified · {report.sourceChanges.removed.length} removed</Text></Row>}
      {report.changePlan && <Row label="Change plan"><Text>change-plan.yml</Text></Row>}
      {report.usage?.calls.some(call => call.stage === 'chat') && <Row label="Chat"><Text>{'chat/chat.yml'.padEnd(19)}what you discussed, and the brief</Text></Row>}
      <Row label="Conversation"><Text>{inRun(report.transcript).padEnd(19)}every handoff, with links to prompts</Text></Row>
      {report.browserEvidence?.length ? <Row label="Browser evidence"><Text>browser-*.yml and browser/*.png</Text></Row> : null}
      <Row label="Full report"><Text>{inRun(report.report).padEnd(19)}limits, cost and all evidence</Text></Row>
      {report.confirmed && <Row label="Your checks"><Text>{'confirmed.yml'.padEnd(19)}what you confirmed yourself</Text></Row>}
      {logged && <Row label="Run log"><Text>{'events.jsonl'.padEnd(19)}every step and original error</Text></Row>}
      {diagnosed && <Row label="Diagnosis"><Text>{'failure.yml'.padEnd(19)}cause, evidence and next step</Text></Row>}
    </Box>
  </>;
}

/** Beside the plan, what happened is its result; the shorter name also keeps five names on one line. */
const tabName = (tab: string) => tab === 'What happened' ? 'Result' : tab;
export function ResultDetails({report, details, page, before, columns = 100, logged = false, diagnosed = false, noColor = false}: {report: RunReport; details: RunDetails; page: number; /** Adds the plan as the first page. */ before?: PlanBefore; columns?: number; logged?: boolean; diagnosed?: boolean; noColor?: boolean}) {
  const pages = detailPages(report, details, before); const current = pages[Math.min(page, pages.length - 1)];
  const parts = pages.filter(item => item.tab === current.tab);
  const title = headline(report, details);
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle(title.tone, noColor)}>{terminalText(title.text)}</Text>
    <Tabs names={before ? tabs.map(tabName) : tabs.slice(1)} current={before ? tabName(current.tab) : current.tab} part={parts.length > 1 ? `${parts.indexOf(current) + 1}/${parts.length}` : undefined} noColor={noColor}/>
    {current.tab === 'Plan' && before ? <PastPlan plan={before.plan} summary={before.summary} page={parts.indexOf(current)} columns={columns} noColor={noColor}/>
      : current.tab === 'What happened' ? <WhatHappened report={report} details={details} noColor={noColor}/>
      : current.tab === 'Criteria' ? <CriteriaPage report={report} details={details} criteria={current.criteria} noColor={noColor}/>
      : current.tab === 'Time and cost' ? <TimeAndCost report={report} usage={details.usage} noColor={noColor}/>
      : <FilesPage report={report} logged={logged} diagnosed={diagnosed} noColor={noColor}/>}
  </Box>;
}
