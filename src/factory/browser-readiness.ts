import {BrowserPlan, type BrowserReadinessDiagnosis, validateBrowserPlan} from './messages.js';

/** Only explicit locator substitutions and prerequisites can change; product checks are retained. */
export function applyReadinessDiagnosis(original: BrowserPlan, diagnosis: BrowserReadinessDiagnosis, criterionIds: string[]): BrowserPlan {
  const plan = BrowserPlan.parse(structuredClone(original));
  const used = new Set<number>();
  for (const state of diagnosis.states) {
    if (used.has(state.page) || !plan.pages[state.page]) throw new Error('Diagnosis references a missing or duplicate browser state');
    used.add(state.page);
    const page = plan.pages[state.page];
    const known = new Set([...page.actions.map(action => action.selector), ...page.assertions.flatMap(check => [check.selector, ...(check.kind === 'style_match' ? [check.expected] : [])])]);
    const replacements = new Map<string, string>();
    for (const selector of state.selectors) {
      if (!known.has(selector.from) || replacements.has(selector.from)) throw new Error('Diagnosis must replace an existing locator exactly once');
      replacements.set(selector.from, selector.to);
    }
    const replace = (value: string) => replacements.get(value) ?? value;
    const assertions = page.assertions.map(check => ({...check, selector: replace(check.selector), ...(check.kind === 'style_match' ? {expected: replace(check.expected)} : {})}));
    // Empty checks mean retry existing prerequisites, never remove them.
    const readiness = state.checks.length ? state.checks.map(check => ({...check, selector: replace(check.selector), purpose: 'readiness' as const}))
      : assertions.filter(check => check.purpose === 'readiness');
    for (const check of readiness) if (check.criterion_ids.some(id => !criterionIds.includes(id))) throw new Error('Diagnosis references an unknown browser criterion');
    page.assertions = [...readiness, ...assertions.filter(check => check.purpose !== 'readiness')];
    page.actions = [...page.actions.map(action => ({...action, selector: replace(action.selector)})), ...state.actions.map(action => ({...action, selector: replace(action.selector)}))];
  }
  plan.supersedes = diagnosis.supersedes;
  const parsed = BrowserPlan.parse(plan);
  validateBrowserPlan(parsed, criterionIds);
  return parsed;
}
