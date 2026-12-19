import {useEffect, useRef, useState} from 'react';
import {Box, Text, useInput, useWindowSize} from 'ink';
import {SelfStore, type SelfState, type SelfSuggestion} from '../../factory/self-store.js';
import {runIntrospection, listSelfSessions, loadSelfSession, loadSelfPacket, type SelfSession} from '../../factory/self.js';
import {SelfLimits, runsDirectory, type Settings} from '../../factory/settings.js';
import {fixesAround, readIndex} from '../../factory/run-index.js';
import {citedFailure, type Fixes, type SelfEvidence} from '../../factory/self-evidence.js';
import {readBoundedRunFile} from '../../factory/run-files.js';
import {join} from 'node:path';
import type {Choice} from './choices.js';
import {day, GroupedChoices, hour} from './past.js';
import {costFirst, introspectionOutcome, limitRows, pagesOf, resultSections, scopeRows, suggestionLabels, suggestionRows, type Section} from './self-text.js';
import {Tabs} from './tabs.js';
import {textStyle} from './theme.js';
import {terminalText} from './terminal_text.js';
import {clock} from './usage.js';
import type {OperatorSession} from './app.js';

export type SelfServices = {store?: SelfStore; run?: typeof runIntrospection; list?: typeof listSelfSessions; load?: typeof loadSelfSession; packet?: typeof loadSelfPacket; index?: typeof readIndex; /** Where the saved runs are, when not in the usual place. */ runs?: string};
const reasons: Record<string, string> = {
  review_retrieval: 'repeated review source-evidence retrieval', readiness_diagnosis: 'repeated browser readiness diagnosis',
  recurring_failure: 'a recurring saved failure fingerprint', operator_rejection: 'operator rejection of an accepted result',
};
export const selfSuggestionText = (suggestion: {rule: string; count: number}) =>
  `Machina noticed ${reasons[suggestion.rule] ?? 'evidence worth investigating'} (${suggestion.count} observations).`;
