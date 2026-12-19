import React from 'react';
import {Box, Text} from 'ink';
import {changedPaths} from '../../factory/mirror.js';
import {canContinue, diffOf, type Repair} from '../../factory/repair.js';
import {terminalText} from './terminal_text.js';
import {textStyle} from './theme.js';

const verdicts = {proven: 'Proven: the original failure no longer happens, a new test covers it, and the whole suite passes.', test_only: 'Proven by a new test only. The original failure could not be repeated.', failed: 'Failed: the repair did not pass its tests.'};
function verdictText({verdict, original}: NonNullable<Repair['proof']>): string {
  if (verdict === 'unproven') return original.result === 'fixed' ? 'Not proven: the original failure is gone, but no new test guards against it.' : original.result === 'improved' ? 'Not proven: the original failure got smaller but still happens.' : 'Not proven: the suite passes, but nothing shows that this fixes the failure.';
  return verdict === 'failed' && original.result === 'same' ? 'Failed: the original failure still happens.' : verdicts[verdict];
}
const states = {failed: 'failed', passed: 'passed', not_loaded: 'could not load'};
const Row = ({label, children}: {label: string; children: React.ReactNode}) => <Box><Box width={18} flexShrink={0}><Text bold>{label}</Text></Box><Box flexGrow={1} flexShrink={1} flexDirection="column">{children}</Box></Box>;
export const diffPages = (diff: string, rows: number): string[][] => {const lines = diff.split('\n').filter((line, index, all) => line || index < all.length - 1); const size = Math.max(8, rows - 14); return Array.from({length: Math.ceil(lines.length / size)}, (_, page) => lines.slice(page * size, (page + 1) * size));};

const HEAL_STEPS = ['Choose a fix', 'Repair in Mirror', 'Prove', 'Apply'];
/** Which step is next: 0 choose, 1 build, 2 prove, 3 apply, 4 done. */
export const healStep = (chosen: boolean, repair?: Repair) => !repair || repair.discarded || repair.undone ? chosen ? 1 : 0 : repair.applied ? 4 : canContinue(repair) ? 1 : repair.proof && repair.proof.verdict !== 'failed' ? 3 : 2;
/** Shown on every SelfHeal screen, so that each choice visibly moves something. */
export function HealSteps({current, running = false, stuck = false, demo = false, noColor}: {current: number; running?: boolean; /** The current step cannot be taken in Machina. */ stuck?: boolean; demo?: boolean; noColor: boolean}) {
  return <Box flexDirection="column" marginTop={1}>
    <Text><Text bold>Machina repair  </Text>{HEAL_STEPS.map((label, index) => <React.Fragment key={label}>{index ? <Text {...textStyle('muted', noColor)}> → </Text> : ''}
      <Text bold={index === current} {...textStyle(index < current ? 'success' : index === current ? 'input' : 'muted', noColor)}>{index < current ? '✔' : index === current ? running ? '●' : '❯' : '○'} {label}{index === current ? running ? ' (working)' : stuck ? ' (not possible here)' : ' (next)' : ''}</Text></React.Fragment>)}</Text>
    {demo && current > 0 && <Text {...textStyle('muted', noColor)}>In the demo, "Machina" is a small stand-in project. Your own copy is never touched.</Text>}
  </Box>;
}
/** Nothing has started yet: replacing Mirror deletes what is in it, so it gets its own question. */
export function MirrorQuestion({busy, demo, noColor}: {busy: string; demo: boolean; noColor: boolean}) {
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('warning', noColor)}>Replace what is in Mirror?</Text>
    <Text>{terminalText(busy)}.</Text>
    <Text>{demo ? 'The demo put it there to show this question. ' : ''}The repair has not started, and no model was called.</Text>
    <Box marginTop={1} flexDirection="column"><Text>Mirror is the copy of Machina where repairs are built. Replacing it deletes what is there now and makes a fresh copy. Machina itself does not change.</Text></Box>
  </Box>;
}

/** Only the changes that judge repairs, so that approving them is never part of approving the rest. */
export function RestrictedView({repair, diff, page, rows, noColor}: {repair: Repair; diff: string; page: number; rows: number; noColor: boolean}) {
  const files = repair.proof?.restricted ?? []; const pages = diffPages(diffOf(diff, files), rows); const current = Math.min(page, Math.max(0, pages.length - 1));
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('warning', noColor)}>Approve changes to Machina's own repair rules?{pages.length > 1 && <Text {...textStyle('muted', noColor)}>   ←/→ page {current + 1}/{pages.length}</Text>}</Text>
    <Text>{terminalText(files.join(', '))}</Text>
    <Text>{files.length === 1 ? 'This file diagnoses failures or judges' : 'These files diagnose failures or judge'} repairs. The proof ran with the changed version, so check here that it still tells a good repair from a bad one.</Text>
    <Box flexDirection="column" marginTop={1}>{(pages[current] ?? ['The exact change was not saved. Prove the repair again.']).map((line, index) => <Text key={index} wrap="truncate" {...textStyle(/^\+(?!\+\+)/.test(line) ? 'success' : /^-(?!--)/.test(line) ? 'error' : 'muted', noColor)}>{terminalText(line) || ' '}</Text>)}</Box>
  </Box>;
}

