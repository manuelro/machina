import type React from 'react';
import {Box, Text} from 'ink';
import {cameBack, nextAction, type Cause, type Failure} from '../../factory/diagnosis.js';
import type {RunRecords} from '../../factory/run-records.js';
import {textRows} from './fit.js';
import {basename} from 'node:path';
import {sourceFailure} from '../../factory/diagnosis.js';
import type {MissingPiece, PieceState, SourceGap} from '../../factory/review-source.js';
import {MAX_SOURCE_RETRIEVALS} from '../../factory/run-files.js';
import {overLimit, postmortemLines, type Postmortem} from '../../factory/postmortem.js';
import {SELF_HEAL_BRIEF, testText, type HealRecords, type SelfHealAttempt} from '../../factory/self-heal.js';
import {textStyle} from './theme.js';
import {terminalText} from './terminal_text.js';

export const causeText: Record<Cause, string> = {machina_bug: 'An error in Machina', environment: 'This computer or the project setup', app_defect: 'The app failed a factory check', missing_context: 'The reviewer was not given source it needed',
  agent_runtime: 'The agent CLI or its reply', limit: 'A limit was reached', unknown: 'Not established by the evidence'};
/** The free diagnosis: what stopped the run, what to do, and where to look. */
export function FailureSummary({failure, noColor}: {failure: Failure; noColor: boolean}) {
  return <Box flexDirection="column">
    <Text><Text bold>{'Cause'.padEnd(16)}</Text><Text {...textStyle('warning', noColor)}>{causeText[failure.cause]}{failure.seen_before ? ` · seen ${failure.seen_before} ${failure.seen_before === 1 ? 'time' : 'times'} before` : ''}{cameBack(failure) ? ' · returned after a fix' : ''}</Text></Text>
    <Text {...textStyle('muted', noColor)}>{' '.repeat(16)}Choose View diagnosis and log for the details.</Text>
    {failure.feedback && <Text><Text bold>{'Your feedback'.padEnd(16)}</Text>{terminalText(failure.feedback)}</Text>}
  </Box>;
}
/** What each evidence file holds, so that its name is worth something. */
const fileText: [RegExp, string][] = [[/^bundle-/, 'which source the reviewer received, and what was left out'], [/^review-/, "the reviewer's verdict on each criterion"], [/^browser-capture-/, 'what Chromium observed'], [/^check-.*\.log$/, 'output of the failed check'],
  [/^check-/, 'results of the factory checks'], [/^call-/, 'raw output of the agent call'], [/^events\.jsonl/, 'the run log'], [/^report\.yml/, 'the full report']];
export type RecordPage = {kind: 'diagnosis'} | {kind: 'log'; lines: RunRecords['log']; part: number; parts: number};
const stepWidth = 18; const timeWidth = 10;
/** The diagnosis, when there is one, then the log in pages that fit the terminal. */
export function recordPages(records: RunRecords, columns: number, rows: number): RecordPage[] {
  const limit = Math.max(6, rows - 14); const chunks: RunRecords['log'][] = [[]]; let used = 0;
  for (const line of records.log) {
    const size = Math.min(limit, textRows(line.text, Math.max(20, columns - 2 - timeWidth - stepWidth)));
    if (used + size > limit && chunks.at(-1)!.length) {chunks.push([]); used = 0;}
    chunks.at(-1)!.push(line); used += size;
  }
  return [...(records.failure ? [{kind: 'diagnosis' as const}] : []), ...chunks.map((lines, index) => ({kind: 'log' as const, lines, part: index + 1, parts: chunks.length}))];
}
const Field = ({label, children}: {label: string; children: React.ReactNode}) =>
  <Box><Box width={16} flexShrink={0}><Text bold>{label}</Text></Box><Box flexGrow={1} flexShrink={1} flexDirection="column">{children}</Box></Box>;
