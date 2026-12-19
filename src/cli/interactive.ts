/**
 * Whether Machina can launch its interactive Ink operator session.
 * Copied from thesis-cli; rejects CI, dumb terminals and redirected streams.
 */
export function isInteractiveTerminal(): boolean {
  const inCi = [process.env.CI, process.env.CONTINUOUS_INTEGRATION]
    .some(value => value !== undefined && value !== "false" && value !== "0");
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb" && !inCi);
}
