import {useLayoutEffect, useRef, type RefObject} from 'react';
import type {Choice} from './choices.js';

/** `key` tells apart screens that share a view, such as a result and its details. */
export type Screen = {key: string; view: string};
type Stop = {key: string; id: string; /** The items above it, nearest first, in case it is gone later. */ above: string[]};
/** Approvals always open on their own default, never on what was chosen there before. */
const approvals = new Set(['confirm', 'mirror']);
const working = new Set(['running', 'readiness']);

/**
 * Remembers which item each screen was left from, so that going back puts the cursor there again. Going forward keeps
 * the position the new screen chose. Items are remembered by identity, because a list can change in the meantime.
 */
export function useTrail(screen: Screen, choices: Choice[], selected: RefObject<number>, select: (index: number) => void) {
  const trail = useRef<Stop[]>([]); const last = useRef(screen); const late = useRef<string>(undefined); const jumped = useRef(false);
  const put = (id: string): boolean => {
    const index = choices.findIndex(choice => choice.id === id && !choice.disabled);
    if (index >= 0 && index !== selected.current) select(index);
    return index >= 0;
  };
  useLayoutEffect(() => {
    const from = last.current;
    if (from.key === screen.key) {if (late.current && put(late.current)) late.current = undefined; return;}
    last.current = screen; late.current = undefined; const jump = jumped.current; jumped.current = false;
    const at = trail.current.findIndex(stop => stop.key === screen.key);
    if (at < 0) {if (screen.view === 'menu') trail.current = []; return;}
    const stop = trail.current[at]; const finished = working.has(from.view) && at === trail.current.length - 1;
    trail.current = trail.current.slice(0, at);
    if (jump || finished) return; // the work started here has ended, so the screen shows what comes next
    if (!put(stop.id)) {late.current = stop.id; stop.above.some(put);}
  });
  return {
    /** The operator chose an item here. */
    leave(id: string) {
      if (approvals.has(screen.view)) return;
      const at = trail.current.findIndex(stop => stop.key === screen.key); const index = choices.findIndex(choice => choice.id === id);
      trail.current = [...(at < 0 ? trail.current : trail.current.slice(0, at)), {key: screen.key, id, above: choices.slice(0, Math.max(0, index)).map(choice => choice.id).reverse()}];
    },
    /** The operator moved the cursor, so an item that appears late must not take it. */
    moved() {late.current = undefined;},
    /** The next screen places the cursor itself, because something was just decided. */
    jump() {jumped.current = true;},
    /** New work starts: the way that led here is over. */
    clear() {trail.current = [];},
  };
}
