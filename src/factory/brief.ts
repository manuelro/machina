import {stringify} from 'yaml';
import type {ContractPreview} from './controller.js';
import type {Brief, BriefItem} from './messages.js';

export type {Brief, BriefItem};
export const emptyBrief: Brief = {build: '', must: [], keep: [], leave_out: [], open: []};

const list = (title: string, items: string[]) => items.length ? `\n\n${title}:\n${items.map(item => `- ${item}`).join('\n')}` : '';
const texts = (items: BriefItem[]) => items.map(item => item.text);
/** The agreed brief as an ordinary request, so every later agent and check sees it. */
export const requestFromBrief = (brief: Brief) => brief.build + list('It must', texts(brief.must)) + list('It must keep', texts(brief.keep)) + list('Leave out', brief.leave_out) + list('Still open', brief.open);

const same = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "undo, sounds and an animation library." → three short items. Text without commas is left alone. */
function splitList(text: string): string[] {
  const parts = text.replace(/\.\s*$/, '').split(/\s*[,;]\s*/).filter(Boolean);
  const last = parts.length > 1 ? parts.pop()! : '';
  const tail = /^and\s/i.test(last) ? [last.replace(/^and\s+/i, '')] : last ? last.split(/\s+and\s+/) : [];
  return [...parts, ...tail].map(part => capital(part.replace(/^(an?|the)\s+/i, '').trim())).filter(Boolean);
}
const unique = (items: string[]) => items.filter((item, index) => items.findIndex(other => same(other) === same(item)) === index);

/** The contract as the Specifier reads it, so that a new one changes only what it must. */
export const contractText = (preview: ContractPreview) => stringify({overview: preview.overview, criteria: preview.criteria, assumptions: preview.assumptions, ...(preview.changePlan ? {change_plan: preview.changePlan} : {})});

const NOT_INCLUDED = /^not included:\s*/i; const LEAVE_OUT = /^leave out\s+/i;
/** A contract already says what a brief does, with the same numbers, so talking about one starts without a paid call. */
export function briefFromContract(contract: ContractPreview): Brief {
  const summary = contract.overview.summary.replace(/\s+/g, ' ').trim();
  const left: string[] = []; const must: BriefItem[] = []; const keep: BriefItem[] = [];
  for (const criterion of contract.criteria) {
    const text = criterion.title || criterion.description;
    if (LEAVE_OUT.test(text)) left.push(...splitList(text.replace(LEAVE_OUT, '')));
    else (criterion.scope === 'preservation' ? keep : must).push({number: Number(criterion.id.replace(/^AC-/, '')), text});
  }
  for (const item of contract.assumptions) if (NOT_INCLUDED.test(item)) left.push(...splitList(item.replace(NOT_INCLUDED, '')));
  return {build: contract.overview.title || (/^.+?[.!?](?=\s|$)/.exec(summary)?.[0] ?? summary), must, keep, leave_out: unique(left), open: []};
}

/** Numbers are how the operator points at things, so an item keeps its number however the agent returns it. */
export function keepNumbers(brief: Brief, previous: Brief): Brief {
  const before = [...previous.must, ...previous.keep]; const taken = new Set<number>();
  const highest = Math.max(0, ...before.map(item => item.number), ...[...brief.must, ...brief.keep].map(item => item.number)); let next = highest + 1;
  const known = new Map([...brief.must, ...brief.keep].flatMap(item => {const match = before.find(old => same(old.text) === same(item.text)); return match ? [[item, match] as const] : [];}));
  for (const item of known.values()) taken.add(item.number);
  const number = (item: BriefItem): BriefItem => {
    const match = known.get(item); if (match) return {...match};
    const free = taken.has(item.number) ? next++ : item.number; taken.add(free); return {number: free, text: item.text};
  };
  const all = (items: BriefItem[]) => items.map(number).sort((a, b) => a.number - b.number);
  return {...brief, must: all(brief.must), keep: all(brief.keep)};
}

export type BriefChanges = {count: number; added: Set<number>; changed: Set<number>; removed: BriefItem[]; leftOut: Set<string>; allowed: string[]};
/**
 * What the conversation changed since the contract. Zero means the contract still stands and nothing needs rewriting.
 * Open questions and a reworded title are not changes: the contract already settles what gets built.
 */
export function briefChanges(brief: Brief, contract: Brief): BriefChanges {
  const before = new Map([...contract.must.map(item => ({...item, place: 'must'})), ...contract.keep.map(item => ({...item, place: 'keep'}))].map(item => [item.number, item]));
  const now = [...brief.must.map(item => ({...item, place: 'must'})), ...brief.keep.map(item => ({...item, place: 'keep'}))];
  const added = new Set<number>(); const changed = new Set<number>();
  for (const item of now) {
    const old = before.get(item.number);
    if (!old) added.add(item.number); else if (same(old.text) !== same(item.text) || old.place !== item.place) changed.add(item.number);
  }
  const numbers = new Set(now.map(item => item.number));
  const removed = [...contract.must, ...contract.keep].filter(item => !numbers.has(item.number));
  const has = (items: string[], text: string) => items.some(item => same(item) === same(text));
  const leftOut = new Set(brief.leave_out.filter(item => !has(contract.leave_out, item)));
  const allowed = contract.leave_out.filter(item => !has(brief.leave_out, item));
  return {added, changed, removed, leftOut, allowed,
    count: added.size + changed.size + removed.length + leftOut.size + allowed.length};
}
