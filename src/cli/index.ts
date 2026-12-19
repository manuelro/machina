import {parseArgs} from 'node:util';
import {isInteractiveTerminal} from './interactive.js';

const HELP = `Software Factory · Machina\n\nUsage: npm start [-- --help | --inspect <run-directory|report.yml|latest>]\n       npm run demo    scripted agents; no login, Python or cost\n\nMenu: New app · Open external project · Past runs · Saved apps · Setup and tools.\nInteractive New app → request → Specifier → Builder → install/build.\nNot sure yet? Press Tab on the request screen to talk it through first.\nReopen a saved result: npm start -- --inspect latest\nSaved results need no agent login and make no model calls.\nChoose Improve this app to reuse its source/assets through the normal build flow.\nRuntime and limits: settings.yml. Runs location: FACTORY_RUNS_DIR.\nRequires Node >=24.24.0 <25, Python with requirements.txt, and an existing CLI login.\n`;
async function main() {
  const {values} = parseArgs({options: {help: {type: 'boolean', short: 'h'}, inspect: {type: 'string'}, demo: {type: 'boolean'}}});
  if (values.help) {console.log(HELP); return;}
  if (!isInteractiveTerminal()) {
    console.error('Machina requires an interactive terminal. Run npm start in a TTY outside CI.'); process.exitCode = 2; return;
  }
  // Help and non-TTY rejection never import Ink, check auth or make model calls.
  const noColor = process.env.NO_COLOR !== undefined;
  if (noColor) process.env.FORCE_COLOR = '0';
  const [{render}, {createElement}, {FactoryApp, OperatorSession}] = await Promise.all([
    import('ink'), import('react'), import('./ui/app.js'),
  ]);
  const initialReport = values.inspect ? await (await import('../factory/saved-run.js')).loadSavedRun(values.inspect) : undefined;
  const backend = values.demo ? (await import('../demo/services.js')).demoServices : undefined;
  const session = new OperatorSession();
  let closing: Promise<void> | undefined;
  let app: ReturnType<typeof render>;
  const shutdown = (code: number): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      // A rendering failure must not prevent cancellation of active processes.
      try {app.rerender(createElement(FactoryApp, {session, noColor, backend, initialReport, closing: true, onExit: requestExit}));} catch { /* cleanup still runs */ }
      try {await session.close(); process.exitCode = code;}
      catch {process.exitCode = 2; process.stderr.write('Machina cleanup failed; a tracked process may remain alive.\n');}
      finally {app.unmount();}
    })();
    return closing;
  };
  const requestExit = (code: number) => {void shutdown(code);};
  const interrupt = () => requestExit(130); const terminate = () => requestExit(143); const end = () => requestExit(0);
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate); process.stdin.on('end', end);
  try {
    app = render(createElement(FactoryApp, {session, noColor, backend, initialReport, onExit: requestExit}), {exitOnCtrlC: false, patchConsole: false, maxFps: 15});
    await app.waitUntilExit();
    if (closing) await closing;
    else await session.close();
  } finally {
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate); process.stdin.removeListener('end', end);
    try {await session.close();}
    finally {
      app!?.cleanup();
      if (process.stdin.isTTY) {try {process.stdin.setRawMode(false);} catch { /* terminal may already be closed */ }}
    }
  }
}
try {await main();} catch (error) {
  console.error(error instanceof Error ? error.message : 'Machina startup failed'); process.exitCode = 2;
}