const short = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
export function RecordsView({records, directory, page, columns, rows, noColor}: {records: RunRecords; directory: string; page: number; columns: number; rows: number; noColor: boolean}) {
  const pages = recordPages(records, columns, rows); const current = pages[Math.min(page, pages.length - 1)]; const {failure} = records;
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>{current.kind === 'diagnosis' ? 'Diagnosis' : `Run log${current.parts > 1 ? ` ${current.part}/${current.parts}` : ''}`}<Text {...textStyle('muted', noColor)}>{pages.length > 1 ? `   ←/→ ${current.kind === 'diagnosis' ? 'run log' : failure ? 'diagnosis and log' : 'more'}` : ''}</Text></Text>
    <Box flexDirection="column" marginTop={1}>
      {current.kind === 'diagnosis' && failure ? <>
        <Field label="Cause"><Text {...textStyle('warning', noColor)}>{causeText[failure.cause]}{failure.seen_before ? ` · seen ${failure.seen_before} times before` : ''}</Text></Field>
        {failure.detail ? <Field label="Details">{failure.detail.split('\n').slice(0, 8).map((text, index) => <Text key={index}>{terminalText(short(text, 300))}</Text>)}</Field>
          : <Field label="Details"><Text>{terminalText(short(failure.error.replace(/\s+/g, ' '), 500))}</Text></Field>}
        {!!failure.contributing.length && <Field label="Also"><Text>{failure.contributing.map(cause => causeText[cause]).join(' · ')}</Text></Field>}
        {records.open.slice(0, 4).map((item, index) => <Field key={item.id} label={index ? '' : 'Not delivered'}>
          <Text>{terminalText(`${item.id} ${item.state === 'wrong' ? 'not met' : 'not proven'}: ${short(item.description, 160)}`)}</Text>
          {item.reviewer && <Text {...textStyle('muted', noColor)}>{terminalText(`Reviewer: ${item.reviewer.length > 330 ? `${item.reviewer.slice(0, 60)} … ${item.reviewer.slice(-260)}` : item.reviewer}`)}</Text>}
        </Field>)}
        {records.open.length > 4 && <Field label=""><Text>and {records.open.length - 4} more</Text></Field>}
        {failure.feedback && <Field label="Your feedback"><Text>{terminalText(failure.feedback)}</Text></Field>}
        <Field label="Next"><Text {...textStyle('input', noColor)}>{nextAction(failure)}</Text></Field>
        <Field label="Postmortem"><Text>{records.postmortem ? 'Written. Choose View postmortem.' : records.offerPostmortem ? 'Available. Choose Create postmortem; it asks before spending anything.' : `Not offered: ${records.noPostmortem}.`}</Text></Field>
        {records.heal && <Field label="Machina repair"><Text>{records.heal.fixed ? `Not needed: ${records.heal.fixed}.` : records.heal.decision ? decisionText(records.heal) : records.heal.options ? 'Options are ready. Choose Machina repair options.' : 'Available, because Machina itself may be at fault. Choose Machina repair options.'}</Text></Field>}
        <Field label="Files">{failure.evidence.slice(0, 5).map(name => <Text key={name}>{terminalText(name)}<Text {...textStyle('muted', noColor)}>{` · ${fileText.find(([pattern]) => pattern.test(name))?.[1] ?? 'saved evidence'}`}</Text></Text>)}</Field>
      </> : current.kind === 'log' ? current.lines.map((line, index) => <Box key={index}>
        <Box width={timeWidth} flexShrink={0}><Text {...textStyle('muted', noColor)}>{line.time}</Text></Box>
        <Box width={stepWidth} flexShrink={0}><Text {...textStyle('muted', noColor)}>{terminalText(line.step)}</Text></Box>
        <Box flexGrow={1} flexShrink={1}><Text {...textStyle(line.failed ? 'error' : 'text', noColor)}>{line.failed ? '✖ ' : ''}{terminalText(line.text)}</Text></Box>
      </Box>) : null}
    </Box>
    <Box marginTop={1}><Text {...textStyle('muted', noColor)}>{terminalText(directory)}</Text></Box>
  </Box>;
}
const listed = (items: string[], most = 6) => items.length > most ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', ');
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
function gapText({counts, files}: SourceGap): {label: string; text: string} {
  const states = Object.entries(counts) as [PieceState, number][]; const total = states.reduce((sum, [, count]) => sum + count, 0);
  const [only] = states; const from = files ? ` from ${plural(files, 'file')}` : '';
  return states.length === 1 ? {label: `${only[0][0].toUpperCase()}${only[0].slice(1)}`, text: `${plural(total, 'piece')} of code${only[0] === 'not found' ? '' : from}${only[0] === 'never sent' ? ' · all found in your project' : ''}`}
    : {label: 'Missing code', text: states.map(([state, count]) => `${count} ${state}`).join(' · ')};
}
/** Asks before the paid call, in facts short enough to scan. The exact source that was missing has its own page. */
export function HealQuestion({records, fixed, checking, resumable, demo, noColor}: {records: RunRecords; fixed?: string; checking: boolean; resumable: boolean; demo: boolean; noColor: boolean}) {
  const {failure, gap, heal} = records; const decided = heal?.decision?.choice;
  if (fixed) return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('success', noColor)}>No repair needed</Text>
    <Box flexDirection="column" marginTop={1}>
      <Field label="Already fixed"><Text>{terminalText(fixed)}</Text></Field>
      <Field label="Next"><Text {...textStyle('input', noColor)}>{resumable ? 'Resume verification' : 'Run the request again'}</Text></Field>
    </Box>
  </Box>;
  const wrong = failure?.undelivered.filter(item => item.state === 'wrong').map(item => item.id) ?? []; const unproven = failure?.undelivered.filter(item => item.state !== 'wrong').map(item => item.id) ?? [];
  const clean = !wrong.length && failure?.cause === 'missing_context' && !failure.contributing.includes('app_defect');
  const happened = !failure ? '' : failure.kind === 'source_requests_used' && gap ? `The reviewer ran out of source requests (${gap.used} of ${MAX_SOURCE_RETRIEVALS} used)` : sourceFailure(failure.kind) ? failure.error : causeText[failure.cause];
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>Find out why Machina stopped short?</Text>
    <Box flexDirection="column" marginTop={1}>
      {failure && <Field label="What happened"><Text {...textStyle('warning', noColor)}>{terminalText(happened)}</Text></Field>}
      {failure && !sourceFailure(failure.kind) && <Field label="Error"><Text wrap="truncate-end">{terminalText(short(failure.error.replace(/\s+/g, ' '), 300))}</Text></Field>}
      {!!wrong.length && <Field label="Not met"><Text>{listed(wrong)}</Text></Field>}
      {!!unproven.length && <Field label="Still open"><Text>{listed(unproven)}{clean && <Text {...textStyle('muted', noColor)}> · no defect found</Text>}</Text></Field>}
      {gap && <Field label={gapText(gap).label}><Text>{gapText(gap).text}</Text></Field>}
      {decided && <Field label="Your choice"><Text {...textStyle('muted', noColor)}>{decided === 'declined' ? 'You declined this earlier' : `Your own change, saved in ${SELF_HEAL_BRIEF}`}</Text></Field>}
    </Box>
    <Box marginTop={1}><Text {...textStyle('muted', noColor)}>{checking ? 'Checking for free whether this is already fixed…' : `Diagnosing changes no code.${demo ? ' In the demo, the reply is scripted.' : ''}`}</Text></Box>
  </Box>;
}
/** Pages of what the reviewer still needed, as many rows as fit. */
export function missingPages(gap: SourceGap | undefined, rows: number): MissingPiece[][] {
  const size = Math.max(5, rows - 16); const pages: MissingPiece[][] = []; for (let at = 0; at < (gap?.pieces.length ?? 0); at += size) pages.push(gap!.pieces.slice(at, at + size));
  return pages.length ? pages : [[]];
}
export function MissingSourceView({gap, page, rows, columns, noColor}: {gap?: SourceGap; page: number; rows: number; columns: number; noColor: boolean}) {
  const pages = missingPages(gap, rows); const at = Math.min(page, pages.length - 1); const shown = pages[at];
  // A file name is enough unless two of the files share it.
  const paths = new Map<string, Set<string>>(); for (const {path} of gap?.pieces ?? []) paths.set(basename(path), (paths.get(basename(path)) ?? new Set()).add(path));
  const file = ({path, name}: MissingPiece) => !path ? name : paths.get(basename(path))!.size > 1 ? path : basename(path);
  const width = Math.min(Math.max(...shown.map(piece => file(piece).length), 10) + 2, Math.max(20, columns - 38));
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>What the reviewer still needed{pages.length > 1 && <Text {...textStyle('muted', noColor)}>   ←/→ page {at + 1}/{pages.length}</Text>}</Text>
    <Box flexDirection="column" marginTop={1}>{shown.map((piece, index) => {
      const before = shown[index - 1]; const sameId = before?.id === piece.id; const sameFile = sameId && file(before) === file(piece);
      return <Box key={index}>
        <Box width={8} flexShrink={0}><Text bold>{sameId ? '' : terminalText(piece.id)}</Text></Box>
        <Box width={width} flexShrink={0} marginRight={2}><Text wrap="truncate-middle">{sameFile ? '' : terminalText(file(piece))}</Text></Box>
        <Box width={14} flexShrink={0}><Text>{piece.lines}</Text></Box>
        <Text {...textStyle(piece.state === 'already sent' ? 'muted' : 'warning', noColor)}>{piece.state}</Text>
      </Box>;
    })}</Box>
  </Box>;
}
/** What became of an earlier assessment, in one line. */
export function attemptText({decision, options, repair}: SelfHealAttempt): string {
  const choice = !decision ? 'You chose nothing.' : decision.choice === 'declined' ? 'You declined.' : decision.choice === 'own' ? 'You wrote your own change.' : `You chose option ${decision.option}: ${options?.options[decision.option! - 1]?.title ?? ''}.`;
  return repair ? `${choice} Its repair ${({proven: 'was proven', test_only: 'passed its tests', failed: 'failed its tests', unproven: 'was not proven'} as Record<string, string>)[repair.verdict ?? ''] ?? 'was never proven'}, then you ${repair.state === 'undone' ? 'undid' : 'discarded'} it.` : choice;
}
function decisionText({decision, options}: Pick<HealRecords, 'options' | 'decision'>): string {
  if (!decision) return '';
  return decision.choice === 'declined' ? 'You declined the options.' : `You chose ${decision.choice === 'own' ? 'your own change' : `option ${decision.option}: ${options?.options[decision.option! - 1]?.title ?? ''}`}. The request is in ${SELF_HEAL_BRIEF}.`;
}
/** One option per page, so each can be read in full. */
export function SelfHealView({heal, page, earlier, demo = false, noColor}: {heal: Pick<HealRecords, 'options' | 'decision' | 'news'>; page: number; /** Which earlier assessment this is, when it is not the current one, and what became of it. */ earlier?: {name: string; outcome: string}; demo?: boolean; noColor: boolean}) {
  const list = heal.options!.options; const index = Math.min(page, list.length - 1); const option = list[index]; const made = new Set(heal.options!.new_files);
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>{earlier?.name ?? 'Machina repair options'} {index + 1}/{list.length}{list.length > 1 && <Text {...textStyle('muted', noColor)}>   ←/→ other options</Text>}</Text>
    <Text {...textStyle('muted', noColor)}>{demo ? 'Scripted for the demo; its citations point at real records and source.' : 'Diagnosed by an agent.'} {earlier ? 'Replaced by a newer diagnosis; kept for reading.' : 'Nothing has been changed or tested.'}</Text>
    {!earlier && !!heal.news?.length && <Text {...textStyle('input', noColor)}>New since these options: {terminalText(heal.news.join('; '))}.</Text>}
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{terminalText(`${index + 1}. ${option.title}`)}</Text>
      <Field label="Likely cause"><Text>{terminalText(option.cause.claim)}</Text><Text {...textStyle(option.cause.basis === 'observed' ? 'text' : 'warning', noColor)}>{option.cause.basis === 'observed' ? `Observed in ${terminalText(option.cause.evidence.join(', '))}` : `Hypothesis${option.cause.evidence.length ? `, based on ${terminalText(option.cause.evidence.join(', '))}` : ': no record shows it'}`} · {option.confidence} confidence</Text></Field>
      <Field label="Wrong if"><Text>{terminalText(option.disproved_by)}</Text></Field>
      <Field label={option.kind === 'fix' ? 'Change' : 'Record next'}><Text>{terminalText(option.change)}</Text><Text {...textStyle('muted', noColor)}>{option.size} change · {terminalText(option.files.map(file => made.has(file) ? `${file} (not in Machina today)` : file).join(', '))}</Text></Field>
      <Field label="Proof"><Text>{terminalText(testText(option.test))}</Text></Field>
      <Field label="Main risk"><Text>{terminalText(option.risk)}</Text></Field>
      {!!heal.options!.open_questions.length && <Field label="Still unknown">{heal.options!.open_questions.map((text, at) => <Text key={at}>{terminalText(text)}</Text>)}</Field>}
    </Box>
    <Box marginTop={1} flexDirection="column">
      {earlier ? <Text>{terminalText(earlier.outcome)}</Text> : heal.decision && <Text {...textStyle('success', noColor)}>{terminalText(decisionText(heal))}</Text>}
      <Text {...textStyle('muted', noColor)}>Cost: {heal.options!.cost_usd === null ? 'unknown' : `$${heal.options!.cost_usd.toFixed(2)}`}{overLimit(heal.options!)}{demo ? ' (sample)' : ''}</Text>
    </Box>
  </Box>;
}
export function PostmortemView({postmortem, demo = false, noColor}: {postmortem: Postmortem; demo?: boolean; noColor: boolean}) {
  return <Box flexDirection="column" marginY={1}>
    <Text bold>Postmortem</Text>
    <Text {...textStyle('muted', noColor)}>{demo ? 'Scripted for the demo; its citations point at this run\'s real log.' : 'Written by an agent from saved evidence.'} Only claims marked observed cite a record.</Text>
    {postmortemLines(postmortem, demo).map((text, index) => <Text key={index} bold={!text.startsWith('-') && !text.includes(':')}>{terminalText(text)}</Text>)}
  </Box>;
}
