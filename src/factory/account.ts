import type {AccountWindows} from '../runtime/bridge.js';

const names = {session: 'session', week: 'weekly limit'};
const percent = (used: number) => `${Math.round(used * 100)}%`;
/** "session 56% used, resets at 10:50 PM". The week is named only when it is the fuller one. */
export function accountText(windows: AccountWindows, {reset = true}: {reset?: boolean} = {}): string {
  const window = fullest(windows); if (!window) return 'use not reported';
  const date = new Date(window.resets_at * 1000);
  const when = window.name === 'week' ? date.toLocaleString([], {weekday: 'short', hour: 'numeric', minute: '2-digit'}) : date.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
  return `${names[window.name]} ${percent(window.used)} used${reset ? `, resets ${window.name === 'week' ? '' : 'at '}${when}` : ''}`;
}
const fullest = (windows: AccountWindows) => windows.reduce<AccountWindows[number] | undefined>((most, window) => !most || window.used > most.used ? window : most, undefined);
/** The fullest window at or over the limit. One that has reset since it was reported says nothing about now. */
export function tightWindow(windows: AccountWindows | undefined, askPercent: number, now = Date.now()): AccountWindows[number] | undefined {
  return fullest((windows ?? []).filter(window => window.resets_at * 1000 > now && window.used * 100 >= askPercent));
}
