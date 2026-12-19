import {MAX_SOURCE_RETRIEVALS} from '../../factory/run-files.js';
import {MachinaView, type SelfServices} from './self.js';
import {SelfStore} from '../../factory/self-store.js';
import {selfSuggestionText} from './self.js';
import {loadRecovery} from '../../factory/recovery.js';
import {resumeApp} from '../../factory/controller.js';
import {listSavedApps, loadSavedRun, type SavedApp} from '../../factory/saved-run.js';
import {listPreviewServers, stopPreviewServers, type PreviewInfo} from '../../factory/preview-registry.js';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Box, Static, Text, useInput, useWindowSize} from 'ink';
import {MessageHistory, type MessageKind} from './editor.js';
import {TextField, type FieldArrows} from './text-field.js';
import {humanVerified, isComplete, isVerificationPending, openChecks} from '../../factory/review-outcome.js';
import {listPastRuns, type PastRun} from '../../factory/past-runs.js';
import {useTrail} from './trail.js';
import {runtimeName, SetupStatus, SetupView} from './setup.js';
import {filterPast, GroupedChoices, pastWaiting, pastFilters, pastHint, PastRunHeader, PastRunsView} from './past.js';
import {CheckDetail, CheckList, checkPages} from './checks.js';
import {ResultSummary, ResultDetails, detailPages, resultPresentation, reviewedCriteria} from './result.js';
import {ProgressSummary, ProgressView} from './progress.js';
import {totals} from '../../factory/usage.js';
import {advance, finish, type Progress} from '../../factory/progress.js';
import {detailsFromReport, loadRunDetails, type RunDetails} from '../../factory/run-details.js';
import {projectOverview, type ProjectOverview} from '../../factory/project-overview.js';
import {contractText, requestFromBrief} from '../../factory/brief.js';
import {openChat, type Chat, type ChatRecord} from '../../factory/chat.js';
import {textRows} from './fit.js';
import {ChatOptions, ChatView, type ChatOption} from './chat.js';
import {ContractView, contractPages} from './contract.js';
import {ProjectHome} from './project.js';
import {Choices, type Choice} from './choices.js';
import {textStyle} from './theme.js';
import {oneLine, terminalText} from './terminal_text.js';
import {checkReadiness, type Check, type Readiness, type Runtime} from '../readiness.js';
import {createApp, type FactoryEvent, type RunReport, type Approval, type ContractPreview, type BaseApp} from '../../factory/controller.js';
import {estimate as estimateRun, type RunEstimate} from '../../factory/estimate.js';
import {createPreviewServer, openBrowser, type Preview} from '../../factory/preview.js';
import type {Settings} from '../../factory/settings.js';
import {externalProjectDirectory} from '../../factory/external-project.js';
import {basename} from 'node:path';
import {listReplayableRuns, replayRun, type ReplayableRun, type ReplayOutcome} from '../../factory/replay.js';
import {ContinueLive, ReplayIndicator, ReplaySummary, stopLabel} from './replay.js';
import {runRecords, type RunRecordActions, type RunRecords} from '../../factory/run-records.js';
import {POSTMORTEM_USD} from '../../factory/postmortem.js';
import {maintainStorage} from '../../factory/storage.js';
import {replaysDirectory} from '../../factory/replay.js';
import {loadSettings} from '../../factory/settings.js';
import {selfHealUsd} from '../../factory/settings.js';
import {MirrorBusyError} from '../../factory/mirror.js';
import {canContinue, diffOf, repairOpen, type Repair} from '../../factory/repair.js';
import {AccountQuestion} from './account.js';
import type {AccountWindows} from '../../runtime/bridge.js';
import {diffPages, healStep, HealSteps, MirrorQuestion, RepairView, RestrictedView} from './repair.js';
import {attemptText, causeText, FailureSummary, HealQuestion, missingPages, MissingSourceView, PostmortemView, recordPages, RecordsView, SelfHealView} from './failure.js';
import {pathToFileURL} from 'node:url';
import {nextAction, type Cause} from '../../factory/diagnosis.js';

type View = 'machina' | 'readiness' | 'menu' | 'setup' | 'request' | 'chat' | 'confirm' | 'running' | 'result' | 'saved' | 'previews' | 'external' | 'past' | 'replays' | 'replay-live' | 'crashed' | 'reason' | 'postmortem' | 'records' | 'self-heal' | 'mirror' | 'repair' | 'restricted' | 'account' | 'checks' | 'check';
export type Services = {
  introspection?: SelfServices;
  /** Runs one fixed request with scripted agents instead of asking for one. */
  demo?: {name: string; request: string; /** Scripted to end undelivered, to show the diagnosis, log and postmortem. */ failing: string; /** Scripted so that Machina itself is at fault, to show the self heal options. */ machinaFault: string; /** The only option whose repair is scripted. */ repairOption: number; improvement: string; chat: Record<'idea' | 'contract' | 'improvement', string[]>};
  chat?: typeof openChat;
  readiness: (signal: AbortSignal, onCheck: (check: Check) => void, selected?: Runtime) => Promise<Readiness>;
  create: (request: string, settings: Settings, signal: AbortSignal, onEvent: (event: FactoryEvent) => void, deps?: {baseApp?: BaseApp; externalProject?: string; chat?: ChatRecord; previousContract?: string; confirm?: (preview: ContractPreview) => Promise<Approval>; confirmAccount?: (windows: AccountWindows) => Promise<boolean>}) => Promise<RunReport>;
  resume?: typeof resumeApp;
  recover?: typeof loadRecovery;
  /** Every saved run, for Past runs and its counts on the menu. */
  past?: () => Promise<PastRun[]>;
  listReplayable?: typeof listReplayableRuns;
  replay?: typeof replayRun;
  project?: typeof projectOverview;
  details?: typeof loadRunDetails;
  listRuns?: typeof listSavedApps;
  loadRun?: typeof loadSavedRun;
  listPreviews?: typeof listPreviewServers;
  stopPreviews?: typeof stopPreviewServers;
  preview?: (dist: string) => Promise<Preview>;
  open?: (url: string) => void;
  /** What the Logger saved about a run, and the operator's actions on it. */
  records?: Partial<RunRecordActions>;
  /** Crash diagnosis and storage limits. It runs in the background and never removes the runs given here. */
  maintain?: (keep: string[]) => Promise<void>;
  estimate: (request: string, settings: Settings, scope?: {criteria: number; assumptions: number}) => Promise<RunEstimate>;
};
export const services: Services = {readiness: checkReadiness, create: createApp, estimate: estimateRun, past: () => listPastRuns(),
  maintain: async keep => maintainStorage({keep, replays: replaysDirectory(), settings: (await loadSettings()).storage})};
const REPAIR_TITLE = 'Repair Machina in Mirror';
const replayBlocks = 'turn off offline replay to make model calls';
/** The same few items in the same order, whatever the state of the setup. Rarely used tools are one step away. */
function mainMenu(replayOn: boolean, waiting = ''): Choice[] {
  const paid = (choice: Choice): Choice => replayOn ? {...choice, disabled: true, detail: replayBlocks} : choice;
  return [...(replayOn ? [{id: 'replay-list', label: 'Replay a saved run', detail: 'recorded replies only; no model calls'}] : []),
    paid({id: 'new', label: 'New app', detail: 'describe it, then approve the plan'}), paid({id: 'external', label: 'Open external project', detail: 'change an app you already have'}),
    {id: 'past-runs', label: 'Past runs', detail: waiting, attention: true}, {id: 'saved-apps', label: 'Saved apps'}, {id: 'machina', label: 'Machina', detail: 'introspection and improvement suggestions'}, {id: 'setup', label: 'Setup and tools', gap: true}, {id: 'exit', label: 'Exit'}];
}
function demoMenu(waiting = ''): Choice[] {
  return [{id: 'new', label: 'Run the demo'}, {id: 'new-chat', label: 'Run the demo, starting with a chat'}, {id: 'new-failing', label: 'Run the demo, ending in a failure'},
    {id: 'new-fault', label: 'Run the demo, ending in a Machina problem'}, {id: 'machina', label: 'Machina introspection', detail: 'sample runs'}, {id: 'past-runs', label: 'Past runs', detail: waiting, attention: true}, {id: 'setup', label: 'Setup and tools', gap: true}, {id: 'exit', label: 'Exit'}];
}
/** What needs a working setup, and how it is named when the setup is in the way. */
const needsSetup: Record<string, string> = {new: 'New app', external: 'Open external project', 'new-chat': 'The demo', 'new-failing': 'The demo', 'new-fault': 'The demo'};
export class OperatorSession {
  private controller?: AbortController;
  private pending?: Promise<unknown>;
  private cleanupFailure?: Error;
  closing = false;
  private cleanups = new Set<() => Promise<void>>();
  addCleanup(cleanup: () => Promise<void>) {this.cleanups.add(cleanup); return () => {this.cleanups.delete(cleanup);};}
  /** Cancel the active operation (abort its work) without closing the session. */
  cancel() {this.controller?.abort();}
  get active() {return this.pending !== undefined;}
  async perform<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.cleanupFailure) throw this.cleanupFailure;
    if (this.closing || this.pending) throw new Error('An operation is already active or the session is closing');
    this.controller = new AbortController();
    const promise = fn(this.controller.signal).catch(error => {
      if (error instanceof Error && /cleanup/i.test(error.message)) this.cleanupFailure = error;
      throw error;
    }); this.pending = promise;
    try {return await promise;} finally {this.pending = undefined; this.controller = undefined;}
  }
  private aside?: {controller: AbortController; pending: Promise<unknown>};
  /** One short operation that may run while the main one waits for the operator, such as a chat message. */
  async performAside<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.cleanupFailure) throw this.cleanupFailure;
    if (this.closing || this.aside) throw new Error('An operation is already active or the session is closing');
    const controller = new AbortController();
    const promise = fn(this.controller ? AbortSignal.any([controller.signal, this.controller.signal]) : controller.signal).catch(error => {
      if (error instanceof Error && /cleanup/i.test(error.message)) this.cleanupFailure = error;
      throw error;
    });
    this.aside = {controller, pending: promise};
    try {return await promise;} finally {this.aside = undefined;}
  }
  cancelAside() {this.aside?.controller.abort();}
  async close() {
    this.closing = true; this.aside?.controller.abort(); this.controller?.abort();
    try {await this.aside?.pending;} catch { /* a cleanup failure is already recorded */ }
    try {await this.pending;} catch (error) {
      if (error instanceof Error && /cleanup/i.test(error.message)) this.cleanupFailure = error;
    }
    await Promise.all([...this.cleanups].map(cleanup => cleanup()));
    if (this.cleanupFailure) throw this.cleanupFailure;
  }
}

