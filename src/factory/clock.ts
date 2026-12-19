/** Counts working time against a limit. Time spent waiting for the operator is kept apart and never uses it up. */
export function runClock(limitSeconds: number) {
  const controller = new AbortController();
  let since = Date.now(); let worked = 0; let waited = 0; let paused = false;
  let timer: NodeJS.Timeout | undefined;
  const workedMs = () => worked + (paused ? 0 : Date.now() - since);
  const arm = () => {
    timer = setTimeout(() => controller.abort(new DOMException('The run time limit was reached', 'TimeoutError')), Math.max(0, Math.ceil(limitSeconds * 1000 - worked)));
    timer.unref(); // like AbortSignal.timeout, never keeps the process open
  };
  arm();
  return {
    signal: controller.signal,
    worked: () => workedMs() / 1000,
    waited: () => (waited + (paused ? Date.now() - since : 0)) / 1000,
    remaining: () => limitSeconds - workedMs() / 1000,
    pause() {if (paused) return; worked = workedMs(); paused = true; since = Date.now(); clearTimeout(timer);},
    resume() {if (!paused) return; waited += Date.now() - since; paused = false; since = Date.now(); arm();},
    stop() {clearTimeout(timer);},
  };
}
/** "10 minutes", "90 seconds" */
export function spokenMinutes(seconds: number): string {
  const minutes = Number((seconds / 60).toFixed(1));
  return seconds < 60 || !Number.isInteger(minutes * 2) ? `${Math.round(seconds)} seconds` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}