/** What `runIntrospection` reports, in order, and how it reads on screen. */
const STAGES = ['Gathering evidence', 'Assessing evidence', 'Saving assessment'];
const stepNames = ['Gather evidence', 'Assess it', 'Save findings'];
const titles = {home: 'Machina', suggestion: 'Machina › Suggestion', evidence: 'Machina › Suggestion › Evidence', scope: 'Machina › New introspection', limits: 'Machina › New introspection › All limits', history: 'Machina › Past introspections', result: 'Machina › Introspection', running: 'Machina › Introspection'};
/** Saved content is free; the only paid boundary is the scope screen's explicit start. */
export function MachinaView({settings, session, onBack, onRepair, noColor, api = {}, initialSuggestion, offline = false, demo = false}: {
  /** Scripted replies about sample runs; nothing is paid. */ demo?: boolean;
  settings?: Settings; session: OperatorSession; onBack: () => void; onRepair: (id: string) => void; noColor: boolean;
  api?: SelfServices; initialSuggestion?: string; offline?: boolean;
}) {
  const {columns, rows} = useWindowSize(); const store = useRef(api.store ?? new SelfStore()).current;
  const [screen, setScreen] = useState<'home' | 'suggestion' | 'evidence' | 'scope' | 'limits' | 'history' | 'result' | 'running'>(initialSuggestion ? 'suggestion' : 'home');
  const [state, setState] = useState<SelfState>(); const [history, setHistory] = useState<SelfSession[]>([]);
  const [suggestionKey, setSuggestionKey] = useState(initialSuggestion); const [result, setResult] = useState<SelfSession>();
  const [tab, setTab] = useState(0); const [page, setPage] = useState(0); const [selected, setSelected] = useState(0);
  const selectedRef = useRef(0); const [error, setError] = useState(''); const [stage, setStage] = useState('');
  const [evidence, setEvidence] = useState<Section[]>([]); const [elapsed, setElapsed] = useState(0);
  const [packet, setPacket] = useState<Section[]>([]); const [supplied, setSupplied] = useState<SelfEvidence[]>(); const [fixes, setFixes] = useState<Fixes>(new Map()); const assessments = useRef(0);
  const busy = useRef(false); const cancelled = useRef(false); const mounted = useRef(true); const [offset, setOffset] = useState(0);
  const positions = useRef<Record<string, {selected: number; page: number; offset: number}>>({});
  const select = (index: number) => {selectedRef.current = index; setSelected(index);};
  const move = (next: typeof screen) => {
    positions.current[screen] = {selected: selectedRef.current, page, offset};
    const position = positions.current[next]; setScreen(next); select(position?.selected ?? 0); setPage(position?.page ?? 0); setOffset(position?.offset ?? 0); setError('');
  };
  const refresh = async () => {
    try {const [saved, sessions, index] = await Promise.all([store.read(), (api.list ?? listSelfSessions)(store), (api.index ?? readIndex)(api.runs ?? runsDirectory())]); if (mounted.current) {setState(saved); setFixes(index.fixes); setHistory(sessions);}}
    catch (cause) {if (mounted.current) setError(cause instanceof Error ? cause.message : 'Machina observations unavailable');}
  };
  useEffect(() => {void refresh(); return () => {mounted.current = false;};}, []);
  useEffect(() => {if (screen !== 'running') return; const start = Date.now(); const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 500); return () => clearInterval(timer);}, [screen]);
  useEffect(() => {
    setPacket([]); setSupplied(undefined); if (!result) return;
    let current = true;
    void (api.packet ?? loadSelfPacket)(store, result.id).then(entries => {if (!current) return; setSupplied(entries); setPacket(entries.map(entry =>
      ({name: `Excerpt ${entry.id}`, rows: [{text: `${entry.id} · ${entry.run ? `${entry.run}/` : ''}${entry.path}${entry.truncated ? ' (part of it)' : ''}`, bold: true}, ...entry.text.split('\n').map(text => ({text, raw: true}))]})));})
      .catch(() => {if (current) setPacket([{name: 'Excerpts', rows: [{text: 'The saved excerpts are not available.', tone: 'muted'}]}]);});
    return () => {current = false;};
  }, [result?.id]);
  const suggestion = state?.suggestions.find(item => item.key === suggestionKey);
  // A failure that keeps coming back is not worth raising once it was repaired after its last run.
  const repairedSince = (item: SelfSuggestion) => item.rule === 'recurring_failure' && item.runs.every(id => {const run = state?.summaries.find(found => found.id === id); return run && fixesAround(fixes.get(item.issue), run.time).after;});
  const pending = state?.suggestions.filter(item => item.disposition === 'pending' && !repairedSince(item)) ?? [];
  const limits = SelfLimits.parse(settings?.self?.limits ?? {}); const runtime = settings?.self?.runtime ?? settings?.runtime;
  const goBack = () => {
    if (screen === 'running') {session.cancel(); return;}
    if (screen === 'home') {onBack(); return;}
    if (screen === 'evidence') move('suggestion'); else if (screen === 'limits') move('scope'); else move('home');
  };
  async function start() {
    if (!settings || busy.current || session.active || offline) return;
    busy.current = true; cancelled.current = false; setElapsed(0); assessments.current = 0; move('running'); setStage('Gathering evidence');
    try {
      const saved = await session.perform(signal => (api.run ?? runIntrospection)(settings, signal, {store,
        suggestion: suggestion?.key, trigger: suggestion?.runs[0], onStage: value => {if (value === STAGES[1]) assessments.current++; if (mounted.current && !cancelled.current) setStage(value);}}));
      if (mounted.current) {setResult(saved); setTab(0); move('result'); await refresh();}
    } catch (cause) {if (mounted.current) {move('scope'); setError(cause instanceof Error ? cause.message : 'Introspection failed');}}
    finally {busy.current = false;}
  }
  async function dispose(action: 'deferred' | 'dismissed') {
    if (!suggestion) return;
    try {await store.disposition(suggestion.key, action); await refresh(); move('home');}
    catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not save disposition');}
  }
  async function viewEvidence() {
    if (!suggestion) return;
    const sections: Section[] = [{name: 'What was noticed', rows: [
      ...suggestion.references.map((ref, index) => ({label: index ? '' : 'Noticed', text: `${ref.observation} · ${ref.run}/${ref.artifact}`})),
      {label: 'Runs', text: suggestion.runs.join(', '), gap: true}, {label: 'Code version', text: `${suggestion.code}, when it was noticed. Today's code was not checked.`},
    ]}];
    // Explicit evidence action: bounded original excerpts, no index or folder scan.
    for (const ref of suggestion.references.slice(0, 3)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(ref.run)) continue;
      const name = `${ref.run}/${ref.artifact}`;
      try {const data = await readBoundedRunFile(join(api.runs ?? runsDirectory(), ref.run), ref.artifact, {maxBytes: 8192, deadline: Date.now() + 2000});
        sections.push({name: ref.artifact, rows: [{text: `${name}${data.truncated ? ' (part of it)' : ''}`, bold: true}, ...data.text.split('\n').map(text => ({text, raw: true}))]});
      } catch {sections.push({name: ref.artifact, rows: [{text: name, bold: true}, {text: 'This file is no longer available.', tone: 'muted'}]});}
    }
    setEvidence(sections); move('evidence');
  }
  const findings = result?.assessment?.findings ?? [];
  const cited = supplied && state && findings.map(finding => citedFailure(finding.evidence, supplied, state.summaries, fixes));
  // One link for each run still open: the one the finding cites, never another that was also read.
  const repairs = findings.flatMap((finding, index) => {const found = cited?.[index]; return finding.recommendation.action === 'self_heal' && found && !found.repaired ? [{run: found.run, finding: index + 1}] : [];})
    .filter((item, index, all) => all.findIndex(other => other.run === item.run) === index);
  const now = Date.now(); const back: Choice = {id: 'home', label: 'Back', detail: ''}; const paid = demo ? 'scripted, no cost' : 'paid, asks first';
  const choices: Choice[] = screen === 'home' ? [
    ...pending.slice(offset, offset + 3).map(item => ({id: `suggestion:${item.key}`, label: suggestionLabels[item.rule] ?? 'Something worth a look', detail: `${item.count} times`, group: `Suggestions · ${pending.length} waiting`})),
    ...(pending.length > 3 ? [{id: 'more', label: 'More suggestions', group: `Suggestions · ${pending.length} waiting`}] : []),
    {id: 'scope', label: 'New introspection', detail: paid, gap: pending.length > 0}, {id: 'history', label: 'Past introspections', detail: history.length ? `${history.length} saved · free to open` : 'none yet'}, {id: 'back', label: 'Back'},
  ] : screen === 'suggestion' ? [
    {id: 'evidence', label: 'View evidence', detail: 'free'}, {id: 'scope', label: 'New introspection about this', detail: paid},
    {id: 'later', label: 'Remind me in 7 days'}, {id: 'dismiss', label: 'Dismiss', detail: 'returns only if it happens again'}, back,
  ] : screen === 'scope' ? [
    {id: 'start', label: `Start introspection (${demo ? 'scripted, no cost' : 'paid'})`, disabled: !settings || offline, detail: offline ? 'turn off offline replay first' : !settings ? 'settings are not available' : ''},
    {id: 'limits', label: 'All limits'}, back,
  ] : screen === 'history' ? [
    ...history.map(item => {const outcome = introspectionOutcome(item); const ended = Date.parse(item.created);
      return {id: `session:${item.id}`, label: `${outcome.mark} ${outcome.title}`, detail: `${hour(ended)} · ${item.budgets.calls ? clock(item.elapsedSeconds) : 'no calls made'}`, group: day(ended, now)};}), {...back, gap: history.length > 0},
  ] : screen === 'running' ? [] : screen === 'result' ? [
    ...repairs.map(({run, finding}) => ({id: `repair:${run}`, label: 'Machina repair options', disabled: demo, detail: demo ? 'see the demo that ends in a Machina problem' : findings.length > 1 ? `for the failed run in finding ${finding}` : 'for the failed run it cites'})),
    back,
  ] : [{id: 'back-page', label: 'Back'}];
  // The cursor never rests on something that cannot be chosen.
  const usable = (index: number) => choices[index]?.disabled ? Math.max(0, choices.findIndex(choice => !choice.disabled)) : index;
  const runs = Math.min(limits.runs, state?.summaries.length ?? 0);
  const results = result ? resultSections(result, packet, cited, demo) : undefined; const outcome = result && introspectionOutcome(result);
  const sections: Section[] = screen === 'home' ? [{rows: [{text: 'How Machina itself is doing, based on your recent runs', tone: 'muted'},
      ...(!state ? [{text: 'Loading…', tone: 'muted' as const}] : []), ...(state && !state.coverageComplete ? [{text: '! Some runs could not be recorded completely', tone: 'warning' as const}] : [])]}]
    : screen === 'suggestion' ? [{rows: suggestion ? suggestionRows(suggestion) : [{text: 'This suggestion is no longer available.', tone: 'warning'}]}]
    : screen === 'evidence' ? evidence
    : screen === 'scope' ? [{rows: scopeRows({about: suggestion && (suggestionLabels[suggestion.rule] ?? 'this suggestion'), runs: state && runs, limits, runtime, allowance: settings?.self?.allowance_usd ?? .5, demo})}]
    : screen === 'limits' ? [{rows: limitRows(limits)}]
    : screen === 'history' ? [{rows: [{text: history.length ? 'Opening them is free.' : 'No past introspections.', tone: 'muted'}]}]
    : screen === 'result' && results ? results[tab].sections : [];
  const groups = new Set(choices.map(choice => choice.group).filter(Boolean)).size; const listed = Math.max(3, Math.min(8, rows - 16));
  // Everything around the pages, with the app's own title. Narrow windows wrap the hints, the tabs and the outcome.
  const narrow = columns < 70; const used = (narrow ? 10 : 9) + Math.min(choices.length, listed) + groups + (choices.some(choice => choice.gap) ? 1 : 0) + (screen === 'result' ? narrow ? 8 : 5 : 0);
  const fit = (height: number, shown = sections) => pagesOf(shown, columns, Math.max(3, height)); const whole = fit(rows - used);
  const pages = whole.length > 1 ? fit(rows - used - 2, screen === 'scope' ? sections.map(section => ({...section, rows: costFirst(section.rows)})) : sections) : whole; const shown = Math.min(page, pages.length - 1);
  const step = STAGES.indexOf(stage);
  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      if (busy.current) {if (!cancelled.current) {cancelled.current = true; setStage('Cancelling…'); session.cancel();} return;}
      goBack(); return;
    }
    if (busy.current) return;
    if (key.escape) {goBack(); return;}
    if (key.leftArrow || key.rightArrow) {
      if (screen === 'result') {setTab(value => (value + (key.leftArrow ? -1 : 1) + 3) % 3); setPage(0);}
      else setPage(value => (value + (key.leftArrow ? -1 : 1) + pages.length) % pages.length);
      return;
    }
    if (input === ']' || input === '[') {setPage(value => (value + (input === '[' ? -1 : 1) + pages.length) % pages.length); return;}
    if (key.upArrow || key.downArrow) {
      let next = usable(selectedRef.current); const direction = key.upArrow ? -1 : 1;
      for (let i = 0; i < choices.length; i++) {next = (next + direction + choices.length) % choices.length; if (!choices[next].disabled) break;}
      select(next); return;
    }
    if (!key.return) return;
    const choice = choices[usable(selectedRef.current)]; if (!choice || choice.disabled) return;
    if (choice.id.startsWith('suggestion:')) {setSuggestionKey(choice.id.slice(11)); move('suggestion');}
    else if (choice.id.startsWith('session:')) void (api.load ?? loadSelfSession)(store, choice.id.slice(8)).then(saved => {setResult(saved); setTab(0); move('result');}).catch(cause => setError(String(cause)));
    else if (choice.id === 'start') void start();
    else if (choice.id === 'later') void dispose('deferred');
    else if (choice.id === 'dismiss') void dispose('dismissed');
    else if (choice.id === 'evidence') void viewEvidence();
    else if (choice.id.startsWith('repair:')) onRepair(choice.id.slice(7));
    else if (choice.id === 'more') {setOffset(value => (value + 3) % pending.length); select(0);}
    else if (choice.id === 'home') {setSuggestionKey(undefined); move('home');}
    else if (choice.id === 'back') onBack();
    else if (choice.id === 'back-page') goBack();
    else if (choice.id === 'scope' || choice.id === 'limits' || choice.id === 'history') move(choice.id);
  });
  const next = pages[shown + 1];
  return <Box flexDirection="column" marginTop={1}>
    <Box justifyContent="space-between"><Text bold {...textStyle('heading', noColor)}>{titles[screen]}</Text>
      {screen === 'running' && <Text {...textStyle('muted', noColor)}>{clock(elapsed)} of {clock(limits.seconds)}</Text>}</Box>
    {screen === 'running' && <Box flexDirection="column" marginY={1}>{STAGES.map((name, index) => {
      const done = index < step; const current = index === step || step < 0 && cancelled.current && index === 0;
      return <Box key={name}><Box width={20} flexShrink={0}><Text bold={current} {...textStyle(done ? 'success' : current ? 'input' : 'muted', noColor)}>{done ? '✔' : current ? '●' : '·'} {stepNames[index]}</Text></Box>
        {current && <Text {...textStyle(cancelled.current ? 'warning' : 'muted', noColor)}>{cancelled.current ? 'Cancelling… saving what was done so far' : index === 1 ? `${demo ? 'The scripted agent' : runtime === 'codex' ? 'Codex' : 'Claude'} is ${assessments.current > 1 ? 'correcting its reply' : 'working'}` : 'on this computer, no cost'}</Text>}</Box>;})}</Box>}
    {screen === 'result' && results && outcome && <>
      <Tabs names={results.map(item => item.name)} current={results[tab].name} noColor={noColor}/>
      {tab === 0 && <Text><Text bold {...textStyle(outcome.tone, noColor)}>{outcome.mark} {outcome.title}</Text>{outcome.note && <Text {...textStyle('muted', noColor)}> · {outcome.note}</Text>}</Text>}
    </>}
    {screen !== 'running' && !!pages.length && <Box flexDirection="column" marginTop={screen === 'home' || screen === 'result' && tab > 0 ? 0 : 1} marginBottom={1}>{pages[shown].lines.map((line, index) => <Box key={index}>
      {line.labelWidth > 0 && <Box width={line.labelWidth} flexShrink={0}><Text bold>{line.label}</Text></Box>}
      <Text bold={line.bold} {...textStyle(line.tone ?? 'text', noColor)}>{terminalText(line.text) || ' '}</Text></Box>)}</Box>}
    {pages.length > 1 && <Box marginBottom={1}><Text {...textStyle('muted', noColor)}>Page {shown + 1} of {pages.length}{next?.name && next.name !== pages[shown].name ? ` · ] next: ${next.name}` : ''}</Text></Box>}
    {!!choices.length && <GroupedChoices choices={choices} selected={usable(selected)} rows={rows} size={listed} labelWidth={Math.min(48, Math.max(30, Math.floor(columns * .55)))} noColor={noColor}/>}
    {!!error && <Text {...textStyle('error', noColor)}>{terminalText(error)}</Text>}
    <Text {...textStyle('muted', noColor)}>{screen === 'running' ? 'Ctrl+C cancel; what was done so far is saved' : ['↑/↓ choose', 'Enter select', screen === 'result' && '←/→ section', pages.length > 1 && '[ ] page', 'Esc back'].filter(Boolean).join(' · ')}</Text>
  </Box>;
}