/** The first page says what was observed. The rest is the exact change. */
export function RepairView({repair, diff, page, rows, demo = false, noColor}: {repair: Repair; diff: string; page: number; rows: number; demo?: boolean; noColor: boolean}) {
  const {proof, applied} = repair; const pages = diffPages(diff, rows); const total = pages.length + 1; const current = Math.min(page, total - 1); const changes = proof?.changes;
  const suites = applied?.suites ?? proof?.suites ?? [];
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('heading', noColor)}>{current ? `Exact change ${current}/${pages.length}` : 'Repair of Machina'}<Text {...textStyle('muted', noColor)}>{total > 1 ? '   ←/→ summary and exact change' : ''}</Text></Text>
    <Box flexDirection="column" marginTop={1}>
      {current ? pages[current - 1].map((line, index) => <Text key={index} wrap="truncate" {...textStyle(/^\+(?!\+\+)/.test(line) ? 'success' : /^-(?!--)/.test(line) ? 'error' : 'muted', noColor)}>{terminalText(line) || ' '}</Text>) : <>
        <Row label="State"><Text {...textStyle(applied && !repair.undone ? 'success' : 'input', noColor)}>{repair.undone ? 'Undone. The previous files are back.' : repair.discarded ? 'Discarded.' : applied ? applied.complete ? demo ? 'Applied to the stand-in.' : 'Applied to Machina, not committed. Restart Machina to use it.' : 'Copying stopped partway. Undo it before anything else.' : 'In Mirror only. Machina itself is unchanged.'}</Text></Row>
        <Row label="Agent review"><Text>{repair.outcome.replaceAll('_', ' ')} · an opinion, not a test</Text></Row>
        {canContinue(repair) && repair.stopped && <Row label="Stopped early"><Text {...textStyle('warning', noColor)}>{terminalText(repair.stopped.reason)}</Text>
          <Text {...textStyle('muted', noColor)}>{repair.stopped.restored.length ? `A command was still running, so ${repair.stopped.restored.length} ${repair.stopped.restored.length === 1 ? 'file was' : 'files were'} put back as before it. ` : ''}The work so far is kept in Mirror.</Text></Row>}
        {!!repair.notes?.length && <Row label="Left open">{repair.notes.slice(0, 4).map(note => <Text key={note} {...textStyle('warning', noColor)}>{terminalText(note)}</Text>)}</Row>}
        {proof ? <>
          <Row label="Proof"><Text {...textStyle(proof.verdict === 'proven' ? 'success' : proof.verdict === 'failed' ? 'error' : 'warning', noColor)}>{verdictText(proof)}</Text></Row>
          <Row label="Original failure"><Text>{terminalText(proof.original.result === 'unavailable' ? `Not repeated: ${proof.original.before === proof.original.after ? proof.original.before : `${proof.original.before} before, ${proof.original.after} after`}` : `Repeated: ${proof.original.before} before, ${proof.original.after} after`)}</Text></Row>
          {proof.tests.map(test => <Row key={test.file} label=""><Text>{terminalText(test.file)}: {states[test.before]} before, {states[test.after]} after</Text>{test.failing.slice(0, 3).map(name => <Text key={name} {...textStyle('muted', noColor)}>  {terminalText(name)}</Text>)}</Row>)}
          <Row label={applied?.suites ? 'In Machina' : 'In Mirror'}>{suites.map(suite => <Text key={suite.name} {...textStyle(suite.passed ? 'success' : 'error', noColor)}>{suite.passed ? '✔' : '✖'} {suite.name}{suite.passed ? '' : ` · ${suite.log}`}</Text>)}</Row>
          {applied && !repair.undone && proof.verdict !== 'proven' && <Row label="Not settled"><Text {...textStyle('warning', noColor)}>The failure is not marked as repaired, because it was never repeated and shown to be gone.</Text></Row>}
          <Row label="Files"><Text>{terminalText(changedPaths(changes!).slice(0, 8).join(', '))}{changedPaths(changes!).length > 8 ? ` and ${changedPaths(changes!).length - 8} more` : ''}</Text></Row>
          {!!proof.blocked.length && <Row label="Cannot apply"><Text {...textStyle('error', noColor)}>These decide how Machina is installed or checked, so make this change by hand: {terminalText(proof.blocked.join(', '))}</Text></Row>}
          {!!proof.restricted.length && !applied && <Row label="Needs approval"><Text {...textStyle('warning', noColor)}>{proof.restricted.length === 1 ? 'This file judges' : 'These files judge'} repairs, so you approve {proof.restricted.length === 1 ? 'it' : 'them'} separately: {terminalText(proof.restricted.join(', '))}</Text></Row>}
          {!!proof.attention.length && <Row label="Look at this">{proof.attention.map(item => <Text key={item} {...textStyle('warning', noColor)}>{terminalText(item)}</Text>)}</Row>}
        </> : <Row label="Proof"><Text>Not proven yet. It is free and takes several minutes.</Text></Row>}
      </>}
    </Box>
  </Box>;
}
