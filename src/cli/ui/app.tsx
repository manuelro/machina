import {listSavedApps, loadSavedRun, type SavedApp} from '../../factory/saved-run.js';
import {listPreviewServers, stopPreviewServers, type PreviewInfo} from '../../factory/preview-registry.js';
import {useEffect, useRef, useState} from 'react';
import {Box, Static, Text, useInput, useWindowSize} from 'ink';
import TextInput from 'ink-text-input';
import {isVerificationPending} from '../../factory/review-outcome.js';
import {ResultSummary, ResultDetails, detailPages, resultPresentation} from './result.js';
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
import {Bullets, ChangePlanPage, planPageCount} from './change-plan.js';
import {Choices, type Choice} from './choices.js';
import {textStyle} from './theme.js';
import {terminalText} from './terminal_text.js';
import {checkReadiness, type Check, type Readiness, type Runtime} from '../readiness.js';
import {createApp, type FactoryEvent, type RunReport, type Approval, type ContractPreview, type BaseApp} from '../../factory/controller.js';
import {estimate as estimateRun, type RunEstimate} from '../../factory/estimate.js';
import {createPreviewServer, openBrowser, type Preview} from '../../factory/preview.js';
import type {Settings} from '../../factory/settings.js';

type View = 'readiness' | 'menu' | 'request' | 'chat' | 'confirm' | 'running' | 'result' | 'saved' | 'previews';
export type Services = {
  /** Runs one fixed request with scripted agents instead of asking for one. */
  demo?: {name: string; request: string; improvement: string; chat: Record<'idea' | 'contract' | 'improvement', string[]>};
  chat?: typeof openChat;
  readiness: (signal: AbortSignal, onCheck: (check: Check) => void, selected?: Runtime) => Promise<Readiness>;
  create: (request: string, settings: Settings, signal: AbortSignal, onEvent: (event: FactoryEvent) => void, deps?: {baseApp?: BaseApp; chat?: ChatRecord; previousContract?: string; confirm?: (preview: ContractPreview) => Promise<Approval>}) => Promise<RunReport>;
  project?: typeof projectOverview;
  details?: typeof loadRunDetails;
  listRuns?: typeof listSavedApps;
  loadRun?: typeof loadSavedRun;
  listPreviews?: typeof listPreviewServers;
  stopPreviews?: typeof stopPreviewServers;
  preview?: (dist: string) => Promise<Preview>;
  open?: (url: string) => void;
  estimate: (request: string, settings: Settings, scope?: {criteria: number; assumptions: number}) => Promise<RunEstimate>;
};
export const services: Services = {readiness: checkReadiness, create: createApp, estimate: estimateRun};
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
  const [projectMode, setProjectMode] = useState(false);
  const [planPage, setPlanPage] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  // Session-only runtime selection; undefined uses settings.yml's default.
  const [runtimeChoice, setRuntimeChoice] = useState<Runtime>();
  const [estimate, setEstimate] = useState<RunEstimate>();
  const [contract, setContract] = useState<ContractPreview>();
  const draft = useRef('');
  const [baseApp, setBaseApp] = useState<BaseApp>();
  const [baseName, setBaseName] = useState('');
  const confirmResolve = useRef<((go: Approval) => void) | null>(null);
  const editRequested = useRef<false | 'menu' | {request: string; chat?: Chat}>(false);
  const chatRef = useRef<Chat | undefined>(undefined); // the open conversation; kept while its contract is reviewed
  const countedCalls = useRef(0); // chat messages whose cost the waiting run already includes
  const chatBusy = useRef(false);
  const chatScript = useRef<string[]>([]); // the demo's prepared messages
  // -1 is the reply field; 0 and up are the options below it. A ref, because keys can arrive faster than renders.
  const chatFocusRef = useRef(-1); const [chatFocus, setChatFocusState] = useState(-1);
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
  async function refresh(selected = runtimeChoice) {
    if (busy.current || session.closing) return;
    busy.current = true; setView('readiness'); setChecks([]); setError('');
    try {
      const result = await session.perform(signal => backend.readiness(signal, updateCheck, selected));
      if (alive.current && !session.closing) {setReadiness(result); setView('menu'); select(result.ready ? 0 : 1);}
    } catch (cause) {
      if (alive.current && !session.closing) {setReadiness(undefined); setError(cause instanceof Error ? cause.message : 'Readiness failed'); setView('menu'); select(1);}
    } finally {busy.current = false; cancelPending.current = false;}
  }
  function switchRuntime() {
    const active = readiness?.runtime ?? readiness?.settings?.runtime ?? 'claude';
    const next: Runtime = active === 'claude' ? 'codex' : 'claude';
    setRuntimeChoice(next); void refresh(next);
  }
  useEffect(() => {
    const removeCleanup = session.addCleanup(stopPreview);
    if (!initialReport) void refresh();
    return () => {alive.current = false; removeCleanup(); void stopPreview().catch(() => {});};
  }, []);
  useEffect(() => {
    if (view !== 'running' && pendingMessage === undefined) return;
    const started = Date.now(); setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now()-started)/1000)), 1000);
    return () => clearInterval(timer);
  }, [view, pendingMessage]);
  function newApp(chatFirst = false) {chatRef.current = undefined; setResultDetails(false); setExistingApp(false); setProjectMode(false); setProject(undefined); setBaseApp(undefined); void stopPreview(); setValue(''); setError(''); setReport(undefined); setEntries([]); setEstimate(undefined); setRunIndex(i => i+1); if (chatFirst) void startChat('', undefined); else if (backend.demo) void submit(backend.demo.request, undefined); else setView('request');}
  async function improveApp() {
    if (!report || busy.current || session.closing) return;
    const base = {runDirectory: report.runDirectory,
      source: report.status === 'agent_reviewed' && report.reviewedSource ? report.reviewedSource : report.latestWorkspace};
    await stopPreview(); chatRef.current = undefined;
    setBaseName(backend.demo?.name ?? (details?.name || 'this app'));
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
      setResultDetails(false); setExistingApp(true); setProject(overview); setProjectMode(true); setPlanPage(0);
      setReport(saved); setBaseApp(undefined); setEntries([]); setRunIndex(i => i + 1);
      setView('result'); select(0);
    } catch (cause) {setError(cause instanceof Error ? cause.message : 'Could not open saved app');}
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
  function resolveConfirm(go: Approval) {const resolve = confirmResolve.current; confirmResolve.current = null; resolve?.(go);}
  /** Open a conversation, or return to the current one. `message` is sent at once unless it is empty. */
  async function startChat(message: string, base: BaseApp | undefined, waiting?: ContractPreview) {
    const current = readiness?.settings; if (!current || session.closing) return;
    setError(''); setValue('');
    try {
      if (!chatRef.current) {
        chatScript.current = backend.demo?.chat[base ? 'improvement' : waiting ? 'contract' : 'idea'] ?? [];
        chatRef.current = await (backend.chat ?? openChat)({settings: {...current, runtime: readiness.runtime ?? current.runtime}, ...(base ? {baseApp: base} : {})});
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
    const request = input.trim();
    if (!confirmResolve.current) void submit(input, baseApp);
    else if (!request) setError('Describe an app before submitting.');
    else if (request === draft.current) backToContract();
    else rewriteContract(request);
  }
  function backToContract() {setError(''); setValue(''); setPlanPage(0); select(0); setView('confirm');}
  // The base app is passed in: state set just before this call is not visible here yet.
  async function submit(input: string, baseApp: BaseApp | undefined, chat?: Chat, replaces?: string) {
    if (busy.current || session.closing) return;
    const request = input.trim(); let rewrite: {request: string; chat?: Chat} | undefined; let shown: ContractPreview | undefined;
    if (!request) {setError('Describe an app before submitting.'); return;}
    draft.current = request; busy.current = true; editRequested.current = false; countedCalls.current = chat?.record().calls.length ?? 0;
    setError(''); setResultDetails(false); setReport(undefined); setProjectMode(false); setProject(undefined); setEstimate(undefined); setStage('Rechecking readiness'); setView('running'); setEntries([]); track();
    try {
      await session.perform(async signal => {
        const current = await backend.readiness(signal, updateCheck, runtimeChoice);
        if (!alive.current || session.closing) return;
        setReadiness(current);
        if (!current.ready || !current.settings) {
          setError(`A prerequisite changed. Fix it and ${chat ? 'choose' : 'press'} ${chat ? 'Write the contract' : 'Enter'} to recheck; your ${chat ? 'conversation' : 'draft'} is preserved.`);
          setView(chat ? 'chat' : backend.demo ? 'menu' : 'request'); return;
        }
        const runtime = current.runtime ?? current.settings.runtime;
        const settings = {...current.settings, runtime};
        // The run produces the contract (one paid call), then pauses here for the
        // operator to review the model-derived scope/estimate before building.
        const confirm = (preview: ContractPreview) => new Promise<Approval>(resolve => {
          confirmResolve.current = resolve;
          signal.addEventListener('abort', () => resolveConfirm(false), {once: true});
          void (async () => {
            let e; try {e = await backend.estimate(request, settings, {criteria: preview.criteria.length, assumptions: preview.assumptions.length});} catch { /* advisory */ }
            if (alive.current && !session.closing) {shown = preview; setEstimate(e); setContract(preview); setPlanPage(0); select(0); setView('confirm');}
          })();
        });
        const result = await backend.create(request, settings, signal, event => {
          if (!alive.current || session.closing) return;
          if (!cancelPending.current) setStage(event.message);
          if (event.progress) track(advance(progressRef.current, event.progress, Date.now()));
        }, {confirm, ...(baseApp ? {baseApp} : {}), ...(chat ? {chat: chat.record()} : {}), ...(replaces ? {previousContract: replaces} : {})});
        if (/cleanup failed/i.test(result.reason)) throw new Error(result.reason);
        if (!alive.current || session.closing) return;
        if (editRequested.current) {
          select(0);
          if (editRequested.current === 'menu') {chatRef.current = undefined; setValue(''); setView('menu');}
          else rewrite = editRequested.current;
          return;
        }
        // The run has its own copy, unless it was cancelled after more messages about its contract.
        if (chatRef.current?.record().calls.length === countedCalls.current) await chatRef.current.discard();
        chatRef.current = undefined;
        // Leave a short record of the rounds in the terminal, above the result.
        if (progressRef.current) setEntries([{id: nextId.current++, progress: finish(progressRef.current, result)}]);
        setProjectMode(false); setProject(undefined); setPlanPage(0); setReport(result); setView('result'); select(0);
      });
    } catch (cause) {
      if (alive.current && !session.closing) {
        setError(cause instanceof Error ? cause.message : 'Run failed'); setView('result'); select(0);
      }
    } finally {busy.current = false; cancelPending.current = false;}
    if (rewrite && alive.current && !session.closing) await submit(rewrite.request, baseApp, rewrite.chat, shown && contractText(shown));
  }
  const activeRuntime = readiness?.runtime ?? readiness?.settings?.runtime ?? runtimeChoice;
  const otherRuntime: Runtime = activeRuntime === 'codex' ? 'claude' : 'codex';
  const confirmChoices: Choice[] = [{id: 'proceed', label: 'Build it'}, {id: 'talk', label: 'Talk it through'}, {id: 'menu', label: 'Discard and go back to menu'}];
  // The demo scripts one improvement, to the app it just built. Other demo results cannot be continued.
  const canImprove = (report: RunReport) => backend.demo ? !report.baseApp && report.status === 'agent_reviewed' : !report.demo;
  const choices: Choice[] = view === 'saved' ? [
    ...savedRuns.map(run => ({id: `saved:${run.file}`, label: run.name, detail: `${run.verificationPending ? 'Verification pending · ' : ''}Updated ${new Date(run.modified).toLocaleString()}`})),
    {id: 'refresh-saved', label: 'Refresh saved apps'}, {id: 'library-back', label: 'Back to menu'},
  ] : view === 'previews' ? [
    ...previewServers.map(server => ({id: `stop:${server.port}`, label: `Stop preview at port ${server.port}`, detail: `${server.url}${server.reachable ? '' : ' · unreachable'} · ${server.root}`})),
    {id: 'stop-all', label: 'Stop all preview servers', disabled: !previewServers.length},
    {id: 'refresh-previews', label: 'Refresh preview servers'}, {id: 'library-back', label: 'Back to menu'},
  ] : view === 'confirm' ? confirmChoices : view === 'result' && resultDetails ? [
    {id: 'result-summary', label: 'Back to result'}, {id: 'back', label: 'Back to menu'}, {id: 'exit', label: 'Exit'},
  ] : view === 'result' ? [
    ...(report?.buildPassed && report.build ? [{id: 'preview', label: previewUrl
      ? report.workspaceMatchesBuild === false ? 'Open checked build in browser' : 'Open app in browser'
      : previewBusy ? 'Starting preview…' : report.workspaceMatchesBuild === false ? 'Preview last checked build' : 'Preview app in browser', disabled: previewBusy}] : []),
    ...(report && isVerificationPending(report) ? [{id: 'pending-checks', label: 'View pending checks'}] : []),
    ...(report && canImprove(report) ? [{id: 'improve', label: backend.demo ? 'Improve this app: add deleting' : report.baseApp && report.status !== 'agent_reviewed' ? 'Continue editing' : 'Improve this app'}] : []),
    ...(report ? [{id: 'artifacts', label: 'View details'},
      ...(!projectMode && project ? [{id: 'project-overview', label: 'Project overview and plan'}] : [])] : []),
    ...(!existingApp && !report?.baseApp ? [{id: 'new', label: backend.demo ? 'Run the demo again' : 'New app', disabled: !readiness?.ready}] : []),
    {id: 'back', label: 'Back to menu'}, {id: 'exit', label: 'Exit'},
    ...(previewUrl ? [{id: 'stop-preview', label: 'Stop preview server'}] : []),
  ] : backend.demo ? [{id: 'new', label: 'Run the demo', disabled: !readiness?.ready}, {id: 'new-chat', label: 'Run the demo, starting with a chat', disabled: !readiness?.ready}, {id: 'recheck', label: 'Recheck readiness'}, {id: 'exit', label: 'Exit'}]
  : [{id: 'new', label: 'New app', disabled: !readiness?.ready}, {id: 'recheck', label: 'Recheck readiness'},
    {id: 'switch', label: `Switch runtime (→ ${otherRuntime})`}, {id: 'exit', label: 'Exit'},
    {id: 'saved-apps', label: 'Saved apps'}, {id: 'preview-servers', label: 'Preview servers'}];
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
  function typed(input: string) {setValue(terminalText(input.replace(/\r\n?|\n/g, ' ')));}
  useInput((input, key) => {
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
      if (view === 'saved' || view === 'previews') {setView('menu'); select(readiness?.ready ? 0 : 1); return;}
      if (view === 'result' && resultDetails) {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0); return;}
      if (view === 'result') {void stopPreview(); void refresh(); return;}
      if (view === 'request' || view === 'confirm') {setValue(''); setError(''); setView('menu'); select(readiness?.ready ? 0 : 1); return;}
      onExit(130); return;
    }
    if (closing || session.closing) return;
    if (view === 'result' && resultDetails) {
      if (key.escape) {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0); return;}
      if (report && details && (key.leftArrow || key.rightArrow)) {const count = detailPages(report, details).length; setDetailPage(page => (page + (key.leftArrow ? -1 : 1) + count) % count); return;}
    }
    if (view === 'confirm' && contract && (key.leftArrow || key.rightArrow)) {
      const count = contractPages(contract, columns, contractRows).length; setPlanPage(page => (Math.min(page, count - 1) + (key.leftArrow ? -1 : 1) + count) % count); return;
    }
    const displayedPlan = view === 'result' && projectMode ? project?.plan : undefined;
    if (displayedPlan && (key.leftArrow || key.rightArrow)) {
      setPlanPage(page => (page + (key.leftArrow ? -1 : 1) + planPageCount(displayedPlan)) % planPageCount(displayedPlan)); return;
    }
    if (view === 'chat') {
      const open = chatRef.current; if (!open || chatBusy.current) return;
      const focus = chatFocusRef.current; const last = chatOptions(open).length - 1; const top = chatEnded(open) ? 0 : -1;
      if (key.escape) leaveChat();
      else if (key.downArrow) setChatFocus(Math.min(last, focus + 1));
      else if (key.upArrow) setChatFocus(Math.max(top, focus - 1));
      else if (key.return && focus >= 0) chooseChatOption(focus);
      else if (key.return && !value.trim()) setChatFocus(0); // nothing to send, so offer the ways out
      else if (focus >= 0 && top < 0 && !backend.demo && input && !key.ctrl && !key.meta && !key.tab) {setChatFocus(-1); typed(value + input);}
      return;
    }
    if (view === 'request' && confirmResolve.current) {
      if (key.escape) backToContract();
      if (key.tab) void startChat(value.trim() === draft.current ? '' : value, baseApp, contract);
      return;
    }
    if (key.tab && view === 'request' && !busy.current) {void startChat(value, baseApp); return;}
    if (key.escape && view === 'request' && !busy.current) {setValue(''); setError(''); setView('menu'); return;}
    if (key.escape && view === 'confirm') {if (chatRef.current?.exchanges.length) void startChat('', baseApp, contract); else if (backend.demo) dropContract(); else {setValue(draft.current); setView('request');} return;}
    if (view !== 'menu' && view !== 'result' && view !== 'confirm' && view !== 'saved' && view !== 'previews') return;
    if (libraryBusy) return;
    if (key.upArrow || key.downArrow) {
      const direction = key.upArrow ? -1 : 1;
      let index = selectedRef.current;
      do {index = (index + direction + choices.length) % choices.length;} while (choices[index]?.disabled);
      select(index);
    }
    if (key.return) {
      const choice = choices[selectedRef.current]; if (!choice || choice.disabled) return;
      if (choice.id === 'saved-apps' || choice.id === 'refresh-saved') void browse('saved');
      if (choice.id === 'preview-servers' || choice.id === 'refresh-previews') void browse('previews');
      if (choice.id === 'library-back') {setView('menu'); select(readiness?.ready ? 0 : 1);}
      if (choice.id.startsWith('saved:')) void openSaved(choice.id.slice(6));
      if (choice.id.startsWith('stop:')) void stopServers(Number(choice.id.slice(5)));
      if (choice.id === 'stop-all') void stopServers('all');
      if (choice.id === 'exit') onExit(0);
      if (choice.id === 'new') newApp();
      if (choice.id === 'new-chat') newApp(true);
      if (choice.id === 'project-overview') {setProjectMode(true); setPlanPage(0);}
      if (choice.id === 'pending-checks') {detailReturnProject.current = projectMode; setResultDetails(true); setDetailPage(1); setProjectMode(false); select(0);}
      if (choice.id === 'artifacts') {detailReturnProject.current = projectMode; setResultDetails(true); setDetailPage(0); setProjectMode(false); select(0);}
      if (choice.id === 'result-summary') {setResultDetails(false); setProjectMode(detailReturnProject.current); select(0);}
      if (choice.id === 'improve') void improveApp();
      if (choice.id === 'recheck') void refresh();
      if (choice.id === 'switch') switchRuntime();
      if (choice.id === 'proceed') {setStage('Building'); setView('running'); approve();}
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
      <Text bold {...textStyle('heading', noColor)}>Software Factory · Machina</Text>
      {(backend.demo || report?.demo) && <Text {...textStyle('warning', noColor)}>Demo · scripted agents, no model calls · checks are real</Text>}
      {backend.demo && (view === 'menu' || view === 'confirm') && demoRequest && <Text>Request: {demoRequest}</Text>}
      {(view === 'readiness' || view === 'menu' || view === 'request') && checks.map(check => <Text key={check.name}
        {...textStyle(check.state === 'ready' ? 'success' : check.state === 'blocked' ? 'error' : 'notice', noColor)}>
        {terminalText(`${check.name}: ${check.state}${check.detail ? ` · ${check.detail}` : ''}`)}
      </Text>)}
      {view === 'readiness' && <Text>Checking prerequisites…</Text>}
      {view === 'menu' && <><Text bold>{readiness?.ready ? 'Ready' : 'Blocked'}</Text><Choices choices={choices} selected={selected} noColor={noColor}/></>}
      {(view === 'saved' || view === 'previews') && <Box flexDirection="column" marginY={1}>
        <Text bold>{view === 'saved' ? 'Saved apps' : 'Preview servers'}</Text>
        {libraryBusy ? <Text>Loading…</Text> : <>
          {view === 'saved' && !savedRuns.length && <Text>No saved apps found.</Text>}
          {view === 'previews' && !previewServers.length && <Text>No running preview servers.</Text>}
          <Choices choices={choices} selected={selected} noColor={noColor}/>
        </>}
        {!!notice && <Text {...textStyle('notice', noColor)}>{terminalText(notice)}</Text>}
      </Box>}
      {view === 'request' && <Box flexDirection="column" marginY={1}>
        <Text bold>{baseApp ? 'Describe the improvements to this app:' : 'Describe the app you want to build:'}</Text>
        {baseApp && <Text {...textStyle('muted', noColor)}>Existing source and assets: {terminalText(baseApp.source)}</Text>}
        <Box borderStyle="round" borderColor={textStyle('input', noColor).color} paddingX={1}>
          <Text {...textStyle('input', noColor)}><TextInput value={value} showCursor focus={!closing}
            onChange={typed}
            onSubmit={submitRequest} placeholder={baseApp ? 'Describe what to change or add to the existing app' : 'A habit tracker with daily completion, streaks, and persistence'}/></Text>
        </Box>
        <Text {...textStyle('muted', noColor)}>{confirmResolve.current ? 'Your contract is kept. Only a changed request writes a new one, with a paid call.' : 'Not sure about the details? Press Tab to talk it through first.'}</Text>
      </Box>}
      {view === 'chat' && chat && <Box flexDirection="column" marginTop={1}>
        <ChatView name={baseApp && baseName} exchanges={chat.exchanges} brief={chat.brief} changes={confirmResolve.current ? chat.changes() : undefined} spent={chat.spent()} lastCost={chat.lastCost()}
          limit={chat.limit} pending={pendingMessage} seconds={elapsed} columns={columns} rows={rows} demo={Boolean(backend.demo)} noColor={noColor}>
          {pendingMessage === undefined && <>
            {chatEnded(chat) ? <Text {...textStyle('warning', noColor)}>{chatEnded(chat)}</Text>
              : <Box borderStyle="round" borderColor={textStyle(chatFocus < 0 ? 'input' : 'muted', noColor).color} borderDimColor={chatFocus >= 0 && !noColor} paddingX={1}>
                <Text {...textStyle(chatFocus < 0 ? 'input' : 'muted', noColor)}><TextInput value={value} showCursor={chatFocus < 0} focus={!closing && chatFocus < 0}
                  placeholder={chat.exchanges.length || confirmResolve.current ? 'Ask or change something' : 'Describe your idea'}
                  onChange={input => {if (!backend.demo) typed(input);}} onSubmit={input => {void sendMessage(input);}}/></Text>
              </Box>}
            <ChatOptions options={chatOptions(chat)} selected={chatFocus} noColor={noColor}/>
          </>}
        </ChatView>
        <Text> </Text>
      </Box>}
      {view === 'confirm' && <Box flexDirection="column" marginY={1}>
        {contract && <ContractView contract={shownContract!} rows={contractRows} page={planPage} columns={columns} improving={baseApp && baseName} estimate={estimate} scripted={Boolean(backend.demo)}
          runtime={backend.demo ? 'scripted agents' : activeRuntime === 'codex' ? 'Codex' : 'Claude'} rounds={readiness?.settings?.limits.cycles} allowance={readiness?.settings?.limits.allowance_usd} noColor={noColor}/>}
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </Box>}
      {view === 'running' && <Box flexDirection="column" marginY={1}>
        {progress ? <ProgressView progress={progress} title={backend.demo?.name ?? draft.current.split('\n')[0]} now={Date.now()} demo={Boolean(backend.demo)} noColor={noColor}/>
          : <Text {...textStyle('warning', noColor)}>{terminalText(stage)} · {elapsed}s</Text>}
        {progress && stage === 'Cancelling…' && <Box marginTop={1}><Text {...textStyle('warning', noColor)}>Cancelling… saving what was done so far</Text></Box>}
      </Box>}
      {view === 'result' && <>
        {report && projectMode && project && <Box flexDirection="column" marginY={1}>
          <Text bold>Project overview</Text>
          <Text {...textStyle(resultPresentation(report, Boolean(report.baseApp)).tone, noColor)}>Saved run: {resultPresentation(report, Boolean(report.baseApp)).title}</Text>
          <Text>{terminalText(project.summary)}</Text>
          <Text>Saved stack: {terminalText(project.stack.join(', ') || 'not recorded')}</Text>
          <Text>App source: {terminalText(project.source)}</Text>
          <Text bold>Current source areas (inventory)</Text>
          <Text>{terminalText(project.modules.slice(0, 12).join(', ') || 'none available')}{project.modules.length > 12 ? ` · ${project.modules.length - 12} more areas` : ''}</Text>
          {!!project.note && <Text {...textStyle('warning', noColor)}>{terminalText(project.note)}</Text>}
          {project.plan ? <Box flexDirection="column" marginY={1}>
            <Text bold>Last planned changes{planPageCount(project.plan) > 1 ? ` · ${planPage + 1}/${planPageCount(project.plan)} · ←/→ switch` : ''}</Text>
            <ChangePlanPage plan={project.plan} page={planPage} columns={columns} noColor={noColor}/>
            {project.plan.risks.length > 0 && <Box flexDirection="column" marginTop={1}><Text bold>Worth knowing</Text><Bullets items={project.plan.risks} mark="!" tone="warning" noColor={noColor}/></Box>}
          </Box>
            : <Text>No saved change plan for this older run.</Text>}
          <Text {...textStyle('notice', noColor)}>Choose Improve this app and describe the change to review a new plan before implementation.</Text>
          {previewUrl && <Text>Local app: {previewUrl}</Text>}
          {!!previewError && <Text {...textStyle('error', noColor)}>Preview error: {terminalText(previewError)}</Text>}
        </Box>}
        {report && !projectMode && !resultDetails && <>
          <ResultSummary report={report} editing={Boolean(baseApp || report.baseApp)} usage={details?.usage} noColor={noColor}/>
          {previewUrl && <Text {...textStyle('input', noColor)}>Local app: {previewUrl}</Text>}
          {!!previewError && <Text {...textStyle('error', noColor)}>Preview error: {terminalText(previewError)}</Text>}
        </>}
        {report && details && resultDetails && <ResultDetails report={report} details={details} page={detailPage} noColor={noColor}/>}
        <Choices choices={choices} selected={selected} noColor={noColor}/>
      </>}
      {!!error && <Text {...textStyle('error', noColor)}>Error: {terminalText(error)}</Text>}
      <Text {...textStyle('muted', noColor)}>{closing ? 'Stopping processes and saving available artifacts…' :
        view === 'request' ? confirmResolve.current ? 'Enter continue · Tab talk it through · Esc back to the contract' : 'Enter write the contract · Tab talk it through · Esc/Ctrl+C back' :
        view === 'chat' ? pendingMessage !== undefined ? 'Ctrl+C cancels this message' : chatFocus < 0 ? 'Enter send · ↓ options below · Esc back' : '↑/↓ choose · Enter select · Esc back' : view === 'confirm' ? `←/→ switch page · ↑/↓ choose · Enter select · Esc ${backend.demo ? 'back' : chatRef.current?.exchanges.length ? 'back to chat' : 'change request'} · Ctrl+C cancels` :
        view === 'running' ? 'Ctrl+C cancels · press again to force exit' :
        view === 'result' && resultDetails ? '←/→ switch page · Esc/Ctrl+C back · ↑/↓ choose · Enter select' :
        view === 'result' || view === 'saved' || view === 'previews' ? '↑/↓ choose · Enter select · Ctrl+C back' : '↑/↓ choose · Enter select · Ctrl+C exit'}</Text>
    </Box>
  </>;
}
