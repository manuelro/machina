import {homedir} from 'node:os';
import {basename} from 'node:path';
import {Box, Text} from 'ink';
import type {RunReport} from '../../factory/controller.js';
import type {ProjectOverview} from '../../factory/project-overview.js';
import {humanVerified, isVerificationPending} from '../../factory/review-outcome.js';
import {needsAttention, resultPresentation, verdictMark, type Criterion} from './result.js';
import {oneLine} from './terminal_text.js';
import {textStyle, type ThemeToken} from './theme.js';

const short = (text: string, limit = 200) => {const line = oneLine(text); return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;};
const tilde = (path: string) => {const home = homedir(); return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;};

/** Where the last change stands now, in one line. It never says more than the review or the operator established. */
function standing(report: RunReport): {mark: string; text: string; tone: ThemeToken} {
  const {accepted, title, tone, stale} = resultPresentation(report, Boolean(report.baseApp || report.externalProject));
  const total = report.review?.criteria.length; const met = report.review?.criteria.filter(item => item.verdict === 'met').length;
  const checks = total ? `${met} of ${total} checks met${humanVerified(report) ? ' by the reviewer' : ''}` : 'not reviewed'; const newer = stale ? ' · newer edits are not checked' : '';
  if (accepted) return {mark: '✔', tone, text: `Complete${humanVerified(report) ? ' · confirmed by you' : ''} · ${checks}`};
  if (isVerificationPending(report)) return {mark: '?', tone, text: `${report.externalProject ? 'Saved in your project' : 'Built'} · ${checks}${newer}`};
  return {mark: tone === 'error' ? '✖' : '■', tone, text: `${title} · ${checks}${newer}`};
}
/** Why the open checks are open. A check without evidence is not a defect, and the two must not read alike. */
function openReason(open: Criterion[]): string {
  if (open.some(item => item.verdict === 'unmet')) return open.length === 1 ? 'The reviewer found that this is not met' : 'The reviewer found that at least one is not met';
  const every = (gap: string) => open.every(item => item.gap === gap);
  return `No defect found; ${every('source') ? 'the reviewer lacked some of the source' : every('browser') ? 'it was not proven in a browser' : every('tests') ? 'no test proves it' : 'the evidence was not enough'}`;
}

/** A saved project: what it is and where it stands now. What was written before the work is one step away, labelled as such. */
export function ProjectHome({project, report, name, criteria, noColor}: {project: ProjectOverview; report: RunReport; name: string; criteria: Criterion[]; noColor: boolean}) {
  const now = standing(report); const open = criteria.filter(needsAttention); const {accepted} = resultPresentation(report, false);
  const about = [report.externalProject && tilde(report.externalProject), project.stack.slice(0, 4).join(', ')].filter(Boolean).join(' · ');
  const field = (label: string, children: React.ReactNode) => <Box marginTop={1}><Box width={15} flexShrink={0}><Text bold>{label}</Text></Box><Box flexDirection="column" flexGrow={1} flexShrink={1}>{children}</Box></Box>;
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>{oneLine(report.externalProject ? basename(report.externalProject) : name || 'Saved app')}</Text>
    {about && <Text wrap="truncate-middle" {...textStyle('muted', noColor)}>{oneLine(about)}</Text>}
    {project.note && <Text {...textStyle('warning', noColor)}>{oneLine(project.note)}</Text>}
    {field(report.externalProject || report.baseApp ? 'Last change' : 'First version', <>
      <Text>{short(project.title ?? project.summary)}</Text>
      <Text {...textStyle(now.tone, noColor)}>{now.mark} {now.text}</Text>
      {report.confirmationLapsed && <Text {...textStyle('warning', noColor)}>Your earlier check no longer counts: the source has changed</Text>}
    </>)}
    {!accepted && field(open.length ? 'Still open' : 'Why', open.length ? <>
      {open.slice(0, 3).map(item => {const {mark, tone} = verdictMark(item); return <Text key={item.id} wrap="truncate-end">{open.length > 1 && <Text {...textStyle(tone, noColor)}>{mark} </Text>}{oneLine(item.title || item.description || item.id)}</Text>;})}
      {open.length > 3 && <Text {...textStyle('muted', noColor)}>and {open.length - 3} more</Text>}
      <Text {...textStyle('muted', noColor)}>{openReason(open)}</Text>
    </> : <Text>{short(report.reason.replace(/^Builder blocked:\s*/, ''))}</Text>)}
  </Box>;
}
