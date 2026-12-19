import {parseArgs} from 'node:util';
import {replayRun, type ReplayOutcome} from '../factory/replay.js';

const HELP = `Offline replay · Machina

Usage: npm run replay -- <run directory> [--live]

Reruns the current Machina code against a saved external-project run. Each model
call is answered with its recorded reply while its prompt matches the recording,
and the replay stops at the first call that differs. No model is called.

  --live   at the first difference, continue with real Specifier calls (costs money).
           The Builder is never called; a replay never edits the project.

Output goes to replays/, never to runs/.
`;

const money = (value: number | null) => value === null ? 'unknown' : `$${value.toFixed(2)}`;
const chars = (value: number | null) => value === null ? '—' : `${(value / 1000).toFixed(1)}k`;

export function formatOutcome(outcome: ReplayOutcome): string {
  const lines = [`Replay of ${outcome.source}`, `Output: ${outcome.report.runDirectory}`, ''];
  lines.push('call  purpose               recorded  current  status    tokens in/out    cost');
  for (const row of outcome.rows) {
    const tokens = row.tokens ? `${row.tokens.input}/${row.tokens.output}` : '—';
    lines.push(`${String(row.call).padEnd(5)} ${`${row.role}/${row.purpose}`.padEnd(21).slice(0, 21)} ${chars(row.recordedChars).padStart(8)}  ${chars(row.currentChars).padStart(7)}  ${row.status.padEnd(8)}  ${tokens.padEnd(15)}  ${money(row.cost_usd)}`);
  }
  lines.push('', outcome.summary);
  const {stop} = outcome;
  if (stop) {
    if (stop.line) lines.push(`First difference, line ${stop.line}:`, `  recorded: ${stop.recordedLine}`, `  current:  ${stop.currentLine}`);
    if (stop.recordedPrompt) lines.push(`Recorded prompt: ${stop.recordedPrompt}`);
    if (stop.currentPrompt) lines.push(`Current prompt:  ${stop.currentPrompt}`);
    if (stop.liveAllowed) lines.push('Run again with --live to continue from here with real Specifier calls.');
  }
  for (const call of outcome.unused) lines.push(`Not made: recorded call ${call.call} (${call.purpose})`);
  lines.push('', `Recorded: ${outcome.recorded.status} — ${outcome.recorded.reason}`, `Replay:   ${outcome.report.status} — ${outcome.report.reason}`);
  return lines.join('\n');
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {help: {type: 'boolean', short: 'h'}, live: {type: 'boolean'}}});
  if (values.help || positionals.length !== 1) {console.log(HELP); if (!values.help) process.exitCode = 2; return;}
  const controller = new AbortController();
  process.on('SIGINT', () => controller.abort());
  const outcome = await replayRun(positionals[0], {
    signal: controller.signal,
    emit: event => {if (event.progress?.type !== 'spent') console.error(`· ${event.message}`);},
    confirmLive: async request => {
      if (!values.live) return false;
      console.error(`Continuing live from call ${request.call} (${request.purpose}, ${chars(request.chars)} characters); allowance ${money(request.allowance_usd)}, recorded spend so far ${money(request.spent_usd)}.`);
      return true;
    },
  });
  console.log(formatOutcome(outcome));
  if (outcome.stop) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {await main();} catch (error) {
    console.error(error instanceof Error ? error.message : 'Replay failed'); process.exitCode = 2;
  }
}