type Props = {session: OperatorSession; onExit: (code: number) => void; noColor?: boolean; backend?: Services; closing?: boolean; initialReport?: RunReport};
/** Menu/form/progress states adapted from thesis-cli's library and Chat. */
export function FactoryApp({session, onExit, noColor = false, backend = services, closing = false, initialReport}: Props) {
  const {columns, rows} = useWindowSize();
  const [view, setView] = useState<View>(initialReport ? 'result' : 'readiness');
  const machinaReturn = useRef<{view: View; selected: number}>({view: 'menu', selected: 0});
  const [machinaSuggestion, setMachinaSuggestion] = useState<string>();
  const [machinaPending, setMachinaPending] = useState(0);
  const [machinaRunSuggestion, setMachinaRunSuggestion] = useState<string>();
  useEffect(() => {
    if (backend.demo || !['menu', 'result'].includes(view)) return;
    let current = true;
    void (backend.introspection?.store ?? new SelfStore()).read().then(state => {
      if (!current) return;
      const pending = state.suggestions.filter(item => item.disposition === 'pending'); setMachinaPending(pending.length);
      setMachinaRunSuggestion(report && !report.demo && !report.replay && !report.selfHeal ? pending.find(item => item.runs.includes(basename(report.runDirectory)))?.key : undefined);
    }).catch(() => {});
    return () => {current = false;};
  }, [view]);
  const [checks, setChecks] = useState<Check[]>([]);
  const [existingApp, setExistingApp] = useState(Boolean(initialReport));
  const [readiness, setReadiness] = useState<Readiness>();
  const [selected, setSelected] = useState(0);
  // Ink can deliver several keys before React renders. Keep keyboard selection
  // synchronous so a rapid ↓ ↓ Enter chooses the visible intended menu item.
  const selectedRef = useRef(0);
  const select = (index: number) => {selectedRef.current = index; setSelected(index);};
  const [value, setValue] = useState(''); const [error, setError] = useState('');
  const [stage, setStage] = useState('');
  const [savedRuns, setSavedRuns] = useState<SavedApp[]>([]);
  const [previewServers, setPreviewServers] = useState<PreviewInfo[]>([]);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [entries, setEntries] = useState<{id: number; progress: Progress}[]>([]);
  const [progress, setProgress] = useState<Progress>();
  const progressRef = useRef<Progress>(undefined); // read when the run ends, before React re-renders
  const track = (next?: Progress) => {progressRef.current = next; setProgress(next);};
  const [runIndex, setRunIndex] = useState(0);
  const [report, setReport] = useState<RunReport | undefined>(initialReport);
  const [project, setProject] = useState<ProjectOverview>();
  const [resultDetails, setResultDetails] = useState(false);
  const [detailPage, setDetailPage] = useState(0);
  const [loadedDetails, setLoadedDetails] = useState<{report: RunReport; details: RunDetails}>();
  const details = report && (loadedDetails?.report === report ? loadedDetails.details : detailsFromReport(report));
  useEffect(() => {
    if (!report) return;
    // The report is shown at once; saved evidence for earlier rounds follows.
    void (backend.details ?? loadRunDetails)(report).then(loaded => {if (alive.current) setLoadedDetails({report, details: loaded});}).catch(() => {});
  }, [report]);
  const detailReturnProject = useRef(false);
  const recordsApi: RunRecordActions = {...runRecords, ...backend.records};
  // The run whose saved records are on screen. A crashed run has a folder but no report.
  const [inspected, setInspected] = useState<{directory: string; title: string}>();
  const recordsFor = inspected?.directory ?? report?.runDirectory;
  const [loadedRecords, setLoadedRecords] = useState<{directory: string; records: RunRecords}>();
  const records = loadedRecords?.directory === recordsFor ? loadedRecords?.records : undefined;
  const refreshRecords = async (directory = recordsFor) => {
    if (!directory) return;
    const found = await recordsApi.load(directory).catch(() => undefined);
    if (alive.current && found) setLoadedRecords({directory, records: found});
  };
  useEffect(() => {void refreshRecords();}, [recordsFor]);
  const maintain = (keep: (string | undefined)[]) => {void backend.maintain?.(keep.flatMap(path => path ? [path] : [])).catch(() => { /* Storage upkeep is retried after the next run. */ });};
  /** One optional line from the operator, about a cancelled run or a result they reject. */
  type Asked = {kind: 'cancelled' | 'discarded' | 'rejected' | 'own-fix' | 'works' | 'broken'; directory: string};
  const reason = useRef<Asked>(undefined);
  function askReason(kind: Asked['kind'], directory: string) {reason.current = {kind, directory}; setValue(''); setError(''); setView('reason');}
  function leaveReason() {const asked = reason.current; reason.current = undefined; setValue(''); if (asked?.kind === 'works' || asked?.kind === 'broken') {setView('check'); select(0);} else if (asked?.kind === 'own-fix') {setView('self-heal'); select(0);} else if (asked?.kind === 'discarded') {setView('menu'); select(home());} else {setView('result'); select(0);}}
  async function submitReason(input: string) {
    const asked = reason.current; if (!asked || busy.current) return;
    if (asked.kind === 'works') {reason.current = undefined; setValue(''); await confirmCheck(input); return;}
    if (asked.kind === 'broken') {await reportBroken(input); return;}
    busy.current = true;
    try {if (asked.kind === 'own-fix') {if (input.trim()) {await recordsApi.decideHeal(asked.directory, {choice: 'own', text: input}); await refreshRecords(asked.directory);}}
      else if (input.trim() || asked.kind === 'rejected') {await recordsApi.feedback(asked.directory, input, readiness?.settings?.self?.enabled !== false); await refreshRecords(asked.directory);}}
    catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not save this');}
    finally {busy.current = false;}
    if (alive.current && !session.closing) leaveReason();
  }
  /** The criterion the operator is reading, and a short note about what was just saved. */
  const [checkId, setCheckId] = useState(''); const [checkPage, setCheckPage] = useState(0); const [checkNotice, setCheckNotice] = useState('');
  const criteria = report && details ? reviewedCriteria(report, details) : [];
  const criterion = criteria.find(item => item.id === checkId);
  const shownCheckPages = criterion ? checkPages(criterion, columns, rows) : [];
  /** Saves the operator's own check, or withdraws it. Nothing is sent to a model. */
  async function confirmCheck(note: string | undefined) {
    if (!report || !criterion || busy.current) return;
    busy.current = true; setError(''); setCheckNotice('');
    try {
      const confirmed = await recordsApi.confirm(report.runDirectory, criterion.id, note); const next: RunReport = {...report, confirmed, confirmationLapsed: false};
      if (!alive.current || session.closing) return;
      setReport(next); trail.jump(); // on to what is still open
      if (humanVerified(next)) {if (resultDetails) setProjectMode(detailReturnProject.current); setResultDetails(false); setProjectMore(false); setView('result');}
      else {setCheckNotice(`${criterion.id} ${note === undefined ? 'is open again.' : 'is confirmed by you.'}`); setView('checks');}
      select(0);
    } catch (cause) {if (alive.current) {setError(cause instanceof Error ? cause.message : 'Could not save this check'); setView('check'); select(0);}}
    finally {busy.current = false;}
  }
  /** What the operator saw goes to the next change request, where they can still edit it. */
  async function reportBroken(input: string) {
    if (!report || !criterion || busy.current) return;
    if (!input.trim()) {setError('Describe what you saw, so that it can be fixed.'); return;}
    const text = `${criterion.id}${criterion.title ? ` (${oneLine(criterion.title)})` : ''} does not work: ${input.trim()}`;
    busy.current = true; setError('');
    try {await recordsApi.feedback(report.runDirectory, text);}
    catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not save this'); return;}
    finally {busy.current = false;}
    if (!alive.current || session.closing) return;
    reason.current = undefined; setValue('');
    if (!backend.demo && !offlineReplayRef.current && canImprove(report)) {setResultDetails(false); await improveApp(); if (alive.current && !session.closing) setValue(text); return;}
    setCheckNotice(backend.demo ? 'Saved. Outside the demo, this opens Continue editing with what you wrote.' : 'Saved with this run. Use it when you continue editing.'); setView('checks'); select(0);
  }
  async function togglePin() {
    if (!recordsFor || !records || busy.current) return;
    busy.current = true; setError('');
    try {await recordsApi.pin(recordsFor, !records.pinned); await refreshRecords();}
    catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not change the pin');}
    finally {busy.current = false;}
  }
  const [recordPage, setRecordPage] = useState(0);
  const recordsView = (): View => inspected ? 'crashed' : 'result';
  async function writePostmortem() {
    const settings = readiness?.settings; if (!recordsFor || !settings || busy.current || session.closing) return;
    busy.current = true; setError(''); setHealRunning(undefined); setStage('Writing the postmortem'); track(); setView('running');
    try {
      await session.perform(signal => recordsApi.postmortem(recordsFor, {...settings, runtime: readiness.runtime ?? settings.runtime}, signal));
      await refreshRecords(); if (alive.current && !session.closing) {setView('postmortem'); select(0);}
    } catch (cause) {
      if (alive.current && !session.closing) {setError(cancelPending.current ? 'Postmortem cancelled.' : cause instanceof Error ? cause.message : 'The postmortem failed'); setView(recordsView()); select(0);}
    } finally {busy.current = false; cancelPending.current = false;}
  }
  const [healPage, setHealPage] = useState(0); const [healEarlier, setHealEarlier] = useState(false); const [healMissing, setHealMissing] = useState(false);
  /** `submit` clears the result; a repair that never started returns to it. */
  const healReturn = useRef<RunReport>(undefined);
  /** The free check for this run: undefined until it finishes. */
  const [healCheck, setHealCheck] = useState<{directory: string; fixed?: string}>();
  const healFixed = records?.heal?.fixed ?? (healCheck?.directory === recordsFor ? healCheck?.fixed : undefined);
  /** Every option of every earlier assessment, newest assessment first, as pages. */
  const earlierOptions = (records?.heal?.attempts ?? []).map((attempt, index) => ({attempt, number: index + 1})).reverse().flatMap(({attempt, number}) => (attempt.options?.options ?? []).map((_option, option) => ({attempt, number, option})));
  const healChecking = !records?.heal?.options && !records?.heal?.fixed && healCheck?.directory !== recordsFor;
  function openHeal() {
    setError(''); setHealPage(0); setHealEarlier(false); setHealMissing(false); setView('self-heal'); select(0); const directory = recordsFor;
    if (directory && healChecking) void recordsApi.alreadyFixed(directory).catch(() => undefined).then(fixed => {if (alive.current) setHealCheck({directory, ...(fixed ? {fixed} : {})});});
  }
  async function proposeHeal() {
    const settings = readiness?.settings; if (!recordsFor || !settings || busy.current || session.closing) return;
    busy.current = true; setError(''); setStage('Diagnosing the problem'); setHealRunning(0); track(); setView('running');
    try {
      await session.perform(signal => recordsApi.selfHeal(recordsFor, {...settings, runtime: readiness.runtime ?? settings.runtime}, signal)); await refreshRecords();
    } catch (cause) {
      if (alive.current && !session.closing) setError(cancelPending.current ? 'Machina repair options cancelled.' : cause instanceof Error ? cause.message : 'The options could not be created');
    } finally {busy.current = false; cancelPending.current = false; if (alive.current && !session.closing) {setHealPage(0); setView('self-heal'); select(0);}}
  }
  async function decideHeal(decision: Parameters<RunRecordActions['decideHeal']>[1]) {
    if (!recordsFor || busy.current) return;
    busy.current = true; setError('');
    try {await recordsApi.decideHeal(recordsFor, decision); await refreshRecords();}
    catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not save this choice');}
    finally {busy.current = false;}
  }
  /** The failed run whose repair is on screen. The repair run's own result leads here too. */
  const [repairShown, setRepairShown] = useState<{directory: string; repair?: Repair; diff: string}>();
  const [repairPage, setRepairPage] = useState(0); const [mirrorBusy, setMirrorBusy] = useState<string>();
  /** The SelfHeal step that is running now. */
  const [healRunning, setHealRunning] = useState<number>();
  async function openRepair(directory: string) {
    const [repair, diff] = await Promise.all([recordsApi.loadRepair(directory), recordsApi.loadRepairDiff(directory)]);
    if (alive.current && !session.closing) {setRepairShown({directory, ...(repair ? {repair} : {}), diff}); setRepairPage(0); setView('repair'); select(0);}
  }
  // What became of a repair is in its own record, not in the report of the run that built it.
  useEffect(() => {
    const directory = report?.selfHeal; if (!directory) return; let current = true;
    void Promise.all([recordsApi.loadRepair?.(directory), recordsApi.loadRepairDiff?.(directory)]).then(([repair, diff]) => {
      if (current && alive.current) setRepairShown({directory, ...(repair ? {repair} : {}), diff: diff ?? ''});
    }, () => {});
    return () => {current = false;};
  }, [report?.selfHeal, report?.runDirectory]);
  const repairOfRun = report?.selfHeal && repairShown?.directory === report.selfHeal ? repairShown.repair : undefined;
  /** Proving, applying, undoing and discarding never call a model. */
  async function repairStep(step: number | undefined, message: string, work: (directory: string, signal: AbortSignal) => Promise<unknown>) {
    const directory = repairShown?.directory; if (!directory || busy.current || session.closing) return;
    busy.current = true; setError(''); setStage(message); setHealRunning(step); track(); setView('running');
    try {await session.perform(signal => work(directory, signal));}
    catch (cause) {if (alive.current && !session.closing) setError(cancelPending.current ? 'Stopped.' : cause instanceof Error ? cause.message : 'This step failed');}
    finally {busy.current = false; cancelPending.current = false;}
    await refreshRecords(); await openRepair(directory);
  }
  function closeRepair() {setError(''); setView(report?.selfHeal ? 'result' : 'self-heal'); select(0);}
  const onStage = (message: string) => {if (alive.current && !cancelPending.current) setStage(message);};
  const [pastRuns, setPastRuns] = useState<PastRun[]>(); const [pastFilter, setPastFilter] = useState(0); const [pastBusy, setPastBusy] = useState(false);
  const pastShown = filterPast(pastRuns ?? [], pastFilter);
  /** The run opened from the list. Another run on screen is never shown as this one. */
  const [openedPast, setOpenedPast] = useState<PastRun>();
  const past = openedPast && recordsFor === openedPast.directory ? openedPast : undefined;
  const pastLoads = useRef(0); const pastSelected = useRef<string>(undefined);
  async function loadPast() {
    const load = ++pastLoads.current; setPastBusy(true);
    try {const found = await (backend.past ?? (async () => []))(); if (alive.current && load === pastLoads.current) setPastRuns(found);}
    catch (cause) {if (alive.current && load === pastLoads.current && view === 'past') setError(cause instanceof Error ? cause.message : 'Could not load past runs');}
    finally {if (alive.current && load === pastLoads.current) setPastBusy(false);}
  }
  useEffect(() => {if (view === 'menu') void loadPast();}, [view]);
  // The list is reloaded behind the cursor, which stays on the same run, or on the way back below them.
  const pastDrawn = useRef<PastRun[]>(undefined); const pastOnBack = useRef(false);
  useLayoutEffect(() => {
    if (view !== 'past') return;
    if (pastDrawn.current !== pastRuns) {
      pastDrawn.current = pastRuns; const index = pastShown.findIndex(run => run.directory === pastSelected.current);
      if (pastOnBack.current) select(pastShown.length); else if (index >= 0 && index !== selectedRef.current) select(index); else if (selectedRef.current > pastShown.length) select(pastShown.length);
    }
    pastSelected.current = pastShown[selectedRef.current]?.directory ?? pastSelected.current;
    pastOnBack.current = pastShown.length > 0 && selectedRef.current === pastShown.length; // before the first load, the way back is all there is
  });
  function showPast() {
    if (session.closing) return;
    setError(''); setNotice(''); setResultDetails(false); setProjectMode(false); setInspected(undefined); setView('past'); pastOnBack.current = false;
    select(Math.max(0, pastShown.findIndex(run => run.directory === pastSelected.current))); void loadPast();
  }
  /** Opens a run as it was last recorded, with its records already loaded so that nothing moves under the cursor. */
  async function openPast(run: PastRun, page: 'records' | 'self-heal' | undefined = undefined) {
    if (busy.current || session.closing) return;
    busy.current = true; setError(''); setNotice('');
    try {
      const saved = run.hasReport && run.state !== 'unreadable' ? await (backend.loadRun ?? loadSavedRun)(run.directory) : undefined;
      const directory = saved?.runDirectory ?? run.directory;
      const [found, overview] = await Promise.all([recordsApi.load(directory).catch(() => undefined), saved && (backend.project ?? projectOverview)(saved).catch(() => undefined)]);
      if (!alive.current || session.closing) return;
      await stopPreview(); if (found) setLoadedRecords({directory, records: found});
      setOpenedPast({...run, directory}); pastSelected.current = run.directory; setResultDetails(false); setProjectMode(false); setProject(overview); setPlanPage(0); setReplayOutcome(undefined);
      setExistingApp(true); setBaseApp(undefined); setExternalProject(saved?.externalProject); setEntries([]); setRunIndex(index => index + 1);
      setReport(saved); setInspected(saved ? undefined : {directory, title: run.title});
      const destination = page === 'self-heal' && !found?.heal ? 'records' : page;
      setRecordPage(0); setHealPage(0); setView(destination && found ? destination : saved ? 'result' : 'crashed'); select(0);
    } catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not open this run');}
    finally {busy.current = false;}
  }
  async function pinPast(run: PastRun) {
    if (busy.current) return;
    busy.current = true; setError('');
    try {await recordsApi.pin(run.directory, !run.pinned); if (alive.current) setPastRuns(runs => runs?.map(item => item.directory === run.directory ? {...item, pinned: !run.pinned} : item));}
    catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not change the pin');}
    finally {busy.current = false;}
  }
  /** Why a paid step cannot start now, in words for the operator. */
  const paidBlock = () => offlineReplayRef.current ? replayBlocks : !readiness?.ready ? readinessReason : undefined;
  /** Puts an earlier request back in the request field, against the same project or app. Nothing starts until it is sent. */
  async function reuseRequest(run: PastRun) {
    if (!run.request || busy.current) return;
    const base = report?.baseApp; const external = report?.externalProject;
    if (external) {await attachExternalProject(external); if (!alive.current || session.closing) return;}
    else {newApp(); if (base) {setBaseApp(base); setBaseName(run.project || 'this app'); setExistingApp(true);}}
    setValue(terminalText(run.request.replace(/\r\n?|\n/g, ' ')));
  }
  /** A saved project's own screen. `projectMore` is its second menu, and `detailPlan` puts the plan before the result in the details. */
  const [projectMode, setProjectMode] = useState(false); const [projectMore, setProjectMore] = useState(false); const [detailPlan, setDetailPlan] = useState(false);
  const [planPage, setPlanPage] = useState(0);
  const planBefore = detailPlan && project ? {summary: project.summary, plan: project.plan} : undefined;
  const [elapsed, setElapsed] = useState(0);
  // Session-only runtime selection; undefined uses settings.yml's default.
  const [runtimeChoice, setRuntimeChoice] = useState<Runtime>();
  // Session-only, like the runtime choice: never saved, off at every launch.
  const [offlineReplay, setOfflineReplay] = useState(false);
  const offlineReplayRef = useRef(false);
  const [replayRuns, setReplayRuns] = useState<ReplayableRun[]>([]);
  const [replayOutcome, setReplayOutcome] = useState<ReplayOutcome>();
  const [replayLive, setReplayLive] = useState<number>();
  /** The cursor rests on the first item, which is the first thing that can be started. */
  const home = () => 0;
  /** What the operator chose while the setup was not ready. It continues once a recheck passes. */
  const wanted = useRef<string>(undefined); const [continuing, setContinuing] = useState<string>();
  useEffect(() => {if (continuing) {setContinuing(undefined); startWork(continuing);}}, [continuing]);
  const [estimate, setEstimate] = useState<RunEstimate>();
  const [contract, setContract] = useState<ContractPreview>();
  const draft = useRef('');
  const [baseApp, setBaseApp] = useState<BaseApp>();
  const [externalProject, setExternalProject] = useState<string>();
  const [baseName, setBaseName] = useState('');
  const confirmResolve = useRef<((go: Approval) => void) | null>(null);
  const editRequested = useRef<false | 'menu' | {request: string; chat?: Chat}>(false);
  const chatRef = useRef<Chat | undefined>(undefined); // the open conversation; kept while its contract is reviewed
  const countedCalls = useRef(0); // chat messages whose cost the waiting run already includes
  const chatBusy = useRef(false);
  const chatScript = useRef<string[]>([]); // the demo's prepared messages
  // -1 is the reply field; 0 and up are the options below it. A ref, because keys can arrive faster than renders.
  const chatFocusRef = useRef(-1); const [chatFocus, setChatFocusState] = useState(-1);
  /** What was sent in this session, for the up arrow. It is never written to disk. */
  const history = useRef(new MessageHistory()).current; const chatArrows = useRef<FieldArrows>(null);
  const field = {width: columns - 6, history, noColor, onChange: setValue};
  const setChatFocus = (index: number) => {chatFocusRef.current = index; setChatFocusState(index);};
  const [pendingMessage, setPendingMessage] = useState<string>();
  const cancelPending = useRef(false); // true once Ctrl-C has asked the active op to cancel
  const alive = useRef(true); const busy = useRef(false); const nextId = useRef(0);
  const previewRef = useRef<Preview | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const previewGeneration = useRef(0);
  const previewPending = useRef<Promise<void> | null>(null);
  const stopPreview = async () => {
    previewGeneration.current++;
    const active = previewRef.current; previewRef.current = null;
    setPreviewUrl(undefined); setPreviewError(''); setPreviewBusy(false);
    await Promise.all([active?.close(), previewPending.current]);
  };
  function startPreview(dist: string) {
    if (previewPending.current || previewRef.current) return;
    const generation = previewGeneration.current;
    setPreviewBusy(true); setPreviewError('');
    const pending = (async () => {
      try {
        const preview = await (backend.preview ?? createPreviewServer)(dist);
        if (!alive.current || session.closing || previewGeneration.current !== generation) {await preview.close(); return;}
        previewRef.current = preview; setPreviewUrl(preview.url);
        void preview.closed?.then(() => {
          if (previewRef.current !== preview) return;
          previewRef.current = null;
          if (alive.current && !session.closing) setPreviewUrl(undefined);
        });
        (backend.open ?? openBrowser)(preview.url);
      } catch (cause) {
        if (alive.current && !session.closing && previewGeneration.current === generation) {
          setPreviewError(cause instanceof Error ? cause.message : 'Could not start preview');
        }
      } finally {
        previewPending.current = null;
        if (alive.current && previewGeneration.current === generation) setPreviewBusy(false);
      }
    })();
    previewPending.current = pending;
  }
  const updateCheck = (check: Check) => {
    if (!alive.current || session.closing) return;
    setChecks(previous => [...previous.filter(c => c.name !== check.name), check]);
  };
  /** `then` is where the result is shown: the menu, or the Setup screen when it was asked for there. */
  async function refresh(selected = runtimeChoice, then: 'menu' | 'setup' = 'menu') {
    if (busy.current || session.closing) return;
    busy.current = true; setView('readiness'); setChecks([]); setError(''); let go: string | undefined;
    try {
      const result = await session.perform(signal => backend.readiness(signal, updateCheck, selected));
      if (alive.current && !session.closing) {setReadiness(result); setReplayLive(undefined); if (result.ready && then === 'setup') {go = wanted.current; wanted.current = undefined;} if (!go) {setView(then); select(then === 'menu' ? home() : 0);}}
    } catch (cause) {
      if (alive.current && !session.closing) {setReadiness(undefined); setError(cause instanceof Error ? cause.message : 'Readiness failed'); setView(then); select(0);}
    } finally {busy.current = false; cancelPending.current = false;}
    if (go && alive.current && !session.closing) setContinuing(go);
  }
  function switchRuntime() {
    const active = readiness?.runtime ?? readiness?.settings?.runtime ?? 'claude';
    const next: Runtime = active === 'claude' ? 'codex' : 'claude';
    setRuntimeChoice(next); void refresh(next, 'setup');
  }
  useEffect(() => {
    const removeCleanup = session.addCleanup(stopPreview);
    if (!initialReport) void refresh();
    maintain([initialReport?.runDirectory]);
    return () => {alive.current = false; removeCleanup(); void stopPreview().catch(() => {});};
  }, []);
  useEffect(() => {
    if (view !== 'running' && pendingMessage === undefined) return;
    const started = Date.now(); setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now()-started)/1000)), 1000);
    return () => clearInterval(timer);
  }, [view, pendingMessage]);
  function newApp(chatFirst = false, scripted = backend.demo?.request) {setInspected(undefined); chatRef.current = undefined; setResultDetails(false); setExistingApp(false); setProjectMode(false); setProject(undefined); setBaseApp(undefined); setExternalProject(undefined); void stopPreview(); setValue(''); setError(''); setReport(undefined); setEntries([]); setEstimate(undefined); setRunIndex(i => i+1); if (chatFirst) void startChat('', undefined); else if (backend.demo) void submit(scripted!, undefined); else setView('request');}
  async function attachExternalProject(input: string) {
    if (busy.current || session.closing) return;
    busy.current = true; setError('');
    try {
      const root = await externalProjectDirectory(input);
      if (!alive.current || session.closing) return;
      setExternalProject(root); setBaseName(basename(root)); setBaseApp(undefined);
      setExistingApp(true); setValue(''); setReport(undefined); setProject(undefined); setProjectMode(false);
      setResultDetails(false); setEntries([]); setEstimate(undefined); chatRef.current = undefined;
      setView('request'); select(0);
    } catch (cause) {if (alive.current && !session.closing) setError(cause instanceof Error ? cause.message : 'Could not open project');}
    finally {busy.current = false;}
  }
  async function improveApp() {
    if (!report || busy.current || session.closing) return;
    const base = report.externalProject ? undefined : {runDirectory: report.runDirectory,
      source: report.status === 'agent_reviewed' && report.reviewedSource ? report.reviewedSource : report.latestWorkspace};
    await stopPreview(); chatRef.current = undefined;
    setExternalProject(report.externalProject);
    setBaseName(report.externalProject ? basename(report.externalProject) : backend.demo?.name ?? (details?.name || 'this app'));
    setExistingApp(true); setBaseApp(base); setValue(''); setError(''); setEntries([]); setEstimate(undefined);
    setRunIndex(i => i + 1);
    if (backend.demo) {await submit(backend.demo.improvement, base); return;}
    await refresh();
    if (alive.current && !session.closing) setView('request');
  }
  async function browse(view: 'saved' | 'previews', message = '') {
    if (busy.current || session.closing) return;
    busy.current = true; setLibraryBusy(true); setError(''); setNotice(message); setView(view); select(0);
    try {
      if (view === 'saved') setSavedRuns(await (backend.listRuns ?? listSavedApps)());
      else {
        const servers = await (backend.listPreviews ?? listPreviewServers)();
        setPreviewServers(servers); select(servers.length ? 0 : 1);
      }
    } catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not load items');}
    finally {busy.current = false; setLibraryBusy(false);}
  }
  async function openSaved(file: string) {
    if (busy.current || session.closing) return;
    busy.current = true; setLibraryBusy(true); setError('');
    try {
      const saved = await (backend.loadRun ?? loadSavedRun)(file);
      if (!alive.current || session.closing) return;
      const overview = await (backend.project ?? projectOverview)(saved);
      if (!alive.current || session.closing) return;
      setOpenedPast(undefined); setResultDetails(false); setExistingApp(true); setProject(overview); setProjectMode(true); setProjectMore(false); setInspected(undefined);
      setReport(saved); setBaseApp(undefined); setExternalProject(saved.externalProject); setEntries([]); setRunIndex(i => i + 1);
      setView('result'); select(0);
    } catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not open saved app');}
    finally {busy.current = false; setLibraryBusy(false);}
  }
  async function browseReplays() {
    if (busy.current || session.closing) return;
    busy.current = true; setLibraryBusy(true); setError(''); setNotice(''); setView('replays'); select(0);
    try {setReplayRuns(await (backend.listReplayable ?? listReplayableRuns)());}
    catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not load saved runs');}
    finally {busy.current = false; setLibraryBusy(false);}
  }
  /** Replays a saved run through the operator session, so Ctrl+C cancels it like any run. */
  async function startReplay(run: {directory: string; name: string; project: string}, live = false) {
    if (busy.current || session.closing) return;
    busy.current = true; draft.current = run.name;
    await stopPreview(); chatRef.current = undefined;
    setError(''); setResultDetails(false); setReport(undefined); setReplayOutcome(undefined); setReplayLive(undefined);
    setProjectMode(false); setProject(undefined); setExternalProject(run.project); setBaseApp(undefined); setExistingApp(true);
    setEntries([]); track(); setRunIndex(index => index + 1); setStage(live ? 'Replaying recorded calls, then continuing live' : 'Replaying recorded calls'); setView('running');
    try {
      const outcome = await session.perform(signal => (backend.replay ?? replayRun)(run.directory, {signal,
        emit: event => {
          if (!alive.current || session.closing) return;
          if (!cancelPending.current) setStage(event.message);
          if (event.progress) track(advance(progressRef.current, event.progress, Date.now()));
        },
        confirmLive: async request => {if (!live) return false; if (alive.current) setReplayLive(request.call); return true;}}));
      if (/cleanup failed/i.test(outcome.report.reason)) throw new Error(outcome.report.reason);
      if (!alive.current || session.closing) return;
      setReplayOutcome(outcome); setReport(outcome.report); setView('result'); select(0);
    } catch (cause) {
      if (alive.current && !session.closing) {setError(cause instanceof Error ? cause.message : 'Replay failed'); setView('replays'); select(0);}
    } finally {busy.current = false; cancelPending.current = false;}
  }
  function startWork(id: string) {
    if (id === 'external') {newApp(); setView('external');}
    else newApp(id === 'new-chat', id === 'new-failing' ? backend.demo?.failing : id === 'new-fault' ? backend.demo?.machinaFault : undefined);
  }
  function openSetup(id?: string) {wanted.current = id; setError(''); setView('setup'); select(0);}
  function leaveSetup() {wanted.current = undefined; setError(''); setView('menu'); select(Math.max(0, menuChoices().findIndex(choice => choice.id === 'setup')));}
  function toggleOfflineReplay() {
    offlineReplayRef.current = !offlineReplayRef.current;
    setOfflineReplay(offlineReplayRef.current); setReplayLive(undefined); setError(''); select(0);
  }
  async function resumeSaved(file: string) {
    if (busy.current || session.closing) return;
    busy.current = true; setLibraryBusy(true); setError('');
    try {
      const saved = await (backend.recover ?? loadRecovery)(file);
      if (!alive.current || session.closing) return;
      await stopPreview(); chatRef.current = undefined;
      setExternalProject(saved.report.externalProject); setBaseApp(undefined);
      setBaseName(saved.spec.overview.title || basename(saved.source)); setExistingApp(true);
      setRunIndex(index => index + 1);
      busy.current = false; setLibraryBusy(false);
      await submit(saved.request, undefined, undefined, undefined, file);
    } catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not resume this run');}
    finally {busy.current = false; setLibraryBusy(false);}
  }
  async function stopServers(target: number | 'all') {
    if (busy.current || session.closing) return;
    busy.current = true; setLibraryBusy(true); setError('');
    try {
      const result = await (backend.stopPreviews ?? stopPreviewServers)(target);
      setNotice(result.stopped.length ? `Stopped ${result.stopped.length} preview server${result.stopped.length === 1 ? '' : 's'}.` : result.errors.length ? 'Some preview servers could not be stopped.' : 'No running preview servers to stop.');
      setError(result.errors.join(' · '));
      const remaining = await (backend.listPreviews ?? listPreviewServers)();
      setPreviewServers(remaining); select(remaining.length ? 0 : 1);
    } catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not stop preview servers');}
    finally {busy.current = false; setLibraryBusy(false);}
  }
  /** The run waits for this answer before a call that the account may not have room for. */
  const accountResolve = useRef<((go: boolean) => void) | null>(null); const [accountAsked, setAccountAsked] = useState<AccountWindows>();
  function resolveAccount(go: boolean) {const resolve = accountResolve.current; accountResolve.current = null; if (!resolve) return; if (alive.current && !session.closing) setView('running'); resolve(go);}
  function resolveConfirm(go: Approval) {const resolve = confirmResolve.current; confirmResolve.current = null; resolve?.(go);}
  /** Open a conversation, or return to the current one. `message` is sent at once unless it is empty. */
  async function startChat(message: string, base: BaseApp | undefined, waiting?: ContractPreview) {
    const current = readiness?.settings; if (!current || session.closing) return;
    setError(''); setValue('');
    try {
      if (!chatRef.current) {
        chatScript.current = backend.demo?.chat[base ? 'improvement' : waiting ? 'contract' : 'idea'] ?? [];
        chatRef.current = await (backend.chat ?? openChat)({settings: {...current, runtime: readiness.runtime ?? current.runtime}, ...(base ? {baseApp: base} : {}), ...(externalProject ? {externalProject} : {})});
      }
      if (waiting) chatRef.current.revisit(waiting, draft.current);
      if (!alive.current || session.closing) return;
      readyForMessage(chatRef.current); setView('chat');
      if (message.trim()) await sendMessage(message);
    } catch (cause) {if (alive.current) setError(cause instanceof Error ? cause.message : 'Could not open the chat');}
  }
  const chatEnded = (chat: Chat) => chat.blocked() ?? (backend.demo && chat.exchanges.length >= chatScript.current.length ? 'That is the whole demo chat.' : undefined);
  function readyForMessage(chat: Chat) {setValue(chatScript.current[chat.exchanges.length] ?? ''); setChatFocus(chatEnded(chat) ? 0 : -1);}
  async function sendMessage(input: string) {
    const chat = chatRef.current; const message = input.trim();
    if (!chat || !message || chatBusy.current || session.closing || chatEnded(chat)) return;
    if (!backend.demo) history.add('message', message);
    chatBusy.current = true; setError(''); setValue(''); setPendingMessage(message);
    try {
      await session.performAside(signal => chat.send(message, signal));
      if (alive.current && !session.closing) readyForMessage(chat);
    } catch (cause) {
      if (!alive.current || session.closing) return;
      setValue(message); // nothing typed is lost
      setError(cancelPending.current ? 'Message cancelled. Press Enter to send it again.' : cause instanceof Error ? cause.message : 'The message failed');
    } finally {chatBusy.current = false; cancelPending.current = false; if (alive.current) setPendingMessage(undefined);}
  }
  /** While a contract waits, it stays exactly as it was unless the brief really changed. */
  function chatOptions(chat: Chat): ChatOption[] {
    const paid = backend.demo ? 'scripted, no cost' : 'a paid call'; const changes = confirmResolve.current ? chat.changes() : undefined;
    if (!changes) return [...(chat.exchanges.length ? [{id: 'write', label: 'Write the contract', detail: paid}] : []), {id: 'leave', label: backend.demo ? 'Back to menu' : 'Back to my request', detail: ''}];
    if (!changes.count) return [{id: 'leave', label: 'Back to the contract', detail: chat.exchanges.length ? 'nothing changed, no cost' : 'no cost'}];
    return [{id: 'write', label: 'Update the contract', detail: `${paid}, changes only what you agreed`}, {id: 'leave', label: 'Back to the contract', detail: "without this chat's changes, no cost"}];
  }
  function leaveChat() {
    setError(''); setValue(''); select(0);
    if (confirmResolve.current) backToContract(); else setView(backend.demo ? 'menu' : 'request'); // Tab returns to the conversation
  }
  function chooseChatOption(index: number) {
    const chat = chatRef.current; const option = chat && chatOptions(chat)[index]; if (!option) return;
    if (option.id === 'leave') {leaveChat(); return;}
    if (value.trim() && !backend.demo) {setError('Send or clear your message first.'); setChatFocus(-1); return;}
    // The waiting run must end before one with the new contract can start; submit() then picks this up.
    if (confirmResolve.current) rewriteContract(requestFromBrief(chat.brief), chat);
    else void submit(requestFromBrief(chat.brief), baseApp, chat);
  }
  function rewriteContract(request: string, chat?: Chat) {
    editRequested.current = {request, ...(chat ? {chat} : {})}; setStage('Updating the contract'); setView('running'); resolveConfirm(false);
  }
  /** The same request keeps the contract that is waiting; only a different one is worth another paid call. */
  function submitRequest(input: string) {
    const request = input.trim(); if (!backend.demo) history.add('message', input);
    if (!confirmResolve.current) void submit(input, baseApp);
    else if (!request) setError('Describe an app before submitting.');
    else if (request === draft.current) backToContract();
    else rewriteContract(request);
  }
  function backToContract() {setError(''); setValue(''); setPlanPage(0); select(0); setView('confirm');}
  // The base app is passed in: state set just before this call is not visible here yet.
  async function submit(input: string, baseApp: BaseApp | undefined, chat?: Chat, replaces?: string, resumeFile?: string, heal?: {directory: string; replace: boolean; continued?: boolean}) {
    if (busy.current || session.closing) return;
    const request = input.trim(); let rewrite: {request: string; chat?: Chat} | undefined; let shown: ContractPreview | undefined;
    if (!request) {setError('Describe an app before submitting.'); return;}
    draft.current = request; busy.current = true; editRequested.current = false; countedCalls.current = chat?.record().calls.length ?? 0;
    setError(''); setResultDetails(false); setReport(undefined); setProjectMode(false); setProject(undefined); setEstimate(undefined); setStage('Rechecking readiness'); setHealRunning(heal ? 1 : undefined); setView('running'); setEntries([]); track();
    try {
      await session.perform(async signal => {
        const current = await backend.readiness(signal, updateCheck, runtimeChoice);
        if (!alive.current || session.closing) return;
        setReadiness(current);
        if (!current.ready || !current.settings) {
          const blockers = current.checks.filter(check => check.state === 'blocked').map(check => `${check.name}: ${check.detail}`).join(' · ');
          setError(resumeFile ? `Cannot resume verification. ${blockers || 'Readiness checks did not finish successfully.'} Fix the blocker, then select the run again to recheck.`
            : `A prerequisite changed. ${blockers ? blockers + ' ' : ''}Fix it and ${chat ? 'choose' : 'press'} ${chat ? 'Write the contract' : 'Enter'} to recheck; your ${chat ? 'conversation' : 'draft'} is preserved.`);
          if (heal) setReport(healReturn.current); setView(heal ? heal.continued ? 'repair' : 'self-heal' : resumeFile ? 'past' : chat ? 'chat' : backend.demo ? 'menu' : 'request'); return;
        }
        const runtime = current.runtime ?? current.settings.runtime;
        const settings = {...current.settings, runtime};
        // The run produces the contract (one paid call), then pauses here for the
        // operator to review the model-derived scope/estimate before building.
        const confirm = (preview: ContractPreview) => new Promise<Approval>(resolve => {
          confirmResolve.current = resolve;
          signal.addEventListener('abort', () => resolveConfirm(false), {once: true});
          void (async () => {
            let e; try {if (!preview.resuming) e = await backend.estimate(request, settings, {criteria: preview.criteria.length, assumptions: preview.assumptions.length});} catch { /* advisory */ }
            if (alive.current && !session.closing) {shown = preview; setEstimate(e); setContract(preview); setPlanPage(0); select(0); setView('confirm');}
          })();
        });
        const confirmAccount = (windows: AccountWindows) => new Promise<boolean>(resolve => {
          accountResolve.current = resolve; signal.addEventListener('abort', () => resolveAccount(false), {once: true});
          if (alive.current && !session.closing) {setAccountAsked(windows); select(0); setView('account');}
        });
        const onEvent = (event: FactoryEvent) => {
          if (!alive.current || session.closing) return;
          if (!cancelPending.current) setStage(event.message);
          if (event.progress) track(advance(progressRef.current, event.progress, Date.now()));
        };
        const result = resumeFile ? await (backend.resume ?? resumeApp)(resumeFile, settings, signal, onEvent, {confirm, confirmAccount})
          : heal?.continued ? await recordsApi.continueRepair(heal.directory, settings, signal, onEvent, {confirmAccount})
          : heal ? await recordsApi.startRepair(heal.directory, settings, signal, onEvent, {confirm, confirmAccount, replace: heal.replace})
          : await backend.create(request, settings, signal, onEvent, {confirm, confirmAccount, ...(baseApp ? {baseApp} : {}), ...(externalProject ? {externalProject} : {}), ...(chat ? {chat: chat.record()} : {}), ...(replaces ? {previousContract: replaces} : {})});
        if (/cleanup failed/i.test(result.reason)) throw new Error(result.reason);
        if (!alive.current || session.closing) return;
        if (editRequested.current) {
          select(0);
          if (editRequested.current === 'menu') {
            chatRef.current = undefined; setValue('');
            if (resumeFile) {setNotice('Nothing was started. The run is unchanged.'); setView('past'); select(Math.max(0, pastShown.findIndex(run => run.directory === pastSelected.current))); void loadPast(); return;}
            if (result.status === 'interrupted' && await recordsApi.load(result.runDirectory).catch(() => undefined)) askReason('discarded', result.runDirectory); else setView('menu');
          }
          else rewrite = editRequested.current;
          return;
        }
        // The run has its own copy, unless it was cancelled after more messages about its contract.
        if (chatRef.current?.record().calls.length === countedCalls.current) await chatRef.current.discard();
        chatRef.current = undefined;
        // Leave a short record of the rounds in the terminal, above the result.
        if (progressRef.current) setEntries([{id: nextId.current++, progress: finish(progressRef.current, result)}]);
        setProjectMode(false); setProject(undefined); setPlanPage(0); setReport(result); setInspected(undefined); select(0);
        if (result.status === 'interrupted' && await recordsApi.load(result.runDirectory).catch(() => undefined)) askReason('cancelled', result.runDirectory); else setView('result');
        maintain([result.runDirectory]);
      });
    } catch (cause) {
      if (alive.current && !session.closing) {
        const occupied = cause instanceof MirrorBusyError;
        if (occupied) setMirrorBusy(cause.message); else setError(cause instanceof Error ? cause.message : 'Run failed');
        if (heal) setReport(healReturn.current);
        setView(occupied ? 'mirror' : heal ? heal.continued ? 'repair' : 'self-heal' : 'result'); select(0);
      }
    } finally {busy.current = false; cancelPending.current = false;}
    if (rewrite && alive.current && !session.closing) await submit(rewrite.request, baseApp, rewrite.chat, shown && contractText(shown));
  }
  /** What the running repair changes, as the operator chose it. */
  const repairFix = useRef('');
  function beginRepair(replace: boolean) {
    const directory = recordsFor; if (!directory) return;
    const {options, decision} = records?.heal ?? {}; repairFix.current = (decision?.choice === 'option' ? options?.options[decision.option! - 1]?.title : decision?.text?.split('\n')[0]) ?? '';
    setMirrorBusy(undefined); setBaseApp(undefined); setExternalProject(undefined); chatRef.current = undefined; healReturn.current = report;
    void submit(REPAIR_TITLE, undefined, undefined, undefined, undefined, {directory, replace});
  }
  function goOnWithRepair() {
    const directory = repairShown?.directory; if (!directory) return;
    repairFix.current = repairFix.current || 'continuing from the work in Mirror'; setBaseApp(undefined); setExternalProject(undefined); chatRef.current = undefined; healReturn.current = report;
    void submit(REPAIR_TITLE, undefined, undefined, undefined, undefined, {directory, replace: false, continued: true});
  }
  const activeRuntime = readiness?.runtime ?? readiness?.settings?.runtime ?? runtimeChoice;
  const otherRuntime: Runtime = activeRuntime === 'codex' ? 'claude' : 'codex';
  const repairing = draft.current === REPAIR_TITLE;
  /** The way forward while offline replay blocks the next step. */
  const healOnline = (what: string): Choice => ({id: 'heal-online', label: 'Turn off offline replay', detail: `${what} calls a model; nothing starts yet`});
  const demoUnscripted = Boolean(backend.demo && !(records?.heal?.decision?.choice === 'option' && records.heal.decision.option === backend.demo.repairOption));
  const healShown = view === 'running' ? healRunning : view === 'mirror' || (view === 'confirm' || view === 'account') && repairing ? 1 : view === 'result' && report?.selfHeal ? repairOfRun && basename(repairOfRun.run) === basename(report.runDirectory) ? healStep(true, repairOfRun) : undefined : view === 'repair' || view === 'restricted' ? healStep(true, repairShown?.repair)
    : view === 'self-heal' && records?.heal && !healFixed ? healStep(Boolean(records.heal.decision && records.heal.decision.choice !== 'declined'), records.heal.repair) : undefined;
  const confirmChoices: Choice[] = contract?.resuming ? [{id: 'proceed', label: 'Resume verification'}, {id: 'menu', label: 'Cancel and go back to menu'}] : [{id: 'proceed', label: 'Build it'}, ...(repairing ? [] : [{id: 'talk', label: 'Talk it through'}]), {id: 'menu', label: 'Discard and go back to menu'}];
  // The demo scripts one improvement, to the app it just built. Other demo results cannot be continued.
  const canImprove = (report: RunReport) => !report.selfHeal && (backend.demo ? !report.baseApp && report.status === 'agent_reviewed' : !report.demo);
  const replayResult = Boolean(replayOutcome && report === replayOutcome.report);
  function menuChoices(): Choice[] {const waiting = pastWaiting(pastRuns ?? []); return backend.demo ? demoMenu(waiting) : mainMenu(offlineReplay, waiting).map(choice => choice.id === 'machina' && machinaPending ? {...choice, detail: `${machinaPending} suggestions`} : choice);}
  const readinessReason = readiness?.checks.filter(check => check.state === 'blocked').map(check => `${check.name}: ${check.detail}`).join(' · ') || 'runtime readiness has not passed';
  // A later attempt may already have continued a past run, which only the list of past runs knows.
  const healResumable = past ? past.resumable : Boolean(records?.resumable); const healBlocked = paidBlock();
  const healResume: Choice[] = healResumable ? [{id: 'heal-resume', label: 'Resume verification', ...(healBlocked ? {disabled: true, detail: healBlocked} : {detail: records?.gap ? `review again with ${MAX_SOURCE_RETRIEVALS} new requests · paid` : 'check the saved work again · paid'})}] : [];
  // With nothing wrong found in the app's code, another review is the likelier way to finish.
  const resumeFirst = records?.failure?.cause === 'missing_context' || records?.failure?.cause === 'limit';
  const healMissingChoice: Choice[] = records?.gap ? [{id: 'heal-missing', label: 'See what was missing', detail: 'free'}] : [];
  const healPrice = backend.demo ? 'scripted, no cost' : activeRuntime === 'codex' ? 'paid, cost not reported by Codex' : `paid, up to $${selfHealUsd(readiness?.settings).toFixed(2)}`;
  /** Says what is already saved, so nobody pays to propose the same options again. */
  function healChoice(): Choice[] {
    if (!records?.heal || (records.demo && !backend.demo)) return [];
    const saved = records.heal.options?.options.length;
    return [{id: 'self-heal', label: 'Machina repair options', detail: records.heal.fixed ? 'already fixed' : records.heal.repair ? 'a repair was started; its state is saved' : saved ? `${saved} saved ${saved === 1 ? 'option' : 'options'} · free to open` : 'Machina itself may be at fault'}];
  }
  /** Everything that still applies to a run opened from Past runs, with the most useful step first. */
  function pastMenu(): Choice[] {
    if (!past) return [];
    const complete = Boolean(report && isComplete(report)); const blocked = paidBlock(); const open = report && isVerificationPending(report) ? openChecks(report).length : 0;
    const paid = blocked ? {disabled: true, detail: blocked} : {};
    const hasSource = Boolean(report && (report.externalProject || report.reviewedSource || report.selfReported));
    const group = (name: string, items: Choice[]) => items.map(item => ({...item, group: name}));
    const next = group('Continue', [
      ...(report?.buildPassed && report.build ? [{id: 'preview', label: previewUrl ? 'Open app in browser' : previewBusy ? 'Starting preview…' : report.workspaceMatchesBuild === false ? 'Preview last checked build' : 'Preview app in browser', disabled: previewBusy}] : []),
      ...(previewUrl ? [{id: 'stop-preview', label: 'Stop preview server'}] : []),
      ...(open ? [{id: 'pending-checks', label: open === 1 ? 'Review the open check' : `Review ${open} open checks`, detail: 'confirm it yourself · free'}] : []),
      ...(report?.selfHeal ? [{id: 'repair-open', label: 'Check this repair'}] : []),
      ...(past.resumable && !complete ? [{id: 'resume-run', label: 'Resume verification', detail: 'paid · you approve first', ...paid}] : []),
      ...(report && hasSource && canImprove(report) ? [{id: 'improve', label: backend.demo ? 'Improve this app: add deleting' : complete && !report.externalProject ? 'Improve this app' : 'Continue editing', detail: 'describe another change', ...(backend.demo ? {} : paid)}] : []),
      ...(!complete && !past.resumable && !past.continued && report && past.request && !past.demo && !past.repair ? [{id: 'reuse-request', label: 'Use this request again', detail: 'opens it for you to edit', ...paid}] : []),
    ]);
    const understand = group('Understand', [...recordChoices().filter(choice => !['pin', 'reject'].includes(choice.id)).map(choice => choice.id === 'records' ? {...choice, label: records?.failure ? 'Diagnosis and log' : 'Run log'} : choice), ...healChoice(),
      ...(report ? [{id: 'artifacts', label: 'Full details', detail: 'criteria, cost, files'}] : []), ...(report && !open && criteria.length ? [{id: 'read-checks', label: 'Read checks in full'}] : []),
      ...(project ? [{id: 'project-overview', label: 'Plan', detail: 'as written before the work'}] : []), ...(report ? [] : [{id: 'run-folder', label: 'Open run folder', detail: 'every saved file, outside Machina'}])]);
    const manage = group('Manage', [...recordChoices().filter(choice => ['pin', 'reject'].includes(choice.id)), {id: 'past-runs', label: 'Back to past runs'}, {id: 'back', label: 'Back to menu'}]);
    return [...(past.state === 'failed' && !complete ? [...understand, ...next] : [...next, ...understand]), ...manage];
  }
  /** A saved project keeps to what can be done now, the most useful step first. The rest is under its last two items. */
  function projectMenu(): Choice[] {
    if (!report) return [];
    const open = isVerificationPending(report) ? openChecks(report).length : 0;
    if (projectMore) return [...recordChoices().filter(choice => ['pin', 'reject'].includes(choice.id)), ...healChoice().map(choice => ({...choice, label: 'Machina repair'})),
      ...(!backend.demo && machinaRunSuggestion ? [{id: 'machina-suggestion', label: "View Machina's suggestion"}] : []), {id: 'project-less', label: 'Back'}];
    return [
      ...(open ? [{id: 'pending-checks', label: open === 1 ? 'Review the open check' : `Review ${open} open checks`, detail: 'confirm it yourself · free'}] : []),
      ...(report.buildPassed && report.build ? [{id: 'preview', label: previewUrl ? 'Open app in browser' : previewBusy ? 'Starting preview…' : 'Preview app', detail: report.workspaceMatchesBuild === false ? 'the last checked build' : 'in your browser', disabled: previewBusy}] : []),
      ...(previewUrl ? [{id: 'stop-preview', label: 'Stop preview server'}] : []),
      ...(canImprove(report) ? [{id: 'improve', label: 'Make another change', detail: 'describe it, then approve a plan'}] : []),
      {id: 'project-about', label: report.externalProject || report.baseApp ? 'About the last change' : 'About this version', detail: records?.failure ? 'plan, checks, cost, files, diagnosis' : 'plan, checks, cost, files, log'},
      {id: 'project-more', label: 'More', detail: records?.heal && !records.demo ? 'pin, Machina repair' : 'pin'}, {id: 'back', label: 'Back to menu'},
    ];
  }
  /** Last in the menu, so nothing moves under the cursor when the records finish loading. */
  function recordChoices(): Choice[] {
    if (!records) return [];
    return [{id: 'records', label: records.failure ? 'View diagnosis and log' : 'View run log'}, ...(records.postmortem ? [{id: 'postmortem', label: 'View postmortem'}] : records.offerPostmortem && (!records.demo || backend.demo) ? [{id: 'postmortem', label: 'Create postmortem', disabled: offlineReplay, ...(offlineReplay ? {detail: replayBlocks} : {})}] : []),
      ...(records.canReject ? [{id: 'reject', label: "This isn't what I asked for"}] : []), {id: 'pin', label: records.pinned ? 'Unpin this run' : 'Pin this run', detail: records.pinned ? '' : 'storage cleanup never removes a pinned run'}];
  }
  const choices: Choice[] = view === 'replays' ? [
    ...replayRuns.map(run => ({id: `replay:${run.directory}`, label: `${run.name} · ${run.request}`, detail: `${new Date(run.modified).toLocaleString()} · ${run.calls} calls · ${run.status}`})),
    {id: 'refresh-replays', label: 'Refresh saved runs'}, {id: 'library-back', label: 'Back to menu'},
  ] : view === 'replay-live' ? [
    {id: 'replay-live-go', label: 'Continue live (paid Specifier calls)', disabled: !readiness?.ready, ...(!readiness?.ready ? {detail: readinessReason} : {})},
    {id: 'replay-live-cancel', label: 'Back to replay result'},
  ] : view === 'result' && replayResult && !resultDetails ? [
    ...(replayOutcome?.stop?.liveAllowed ? [{id: 'replay-live', label: `Continue live from ${stopLabel(replayOutcome.stop)} (Specifier only)`, disabled: !readiness?.ready, ...(!readiness?.ready ? {detail: readinessReason} : {})}] : []),
    {id: 'artifacts', label: 'View details'}, {id: 'back', label: 'Back to menu'}, {id: 'exit', label: 'Exit'},
  ] : view === 'checks' ? [
    ...criteria.map(item => ({id: `check:${item.id}`, label: item.title || item.id})), {id: 'checks-back', label: resultDetails ? 'Back to details' : 'Back to result'},
  ] : view === 'check' ? [
    ...(criterion?.confirmed && !replayResult ? [{id: 'check-undo', label: 'Withdraw my confirmation'}] : criterion?.confirmable && !replayResult ? [{id: 'check-works', label: 'I checked this: it works'}, {id: 'check-broken', label: 'I checked this: it does not work'}] : []),
    {id: 'check-back', label: 'Back to checks'},
  ] : view === 'past' ? [
    ...pastShown.map(run => ({id: `past:${run.directory}`, label: run.title})), {id: 'library-back', label: 'Back to menu'},
  ] : view === 'crashed' ? [
    ...pastMenu(),
  ] : view === 'records' ? [
    {id: 'postmortem-back', label: 'Back'}, ...healChoice(), {id: 'run-folder', label: 'Open run folder', detail: 'every saved file, outside Machina'},
  ] : view === 'postmortem' ? [
    ...(records?.postmortem ? [] : [{id: 'postmortem-go', label: backend.demo ? 'Create it (scripted, no cost)' : 'Create it (one paid call)', disabled: !readiness?.ready, ...(!readiness?.ready ? {detail: readinessReason} : {})}]),
    {id: 'postmortem-back', label: 'Back'},
  ] : view === 'restricted' ? [
    {id: 'restricted-back', label: 'Back'}, ...(diffOf(repairShown?.diff ?? '', repairShown?.repair?.proof?.restricted ?? []) ? [{id: 'restricted-apply', label: `Approve these and apply the whole repair${repairShown?.repair?.proof?.attention.length ? ', including the listed changes' : ''}`, detail: 'makes a backup, tests again, and never commits'}] : []),
  ] : view === 'repair' ? [
    ...(!repairShown?.repair || !repairOpen(repairShown.repair) ? [] : repairShown.repair.applied ? [{id: 'repair-undo', label: 'Undo the repair', detail: 'restores the previous files'}] : [
      ...(repairShown.repair.proof && repairShown.repair.proof.verdict !== 'failed' && !repairShown.repair.proof.blocked.length ? [repairShown.repair.proof.restricted.length ? {id: 'repair-restricted', label: 'Review the restricted changes', detail: 'the next step before applying'} : {id: 'repair-apply', label: `${['proven', 'test_only'].includes(repairShown.repair.proof.verdict) ? 'Apply to Machina' : 'Apply to Machina without proof'}${repairShown.repair.proof.attention.length ? ', including the listed changes' : ''}`, detail: 'makes a backup, tests again, and never commits'}] : []),
      ...(canContinue(repairShown.repair) ? [offlineReplay ? healOnline('continuing the repair') : {id: 'repair-continue', label: `Continue this repair ${backend.demo ? '(scripted, no cost)' : '(paid run)'}`, disabled: Boolean(backend.demo) || !readiness?.ready, detail: backend.demo ? 'not part of the demo' : !readiness?.ready ? readinessReason : 'same contract, new limits, from the work so far'}] : []),
      {id: 'repair-prove', label: repairShown.repair.proof ? 'Prove it again' : 'Prove the repair', detail: 'no model calls'}, {id: 'repair-discard', label: 'Discard the repair'}]),
    {id: 'repair-back', label: 'Back'},
  ] : view === 'account' ? [
    {id: 'account-stop', label: 'Stop here', detail: 'finished work is kept'}, {id: 'account-go', label: 'Start the call (paid)'},
  ] : view === 'mirror' ? [
    {id: 'mirror-keep', label: 'Keep it and go back'}, {id: 'repair-replace', label: `Replace it and start the repair ${backend.demo ? '(scripted, no cost)' : '(paid run)'}`, detail: 'you approve the contract before anything is built'},
  ] : view === 'self-heal' && healMissing ? [{id: 'heal-current', label: 'Back'}] : view === 'self-heal' && healEarlier ? [{id: 'heal-current', label: records?.heal?.options ? 'Back to the current options' : 'Back'}] : view === 'self-heal' ? healFixed ? [...(records?.heal?.repair ? [{id: 'repair-open', label: 'View the repair'}] : []), ...healResume, {id: 'heal-back', label: 'Back'}] : [
    ...(records?.heal?.repair ? [{id: 'repair-open', label: 'View the repair'}] : []),
    ...(records?.heal?.decision && records.heal.decision.choice !== 'declined' && !repairOpen(records.heal.repair) ? [offlineReplay ? healOnline('building the repair') : {id: 'repair-start', label: `Repair Mirror with this change ${backend.demo ? '(scripted, no cost)' : '(paid run)'}`,
      disabled: demoUnscripted || !readiness?.ready, detail: demoUnscripted ? `the demo scripts only option ${backend.demo!.repairOption}` : !readiness?.ready ? readinessReason : 'you approve the contract first; its new tests run after each round'}] : []),
    ...(records?.heal?.options ? records.heal.options.options.map((option, index) => ({id: `heal-option:${index + 1}`, label: `Choose option ${index + 1}`, detail: option.title}))
        .filter((_option, index) => !(records.heal!.decision?.choice === 'option' && records.heal!.decision.option === index + 1)) // choosing it again would change nothing
      : [...(resumeFirst ? healResume : []), offlineReplay ? healOnline('diagnosing the problem') : {id: 'heal-go', label: 'Diagnose the problem', disabled: healChecking || !readiness?.ready, detail: !readiness?.ready ? readinessReason : healChecking ? 'after the free check' : `finds likely causes and suggests fixes · ${healPrice}`}, ...(resumeFirst ? [] : healResume)]),
    ...healMissingChoice,
    ...(records?.heal?.options && !repairOpen(records.heal.repair) && !(offlineReplay && records.heal.decision && records.heal.decision.choice !== 'declined') ? [offlineReplay ? healOnline('diagnosing again') : {id: 'heal-go', label: backend.demo ? 'Diagnose again (scripted, no cost)' : 'Diagnose again (one paid call)', disabled: !readiness?.ready,
      detail: !readiness?.ready ? readinessReason : `${records.heal.news?.length ? "uses what's new" : 'nothing is new, so expect a similar answer'}${backend.demo ? '' : activeRuntime === 'codex' ? ' · cost not reported by Codex' : ` · up to $${selfHealUsd(readiness?.settings).toFixed(2)}`}`}] : []),
    ...(earlierOptions.length ? [{id: 'heal-earlier', label: 'Earlier options', detail: `${earlierOptions.length} · free to open`}] : []),
    {id: 'heal-own', label: 'Write my own change', gap: true}, {id: 'heal-decline', label: 'Decline'}, {id: 'heal-back', label: 'Back'},
  ] : view === 'saved' ? [
    ...savedRuns.map(run => ({id: `saved:${run.file}`, label: run.name, detail: `${run.verificationPending ? 'Verification pending · ' : ''}Updated ${new Date(run.modified).toLocaleString()}`})),
    {id: 'refresh-saved', label: 'Refresh saved apps'}, {id: 'library-back', label: 'Back to menu'},
  ] : view === 'previews' ? [
    ...previewServers.map(server => ({id: `stop:${server.port}`, label: `Stop preview at port ${server.port}`, detail: `${server.url}${server.reachable ? '' : ' · unreachable'} · ${server.root}`})),
    {id: 'stop-all', label: 'Stop all preview servers', disabled: !previewServers.length},
    {id: 'refresh-previews', label: 'Refresh preview servers'}, {id: 'previews-back', label: 'Back'},
  ] : view === 'confirm' ? confirmChoices : view === 'result' && resultDetails ? [
    {id: 'result-summary', label: detailReturnProject.current ? 'Back to project' : 'Back to result'}, ...(criteria.length ? [{id: 'read-checks', label: 'Read checks in full'}] : []),
    ...(detailReturnProject.current ? recordChoices().filter(choice => !['pin', 'reject'].includes(choice.id)) : [{id: 'back', label: 'Back to menu'}, {id: 'exit', label: 'Exit'}]),
  ] : view === 'result' && past ? pastMenu() : view === 'result' && projectMode ? projectMenu() : view === 'result' ? [
    ...(report?.buildPassed && report.build ? [{id: 'preview', label: previewUrl
      ? report.workspaceMatchesBuild === false ? 'Open checked build in browser' : 'Open app in browser'
      : previewBusy ? 'Starting preview…' : report.workspaceMatchesBuild === false ? 'Preview last checked build' : 'Preview app in browser', disabled: previewBusy}] : []),
    ...(report && isVerificationPending(report) ? [{id: 'pending-checks', label: 'View pending checks'}] : report && humanVerified(report) ? [{id: 'pending-checks', label: 'View checks'}] : []),
    ...(report?.selfHeal ? [{id: 'repair-open', label: 'Check this repair'}] : []),
    ...(report && canImprove(report) ? [{id: 'improve', label: backend.demo ? 'Improve this app: add deleting' : (report.baseApp || report.externalProject) && !isComplete(report) ? 'Continue editing' : 'Improve this app'}] : []),
    ...(report ? [{id: 'artifacts', label: 'View details'},
      ...(project ? [{id: 'project-overview', label: 'Plan'}] : [])] : []),
    ...healChoice(),
    ...(!backend.demo && machinaRunSuggestion ? [{id: 'machina-suggestion', label: "View Machina's suggestion"}] : []),
    ...(!existingApp && !report?.baseApp && !report?.selfHeal ? [{id: 'new', label: backend.demo ? 'Run the demo again' : 'New app', disabled: !readiness?.ready}] : []),
    {id: 'back', label: 'Back to menu'}, {id: 'exit', label: 'Exit'},
    ...(previewUrl ? [{id: 'stop-preview', label: 'Stop preview server'}] : []),
    ...recordChoices(),
  ] : view === 'setup' ? [
    {id: 'recheck', label: 'Recheck readiness'},
    ...(backend.demo ? [] : [{id: 'switch', label: `Switch to ${runtimeName(otherRuntime)}`, detail: 'this session only'}, {id: 'preview-servers', label: 'Preview servers'},
      {id: 'replay-toggle', label: `Offline replay: ${offlineReplay ? 'on' : 'off'}`, detail: offlineReplay ? 'turn off to make model calls again' : 'replay saved runs without model calls'}]),
    {id: 'setup-back', label: 'Back', gap: true},
  ] : menuChoices();
  // Self heal sits above the ways out, so the cursor follows its item when the records finish loading.
  const menuBefore = useRef<{view: View; loaded: boolean; ids: string[]}>(undefined);
  useLayoutEffect(() => {
    const before = menuBefore.current; const ids = choices.map(choice => choice.id);
    if (before?.view === view && view === 'result') {
      const index = ids.indexOf(before.ids[selectedRef.current]); if (index >= 0 && index !== selectedRef.current) select(index);
    }
    menuBefore.current = {view, loaded: Boolean(records), ids};
  });
  const trail = useTrail({view, key: view === 'result' ? `result ${report?.runDirectory} ${resultDetails ? 'details' : projectMode ? projectMore ? 'more' : 'project' : ''}` : view}, choices, selectedRef, select);
  const dropContract = () => {editRequested.current = 'menu'; resolveConfirm(false);};
  // Approving after a chat keeps the contract, and gives the run the conversation and its cost.
  const approve = () => {
    const record = chatRef.current?.record(); const more = record && record.calls.length > countedCalls.current;
    if (more) countedCalls.current = record.calls.length;
    resolveConfirm(more ? {chat: record} : true);
  };
  // In the demo the request is shown above its contract, when there is room for it.
  const demoRequest = view === 'menu' ? backend.demo?.request : rows >= 30 ? draft.current.split('\n')[0] : undefined;
  const contractRows = rows - (backend.demo ? 1 + (demoRequest ? textRows(`Request: ${demoRequest}`, columns - 2) : 0) : 0);
  const earlier = (kind: MessageKind) => history.of(kind).some(text => text !== value.trim()) ? ' · ↑ earlier messages' : '';
  function leaveCheck() {setError(''); setView('checks'); select(Math.max(0, criteria.findIndex(item => item.id === checkId)));}
  useInput((input, key) => {
    if (view === 'machina') return;
    if (key.ctrl && input === 'c') {
      if (closing || session.closing) return; // already shutting down
      if (chatBusy.current) {
        if (cancelPending.current) {onExit(130); return;}
        cancelPending.current = true; session.cancelAside(); return;
      }
      if (view === 'chat') {leaveChat(); return;}
      if (view === 'request' && confirmResolve.current) {backToContract(); return;}
      if (busy.current) {
        // Active work (readiness, contract, build): cancel it and stay in the session.
        if (cancelPending.current) {onExit(130); return;} // second press escalates to a hard exit
        cancelPending.current = true; setStage('Cancelling…'); session.cancel(); return;
      }
      // Idle: back out one layer; exit (130) only from the top menu/readiness.
      if (view === 'setup') {leaveSetup(); return;}
      if (view === 'previews') {openSetup(wanted.current); return;}
      if (view === 'saved' || view === 'past' || view === 'replays') {setView('menu'); select(home()); return;}
      if (view === 'crashed') {showPast(); return;}
      if (view === 'restricted') {setRepairPage(0); setView('repair'); select(0); return;}
      if (view === 'repair') {closeRepair(); return;}
      if (view === 'mirror') {setView('self-heal'); select(0); return;}
      if (view === 'self-heal' && (healEarlier || healMissing)) {setHealEarlier(false); setHealMissing(false); setHealPage(0); select(0); return;}
    if (view === 'postmortem' || view === 'records' || view === 'self-heal') {setView(recordsView()); select(0); return;}
      if (view === 'reason') {leaveReason(); return;}
      if (view === 'check') {leaveCheck(); return;}
      if (view === 'checks') {setView('result'); select(0); return;}
      if (view === 'replay-live') {setView('result'); select(0); return;}
      if (view === 'result' && resultDetails) {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0); return;}
      if (view === 'result' && past) {void stopPreview(); showPast(); return;}
      if (view === 'result' && projectMode && projectMore) {setProjectMore(false); select(0); return;}
      if (view === 'result') {void stopPreview(); void refresh(); return;}
      if (view === 'request' || view === 'confirm' || view === 'external') {setValue(''); setError(''); setView('menu'); select(home()); return;}
      onExit(130); return;
    }
    if (closing || session.closing) return;
    if (view === 'check' && shownCheckPages.length && (key.leftArrow || key.rightArrow)) {
      const count = shownCheckPages.length; setCheckPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'result' && resultDetails) {
      if (key.escape) {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0); return;}
      if (report && details && (key.leftArrow || key.rightArrow)) {const count = detailPages(report, details, planBefore).length; setDetailPage(page => (page + (key.leftArrow ? -1 : 1) + count) % count); return;}
    }
    if (view === 'past' && !busy.current) {
      if (key.leftArrow || key.rightArrow) {setPastFilter(filter => (filter + (key.leftArrow ? -1 : 1) + pastFilters.length) % pastFilters.length); select(0); return;}
      const run = pastShown[selectedRef.current];
      if (run && input === 'r' && run.resumable) {const blocked = paidBlock(); if (blocked) setError(`Cannot resume now: ${blocked}`); else void resumeSaved(run.directory); return;}
      if (run && input === 'd' && run.logged) {void openPast(run, 'records'); return;}
      if (run && input === 'h' && run.healOptions) {void openPast(run, 'self-heal'); return;}
      if (run && input === 'p' && run.logged) {void pinPast(run); return;}
    }
    if ((view === 'repair' || view === 'restricted') && repairShown?.diff && (key.leftArrow || key.rightArrow)) {
      const count = view === 'restricted' ? Math.max(1, diffPages(diffOf(repairShown.diff, repairShown.repair?.proof?.restricted ?? []), rows).length) : diffPages(repairShown.diff, rows).length + 1; setRepairPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'self-heal' && healMissing && (key.leftArrow || key.rightArrow)) {
      const count = missingPages(records?.gap, rows).length; setHealPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'self-heal' && (healEarlier || records?.heal?.options) && !healFixed && (key.leftArrow || key.rightArrow)) {
      const count = healEarlier ? earlierOptions.length : records!.heal!.options!.options.length; setHealPage(page => (page + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'records' && records && (key.leftArrow || key.rightArrow)) {
      const count = recordPages(records, columns, rows).length; setRecordPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'confirm' && contract && (key.leftArrow || key.rightArrow)) {
      const count = contractPages(contract, columns, contractRows).length; setPlanPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    if (view === 'chat') {
      const open = chatRef.current; if (!open || chatBusy.current) return;
      const focus = chatFocusRef.current; const last = chatOptions(open).length - 1; const top = chatEnded(open) ? 0 : -1;
      if (key.escape) leaveChat();
      else if (focus < 0 && (key.upArrow || key.downArrow)) {if (!(key.upArrow ? chatArrows.current?.up() : chatArrows.current?.down()) && key.downArrow) setChatFocus(0);} // the text first, then the options
      else if (key.downArrow) setChatFocus(Math.min(last, focus + 1));
      else if (key.upArrow) setChatFocus(Math.max(top, focus - 1));
      else if (key.return && focus >= 0) chooseChatOption(focus);
      else if (key.return && !value.trim()) setChatFocus(0); // nothing to send, so offer the ways out
      else if (focus >= 0 && top < 0 && !backend.demo && input && !key.ctrl && !key.meta && !key.tab) {setChatFocus(-1); setValue(value + terminalText(input.replace(/\r\n?|[\n\t]/g, ' ')));}
      return;
    }
    if (view === 'request' && confirmResolve.current) {
      if (key.escape) backToContract();
      if (key.tab) void startChat(value.trim() === draft.current ? '' : value, baseApp, contract);
      return;
    }
    if (key.tab && view === 'request' && !busy.current) {void startChat(value, baseApp); return;}
    if (key.escape && (view === 'request' || view === 'external') && !busy.current) {setValue(''); setError(''); setView('menu'); return;}
    if (key.escape && view === 'confirm' && contract?.resuming) {dropContract(); return;}
    if (key.escape && (view === 'replays' || view === 'past')) {setView('menu'); select(home()); return;}
    if (key.escape && view === 'setup') {leaveSetup(); return;}
    if (key.escape && view === 'previews' && !libraryBusy) {openSetup(wanted.current); return;}
    if (key.escape && view === 'crashed') {showPast(); return;}
    if (key.escape && view === 'result' && past) {void stopPreview(); showPast(); return;}
    if (key.escape && view === 'result' && projectMode) {if (projectMore) {setProjectMore(false); select(0);} else {void stopPreview(); void refresh();} return;}
    if (key.escape && view === 'restricted') {setRepairPage(0); setView('repair'); select(0); return;}
    if (key.escape && view === 'repair') {closeRepair(); return;}
    if (key.escape && view === 'account') {resolveAccount(false); return;}
    if (key.escape && view === 'mirror') {setView('self-heal'); select(0); return;}
    if (key.escape && view === 'self-heal' && (healEarlier || healMissing)) {setHealEarlier(false); setHealMissing(false); setHealPage(0); select(0); return;}
    if (key.escape && (view === 'postmortem' || view === 'records' || view === 'self-heal')) {setView(recordsView()); select(0); return;}
    if (key.escape && view === 'check') {leaveCheck(); return;}
    if (key.escape && view === 'checks') {setView('result'); select(0); return;}
    if (key.escape && view === 'reason') {leaveReason(); return;}
    if (key.escape && view === 'replay-live') {setView('result'); select(0); return;}
    if (key.escape && view === 'confirm') {if (chatRef.current?.exchanges.length) void startChat('', baseApp, contract); else if (backend.demo) dropContract(); else {setValue(draft.current); setView('request');} return;}
    if (view !== 'menu' && view !== 'setup' && view !== 'result' && view !== 'confirm' && view !== 'saved' && view !== 'previews' && view !== 'past' && view !== 'replays' && view !== 'replay-live' && view !== 'crashed' && view !== 'postmortem' && view !== 'records' && view !== 'self-heal' && view !== 'mirror' && view !== 'repair' && view !== 'restricted' && view !== 'account' && view !== 'checks' && view !== 'check') return;
    if (libraryBusy) return;
    if (key.upArrow || key.downArrow) {
      const direction = key.upArrow ? -1 : 1; trail.moved();
      let index = selectedRef.current;
      do {index = (index + direction + choices.length) % choices.length;} while (choices[index]?.disabled);
      select(index);
    }
    if (key.return) {
      const choice = choices[selectedRef.current]; if (!choice || choice.disabled) return;
      trail.leave(choice.id);
      if (view === 'menu' && needsSetup[choice.id] && !readiness?.ready) {openSetup(choice.id); return;} // explained only now that it is in the way
      if (choice.id === 'machina' || choice.id === 'machina-suggestion') {machinaReturn.current = {view, selected: selectedRef.current}; setMachinaSuggestion(choice.id === 'machina-suggestion' ? machinaRunSuggestion : undefined); setView('machina'); select(0);}
      if (choice.id === 'setup') openSetup();
      if (choice.id === 'setup-back') leaveSetup();
      if (choice.id === 'previews-back') openSetup(wanted.current);
      if (choice.id === 'replay-toggle') {trail.jump(); toggleOfflineReplay(); wanted.current = undefined; setView('menu');}
      if (choice.id === 'replay-list' || choice.id === 'refresh-replays') void browseReplays();
      if (choice.id.startsWith('replay:')) {const run = replayRuns.find(item => item.directory === choice.id.slice(7)); if (run) void startReplay(run);}
      if (choice.id === 'replay-live') {setView('replay-live'); select(0);}
      if (choice.id === 'replay-live-cancel') {setView('result'); select(0);}
      if (choice.id === 'replay-live-go' && replayOutcome) void startReplay({directory: replayOutcome.source, name: basename(replayOutcome.source), project: replayOutcome.report.externalProject ?? ''}, true);
      if (choice.id === 'past-runs') {void stopPreview(); showPast();}
      if (choice.id.startsWith('past:')) {const run = pastShown.find(item => item.directory === choice.id.slice(5)); if (run) void openPast(run);}
      if (choice.id === 'resume-run' && past) void resumeSaved(past.directory);
      if (choice.id === 'reuse-request' && past) void reuseRequest(past);
      if (choice.id === 'pin') void togglePin();
      if (choice.id === 'reject' && recordsFor) askReason('rejected', recordsFor);
      if (choice.id === 'records') {setError(''); setRecordPage(0); setView('records'); select(0);}
      if (choice.id === 'run-folder' && recordsFor) (backend.open ?? openBrowser)(pathToFileURL(recordsFor).href);
      if (choice.id === 'repair-start' || choice.id === 'repair-replace') beginRepair(choice.id === 'repair-replace');
      if (choice.id === 'mirror-keep') {setView('self-heal'); select(0);}
      if (choice.id === 'repair-open') {const directory = report?.selfHeal ?? recordsFor; setError(''); if (directory) void openRepair(directory);}
      if (choice.id === 'repair-continue') goOnWithRepair();
      if (choice.id === 'account-stop' || choice.id === 'account-go') resolveAccount(choice.id === 'account-go');
      if (choice.id === 'repair-prove') void repairStep(2, 'Testing the repair', (directory, signal) => recordsApi.proveRepair(directory, signal, onStage));
      if (choice.id === 'repair-restricted') {setRepairPage(0); setView('restricted'); select(0);}
      if (choice.id === 'restricted-back') {setRepairPage(0); setView('repair'); select(0);}
      if (choice.id === 'restricted-apply') void repairStep(3, 'Applying the repair', (directory, signal) => recordsApi.applyRepair(directory, {accepted: true, restricted: true}, signal, onStage));
      if (choice.id === 'repair-apply') void repairStep(3, 'Applying the repair', (directory, signal) => recordsApi.applyRepair(directory, {accepted: true}, signal, onStage));
      if (choice.id === 'repair-undo') void repairStep(undefined, 'Undoing the repair', directory => recordsApi.undoRepair(directory));
      if (choice.id === 'repair-discard') void repairStep(undefined, 'Discarding the repair', directory => recordsApi.discardRepair(directory));
      if (choice.id === 'repair-back') closeRepair();
      if (choice.id === 'self-heal') openHeal();
      if (choice.id === 'heal-online') toggleOfflineReplay();
      if (choice.id === 'heal-go') void proposeHeal();
      if (choice.id === 'heal-earlier' || choice.id === 'heal-current') {setHealEarlier(choice.id === 'heal-earlier'); setHealMissing(false); setHealPage(0); select(0);}
      if (choice.id === 'heal-missing') {setHealMissing(true); setHealPage(0); select(0);}
      if (choice.id === 'heal-resume' && recordsFor) void resumeSaved(recordsFor);
      if (choice.id.startsWith('heal-option:')) {const option = Number(choice.id.slice(12)); setHealPage(option - 1); void decideHeal({choice: 'option', option}).then(() => {if (alive.current) select(backend.demo && option !== backend.demo.repairOption ? 1 : 0);});}
      if (choice.id === 'heal-own' && recordsFor) askReason('own-fix', recordsFor);
      if (choice.id === 'heal-decline') void decideHeal({choice: 'declined'}).then(() => {if (alive.current) {setView(recordsView()); select(0);}});
      if (choice.id === 'heal-back') {setView(recordsView()); select(0);}
      if (choice.id === 'postmortem') {setError(''); setView('postmortem'); select(0);}
      if (choice.id === 'postmortem-go') void writePostmortem();
      if (choice.id === 'postmortem-back') {setView(recordsView()); select(0);}
      if (choice.id === 'saved-apps' || choice.id === 'refresh-saved') void browse('saved');
      if (choice.id === 'preview-servers' || choice.id === 'refresh-previews') void browse('previews');
      if (choice.id === 'library-back') {setView('menu'); select(home());}
      if (choice.id.startsWith('saved:')) void openSaved(choice.id.slice(6));
      if (choice.id.startsWith('stop:')) void stopServers(Number(choice.id.slice(5)));
      if (choice.id === 'stop-all') void stopServers('all');
      if (choice.id === 'exit') onExit(0);
      if (choice.id === 'new') newApp();
      if (['external', 'new-chat', 'new-failing', 'new-fault'].includes(choice.id)) startWork(choice.id);
      if (choice.id === 'project-more' || choice.id === 'project-less') {setProjectMore(choice.id === 'project-more'); select(0);}
      if (choice.id === 'pending-checks' || choice.id === 'read-checks') {setError(''); setCheckNotice(''); setView('checks'); select(0);}
      if (choice.id.startsWith('check:')) {setError(''); setCheckNotice(''); setCheckId(choice.id.slice(6)); setCheckPage(0); setView('check'); select(0);}
      if (choice.id === 'checks-back') {setView('result'); select(0);}
      if (choice.id === 'check-back') leaveCheck();
      if (choice.id === 'check-works' && report) askReason('works', report.runDirectory);
      if (choice.id === 'check-broken' && report) askReason('broken', report.runDirectory);
      if (choice.id === 'check-undo') void confirmCheck(undefined);
      if (['artifacts', 'project-overview', 'project-about'].includes(choice.id)) {detailReturnProject.current = projectMode; setDetailPlan(choice.id !== 'artifacts'); setResultDetails(true); setDetailPage(0); setProjectMode(false); select(0);}
      if (choice.id === 'result-summary') {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0);}
      if (choice.id === 'improve') void improveApp();
      if (choice.id === 'recheck') void refresh(undefined, 'setup');
      if (choice.id === 'switch') switchRuntime();
      if (choice.id === 'proceed') {if (!repairing) trail.clear(); setStage(contract?.resuming ? 'Verifying current source' : repairing ? 'Repairing Machina' : 'Building'); setView('running'); approve();}
      if (choice.id === 'talk') void startChat('', baseApp, contract);
      if (choice.id === 'menu') dropContract();
      if (choice.id === 'back') {void stopPreview(); void refresh();}
      if (choice.id === 'preview' && report?.build) {
        if (previewUrl) (backend.open ?? openBrowser)(previewUrl);
        else startPreview(report.build);
      }
      if (choice.id === 'stop-preview') {void stopPreview(); select(0);}
    }
  });
  const chat = chatRef.current;
  // Messages sent about the waiting contract are not in its run yet, but they have been spent.
  const asides = totals(chat?.record().calls.slice(countedCalls.current) ?? []).spent;
  const shownContract = contract && {...contract, ...(contract.spent && (asides.known_usd || asides.unknown_calls) ? {chatted: true,
    spent: {known_usd: contract.spent.known_usd + asides.known_usd, unknown_calls: contract.spent.unknown_calls + asides.unknown_calls}} : {})};
  return <>
    <Static key={runIndex} items={entries}>{entry => <Box key={entry.id} paddingX={1} marginY={1}><ProgressSummary progress={entry.progress} noColor={noColor}/></Box>}</Static>
    <Box flexDirection="column" paddingX={1} width={columns}>
      <Box justifyContent="space-between">
        <Text bold {...textStyle('heading', noColor)}>Software Factory · Machina</Text>
        {(view === 'menu' || view === 'request' || view === 'setup') && <SetupStatus checking={busy.current && !readiness} readiness={readiness} demo={Boolean(backend.demo)} noColor={noColor}/>}
      </Box>
      {offlineReplay && <ReplayIndicator liveFrom={view === 'running' ? replayLive : (view === 'result' || view === 'replay-live') && replayResult ? replayOutcome?.liveFrom : undefined} noColor={noColor}/>}
      {(backend.demo || report?.demo) && <Text {...textStyle('warning', noColor)}>Demo · scripted agents, no model calls · checks are real</Text>}
      {externalProject && !(view === 'result' && projectMode) && ['request', 'chat', 'confirm', 'running', 'result'].includes(view) && <Text>External project: {terminalText(externalProject)}</Text>}
      {backend.demo && (view === 'menu' || view === 'confirm') && demoRequest && <Text>Request: {demoRequest}</Text>}
      {healShown !== undefined && <HealSteps current={healShown} running={view === 'running'} stuck={healShown === 3 && Boolean((view === 'result' ? repairOfRun : view === 'self-heal' ? records?.heal?.repair : repairShown?.repair)?.proof?.blocked.length)} demo={Boolean(backend.demo)} noColor={noColor}/>}
      {view === 'machina' && <MachinaView settings={readiness?.settings && {...readiness.settings, runtime: readiness.runtime ?? readiness.settings.runtime}} session={session} api={backend.introspection} initialSuggestion={machinaSuggestion} offline={offlineReplay} demo={Boolean(backend.demo)} noColor={noColor}
        onBack={() => {setView(machinaReturn.current.view); select(machinaReturn.current.selected);}}
        onRepair={id => {void (backend.past ?? listPastRuns)().then(runs => {const found = runs.find(run => basename(run.directory) === id); if (found) void openPast(found, 'self-heal'); else setError('The failed run is no longer available.');}).catch(cause => setError(String(cause)));}}/>}
      {view === 'readiness' && <Text>Checking setup…</Text>}
      {view === 'setup' && <>
        <SetupView checks={readiness?.checks ?? []} runtime={activeRuntime} wanted={wanted.current && needsSetup[wanted.current]} noColor={noColor}/>
        <Box marginTop={1}><GroupedChoices choices={choices} selected={selected} rows={rows} size={choices.length} labelWidth={26} noColor={noColor}/></Box>
      </>}
      {view === 'menu' && <Box marginTop={1}><GroupedChoices choices={choices} selected={selected} rows={rows} size={choices.length} labelWidth={backend.demo ? 44 : offlineReplay ? 38 : 26} noColor={noColor}/></Box>}
      {(view === 'saved' || view === 'previews') && <Box flexDirection="column" marginY={1}>
        <Text bold>{view === 'saved' ? 'Saved apps' : 'Preview servers'}</Text>
        {libraryBusy ? <Text>Loading…</Text> : <>
          {view === 'saved' && !savedRuns.length && <Text>No saved apps found.</Text>}
          {view === 'previews' && !previewServers.length && <Text>No running preview servers.</Text>}
          <Choices choices={choices} selected={selected} noColor={noColor}/>
        </>}
        {!!notice && <Text {...textStyle('notice', noColor)}>{terminalText(notice)}</Text>}
      </Box>}
      {view === 'past' && <PastRunsView runs={pastShown} all={pastRuns ?? []} filter={pastFilter} selected={selected} columns={columns} rows={rows} loading={pastBusy} noColor={noColor}/>}
      {view === 'past' && !!notice && <Text {...textStyle('notice', noColor)}>{terminalText(notice)}</Text>}
      {view === 'crashed' && past && <>
        <PastRunHeader run={past} criteria={[]} failure={records?.failure} noColor={noColor}/>
        <GroupedChoices choices={choices} selected={selected} rows={rows} noColor={noColor}/>
      </>}
      {view === 'records' && records && recordsFor && <>
        <RecordsView records={records} directory={recordsFor} page={recordPage} columns={columns} rows={rows} noColor={noColor}/>
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {view === 'restricted' && repairShown?.repair && <><RestrictedView repair={repairShown.repair} diff={repairShown.diff} page={repairPage} rows={rows} noColor={noColor}/><Choices choices={choices} selected={selected} noColor={noColor}/></>}
      {view === 'repair' && repairShown && <>
        {repairShown.repair ? <RepairView repair={repairShown.repair} diff={repairShown.diff} page={repairPage} rows={rows} demo={Boolean(backend.demo)} noColor={noColor}/> : <Text>This run left no repair in Mirror.</Text>}
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {view === 'account' && accountAsked && <><AccountQuestion windows={accountAsked} noColor={noColor}/><Choices choices={choices} selected={selected} noColor={noColor}/></>}
      {view === 'mirror' && mirrorBusy && <><MirrorQuestion busy={mirrorBusy} demo={Boolean(backend.demo)} noColor={noColor}/><Choices choices={choices} selected={selected} noColor={noColor}/></>}
      {view === 'self-heal' && records?.heal && <>
        {records.heal.earlier && <Text {...textStyle('warning', noColor)}>This failure came back after a fix: {terminalText(records.heal.earlier)}</Text>}
        {healMissing ? <MissingSourceView gap={records.gap} page={healPage} rows={rows} columns={columns} noColor={noColor}/> : !healFixed && healEarlier && earlierOptions.length ? (shown => <SelfHealView heal={{options: shown.attempt.options, decision: shown.attempt.decision}} page={shown.option} earlier={{name: `Earlier diagnosis ${shown.number}, option`, outcome: attemptText(shown.attempt)}} demo={records.demo} noColor={noColor}/>)(earlierOptions[Math.min(healPage, earlierOptions.length - 1)])
        : !healFixed && records.heal.options ? <SelfHealView heal={records.heal} page={healPage} demo={records.demo} noColor={noColor}/> : <HealQuestion records={records} {...(healFixed ? {fixed: healFixed} : {})} checking={healChecking} resumable={healResumable} demo={Boolean(backend.demo)} noColor={noColor}/>}
        {healMissing || healEarlier || records.heal.options && !healFixed ? <Choices choices={choices} selected={selected} noColor={noColor}/>
          : <GroupedChoices choices={choices} selected={selected} rows={rows} size={9} labelWidth={Math.max(...choices.map(choice => choice.label.length + (choice.disabled ? 14 : 0))) + 3} noColor={noColor}/>}
      </>}
      {view === 'postmortem' && <>
        {records?.postmortem ? <PostmortemView postmortem={records.postmortem} demo={records.demo} noColor={noColor}/> : <Box flexDirection="column" marginY={1}>
          <Text bold>Create a postmortem?</Text>
          <Text>One call explains this failure from the saved diagnosis and a short timeline. Source and raw logs are not sent.</Text>
          <Text {...textStyle('warning', noColor)}>{backend.demo ? 'In the demo, the reply is scripted and costs nothing. A real one can cost up to $0.50.' : activeRuntime === 'codex' ? 'Codex does not report a dollar cost, so the cost will be unknown.' : `It can cost up to $${POSTMORTEM_USD.toFixed(2)}, apart from the run's own allowance.`}</Text>
        </Box>}
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {view === 'checks' && <>
        <CheckList criteria={criteria} choices={choices} selected={selected} noColor={noColor}/>
        {!!checkNotice && <Text {...textStyle('notice', noColor)}>{terminalText(checkNotice)}</Text>}
      </>}
      {view === 'check' && criterion && <>
        <CheckDetail criterion={criterion} pages={shownCheckPages} page={checkPage} noColor={noColor}/>
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {view === 'reason' && <>
        {(reason.current?.kind === 'works' || reason.current?.kind === 'broken') && criterion && <Box marginY={1}><Text bold>{terminalText(criterion.id)}  {oneLine(criterion.title)}</Text></Box>}
        {reason.current?.kind === 'cancelled' && report && <ResultSummary report={report} editing={Boolean(report.baseApp || report.externalProject)} usage={details?.usage} noColor={noColor}/>}
        <Text bold>{reason.current?.kind === 'works' ? 'How did you check it? Press Enter to confirm without a note.' : reason.current?.kind === 'broken' ? 'What did you see?' : reason.current?.kind === 'own-fix' ? 'What should change in Machina?' : reason.current?.kind === 'rejected' ? 'What is not what you asked for? Press Enter to skip the explanation.' : `${reason.current?.kind === 'discarded' ? 'Contract discarded. ' : ''}Why? Press Enter to skip.`}</Text>
        <Box borderStyle="round" borderColor={textStyle('input', noColor).color} paddingX={1}>
          <TextField {...field} kind="note" value={value} focus={!closing} onSubmit={input => {history.add('note', input); void submitReason(input);}}/>
        </Box>
      </>}
      {view === 'replays' && <Box flexDirection="column" marginY={1}>
        <Text bold>Replay a saved run</Text>
        <Text {...textStyle('muted', noColor)}>External-project runs whose project still exists. Output goes to replays/, never to runs/.</Text>
        {libraryBusy ? <Text>Loading…</Text> : <>
          {!replayRuns.length && <Text>No replayable runs found. Generated-app runs and runs whose project is gone can't be replayed.</Text>}
          <Choices choices={choices} selected={selected} noColor={noColor}/>
        </>}
      </Box>}
      {view === 'replay-live' && replayOutcome?.stop && <>
        <ContinueLive outcome={replayOutcome} noColor={noColor}/>
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {view === 'external' && <Box flexDirection="column" marginY={1}>
        <Text bold>Absolute path to the existing project:</Text>
        <Box borderStyle="round" borderColor={textStyle('input', noColor).color} paddingX={1}>
          <TextField {...field} kind="path" value={value} focus={!closing}
            onSubmit={input => {history.add('path', input); void attachExternalProject(input);}} placeholder="/absolute/path/to/project"/>
        </Box>
        <Text {...textStyle('muted', noColor)}>Changes are made directly in this project after you approve the contract.</Text>
      </Box>}
      {view === 'request' && <Box flexDirection="column" marginY={1}>
        <Text bold>{baseApp || externalProject ? 'Describe the improvements to this app:' : 'Describe the app you want to build:'}</Text>
        {baseApp && <Text {...textStyle('muted', noColor)}>Existing source and assets: {terminalText(baseApp.source)}</Text>}
        <Box borderStyle="round" borderColor={textStyle('input', noColor).color} paddingX={1}>
          <TextField {...field} kind="message" value={value} focus={!closing}
            onSubmit={submitRequest} placeholder={baseApp || externalProject ? 'Describe what to change or add to the existing app' : 'A habit tracker with daily completion, streaks, and persistence'}/>
        </Box>
        <Text {...textStyle('muted', noColor)}>{confirmResolve.current ? 'Your contract is kept. Only a changed request writes a new one, with a paid call.' : 'Not sure about the details? Press Tab to talk it through first.'}</Text>
      </Box>}
      {view === 'chat' && chat && <Box flexDirection="column" marginTop={1}>
        <ChatView name={(baseApp || externalProject) && baseName} exchanges={chat.exchanges} brief={chat.brief} changes={confirmResolve.current ? chat.changes() : undefined} spent={chat.spent()} lastCost={chat.lastCost()}
          limit={chat.limit} pending={pendingMessage} seconds={elapsed} columns={columns} rows={rows} demo={Boolean(backend.demo)} noColor={noColor}>
          {pendingMessage === undefined && <>
            {chatEnded(chat) ? <Text {...textStyle('warning', noColor)}>{chatEnded(chat)}</Text>
              : <Box borderStyle="round" borderColor={textStyle(chatFocus < 0 ? 'input' : 'muted', noColor).color} borderDimColor={chatFocus >= 0 && !noColor} paddingX={1}>
                <TextField {...field} kind="message" value={value} focus={!closing && chatFocus < 0} readOnly={Boolean(backend.demo)} arrows={chatArrows} tone={chatFocus < 0 ? 'input' : 'muted'}
                  placeholder={chat.exchanges.length || confirmResolve.current ? 'Ask or change something' : 'Describe your idea'}
                  onSubmit={input => {if (chatFocusRef.current < 0) void sendMessage(input);}}/>
              </Box>}
            <ChatOptions options={chatOptions(chat)} selected={chatFocus} noColor={noColor}/>
          </>}
        </ChatView>
        <Text> </Text>
      </Box>}
      {view === 'confirm' && <Box flexDirection="column" marginY={1}>
        {contract && <ContractView contract={shownContract!} rows={contractRows} page={planPage} columns={columns} improving={(baseApp || externalProject) && baseName} estimate={estimate} scripted={Boolean(backend.demo)}
          runtime={backend.demo ? 'scripted agents' : activeRuntime === 'codex' ? 'Codex' : 'Claude'} rounds={readiness?.settings?.limits.cycles} allowance={readiness?.settings?.limits.allowance_usd} noColor={noColor}/>}
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </Box>}
      {view === 'running' && <Box flexDirection="column" marginY={1}>
        {progress ? <ProgressView progress={progress} title={repairing ? REPAIR_TITLE : backend.demo?.name ?? draft.current.split('\n')[0]} now={Date.now()} demo={Boolean(backend.demo)} noColor={noColor} external={Boolean(externalProject)} repair={repairing ? repairFix.current : undefined}/>
          : <Text {...textStyle('warning', noColor)}>{terminalText(stage)} · {elapsed}s</Text>}
        {progress?.advisory && rows >= 32 && !error && stage !== 'Cancelling…' && !progress.rounds.some(round => !round.outcome && round.step === 'build' && round.note) && <Text wrap="truncate-end" {...textStyle('muted', noColor)}>{selfSuggestionText(progress.advisory)} Introspection is advised.</Text>}
        {progress?.observationsUnavailable && rows >= 32 && <Text {...textStyle('warning', noColor)}>Machina observations unavailable</Text>}
        {progress && stage === 'Cancelling…' && <Box marginTop={1}><Text {...textStyle('warning', noColor)}>Cancelling… saving what was done so far</Text></Box>}
      </Box>}
      {view === 'result' && <>
        {report && projectMode && project && <>
          <ProjectHome project={project} report={report} name={savedRuns.find(run => run.file === report.report)?.name ?? details?.name ?? ''} criteria={criteria} noColor={noColor}/>
          {previewUrl && <Text {...textStyle('input', noColor)}>Local app: {previewUrl}</Text>}
          {!!previewError && <Text {...textStyle('error', noColor)}>Preview error: {terminalText(previewError)}</Text>}
        </>}
        {report && replayResult && !resultDetails && replayOutcome && <ReplaySummary outcome={replayOutcome} noColor={noColor}/>}
        {report && !replayResult && !projectMode && !resultDetails && <>
          {past ? <PastRunHeader run={past} report={report} repair={repairOfRun} criteria={criteria} failure={records?.failure} noColor={noColor}/> : <ResultSummary report={report} editing={Boolean(baseApp || report.baseApp || externalProject || report.externalProject)} usage={details?.usage} failure={records?.failure} repair={repairOfRun} noColor={noColor}/>}
          {previewUrl && <Text {...textStyle('input', noColor)}>Local app: {previewUrl}</Text>}
          {!!previewError && <Text {...textStyle('error', noColor)}>Preview error: {terminalText(previewError)}</Text>}
        </>}
        {report && details && resultDetails && <ResultDetails report={report} details={details} page={detailPage} before={planBefore} columns={columns} logged={Boolean(records)} diagnosed={Boolean(records?.failure)} noColor={noColor}/>}
        {past && !resultDetails ? <GroupedChoices choices={choices} selected={selected} rows={rows} noColor={noColor}/> : projectMode && !resultDetails ? <GroupedChoices choices={choices} selected={selected} rows={rows} size={8} labelWidth={28} noColor={noColor}/> : <Choices choices={choices} selected={selected} noColor={noColor}/>}
      </>}
      {!!error && <Text {...textStyle('error', noColor)}>Error: {terminalText(error)}</Text>}
      {view !== 'machina' && <Text {...textStyle('muted', noColor)}>{closing ? 'Stopping processes and saving available artifacts…' :
        view === 'self-heal' && healMissing ? `${missingPages(records?.gap, rows).length > 1 ? '←/→ switch page · ' : ''}Enter or Esc/Ctrl+C back` :
        view === 'self-heal' ? `${records?.heal?.options && records.heal.options.options.length > 1 ? '←/→ other options · ' : ''}↑/↓ choose · Enter select · Esc/Ctrl+C back` :
        view === 'account' ? '↑/↓ choose · Enter select · Esc stop here · Ctrl+C cancel the run' :
        view === 'mirror' ? '↑/↓ choose · Enter select · Esc/Ctrl+C back' :
        view === 'repair' || view === 'restricted' ? `${repairShown?.diff ? '←/→ switch page · ' : ''}↑/↓ choose · Enter select · Esc/Ctrl+C back` :
        view === 'setup' || view === 'previews' ? '↑/↓ choose · Enter select · Esc/Ctrl+C back' :
        view === 'past' ? pastHint(pastShown[selected]) :
        view === 'crashed' || view === 'result' && past && !resultDetails ? '↑/↓ choose · Enter select · Esc/Ctrl+C back to past runs' :
        view === 'result' && projectMode && !resultDetails ? `↑/↓ choose · Enter select · Esc/Ctrl+C back${projectMore ? '' : ' to menu'}` :
        view === 'checks' ? '↑/↓ choose · Enter open · Esc/Ctrl+C back' :
        view === 'check' ? '←/→ switch page · ↑/↓ choose · Enter select · Esc/Ctrl+C back' :
        view === 'reason' ? reason.current?.kind === 'works' || reason.current?.kind === 'broken' ? `Enter save${earlier('note')} · Esc/Ctrl+C back` : reason.current?.kind === 'rejected' || reason.current?.kind === 'own-fix' ? `Enter save${earlier('note')} · Esc/Ctrl+C back` : `Enter continue${earlier('note')} · Esc/Ctrl+C skip` :
        view === 'records' ? '←/→ switch page · ↑/↓ choose · Enter select · Esc/Ctrl+C back' :
        view === 'external' ? `Enter open project${earlier('path')} · Esc/Ctrl+C back` :
        view === 'request' ? confirmResolve.current ? `Enter continue${earlier('message')} · Tab talk it through · Esc back to the contract` : `Enter write the contract${earlier('message')} · Tab talk it through · Esc/Ctrl+C back` :
        view === 'chat' ? pendingMessage !== undefined ? 'Ctrl+C cancels this message' : chatFocus < 0 ? `Enter send${earlier('message')} · ↓ options below · Esc back` : '↑/↓ choose · Enter select · Esc back' : view === 'confirm' ? `←/→ switch page · ↑/↓ choose · Enter select · Esc ${contract?.resuming ? 'cancel' : backend.demo ? 'back' : chatRef.current?.exchanges.length ? 'back to chat' : 'change request'} · Ctrl+C cancels` :
        view === 'running' ? 'Ctrl+C cancels · press again to force exit' :
        view === 'result' && resultDetails ? '←/→ switch page · Esc/Ctrl+C back · ↑/↓ choose · Enter select' :
        view === 'replay-live' ? '↑/↓ choose · Enter select · Esc back to the replay result' :
        view === 'result' || view === 'saved' || view === 'replays' || view === 'postmortem' ? '↑/↓ choose · Enter select · Ctrl+C back' : '↑/↓ choose · Enter select · Ctrl+C exit'}</Text>}
    </Box>
  </>;
}
