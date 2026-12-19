import {chromium, type Browser, type Page} from 'playwright';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {stripVTControlCharacters} from 'node:util';
import type {BrowserPlan} from './messages.js';
import type {BrowserObservation} from './evidence.js';
import type {ProjectServer} from './project-server.js';
import {redact} from './run-log.js';

export type BrowserSession = {
  run: (plan: BrowserPlan, round: number, stage: 'before' | 'after', signal: AbortSignal, seconds: number, selectedPages?: number[]) => Promise<BrowserObservation[]>;
  close: () => Promise<void>;
  /** False when this Chromium cannot create a WebGL context; undefined when unknown. */
  webgl?: boolean;
};
/** Marks readiness blockers that no locator or wait can fix: canvas content cannot paint. */
export const NO_WEBGL = 'Chromium has no WebGL in this environment, so canvas content does not paint.';
export type OpenBrowser = (server: ProjectServer, artifacts: string) => Promise<BrowserSession>;

/** Extra waits, reordering, and duplicate checks do not add evidence for an unresolved criterion. */
export function hasNewBrowserChecks(previous: BrowserPlan, next: BrowserPlan): boolean {
  const keys = (plan: BrowserPlan) => plan.pages.flatMap(page => page.assertions.map(assertion => JSON.stringify([
    page.path, page.width, page.height, page.reduced_motion,
    page.actions.filter(action => action.kind !== 'wait'),
    {...assertion, criterion_ids: [...assertion.criterion_ids].sort()},
  ])));
  const seen = new Set(keys(previous));
  return keys(next).some(key => !seen.has(key));
}
export function localAppUrl(origin: string, path: string): string {
  const target = new URL(path, origin);
  if (target.origin !== new URL(origin).origin || target.username || target.password) throw new Error('Browser navigation must stay within the discovered app origin');
  return target.href;
}
export function compareObserved(actual: string, expected: string, comparison: string): boolean {
  if (comparison === 'contains') return actual.includes(expected);
  if (comparison === 'not_equals') return actual !== expected;
  if (comparison === 'greater' || comparison === 'less') {
    if (!actual.trim() || !expected.trim() || !Number.isFinite(Number(actual)) || !Number.isFinite(Number(expected))) return false;
    return comparison === 'greater' ? Number(actual) > Number(expected) : Number(actual) < Number(expected);
  }
  return actual === expected;
}

class ApplicationFailure extends Error {}
const originalError = (error: unknown) => redact(stripVTControlCharacters(error instanceof Error ? error.message : String(error))).slice(0, 1000);

/** Only visible development error dialogs count; an idle framework portal is not an error. */
async function applicationOverlay(page: Page): Promise<string | undefined> {
  const messages = await page.evaluate(() => {
    const candidates = [...document.querySelectorAll('vite-error-overlay, #webpack-dev-server-client-overlay')];
    for (const portal of document.querySelectorAll('nextjs-portal')) {
      if (portal.shadowRoot) candidates.push(...portal.shadowRoot.querySelectorAll('[data-nextjs-dialog-overlay], [data-nextjs-error-overlay]'));
    }
    return candidates.filter(node => {
      const rect = node.getBoundingClientRect(); const style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > .01;
    }).map(node => {
      const root = node.shadowRoot ?? node;
      return (root.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 3000);
    });
  });
  return messages.length ? `Development error overlay: ${messages.join(' | ') || 'Visible error dialog'}` : undefined;
}

// Maintained by Machina, never supplied by the model. No input values/storage/cookies.
const inspectElementScript = String.raw`(element) => {
  const properties = ['color','fill','stroke','stop-color','background-color','background-image','opacity','position','z-index','display','visibility','font-size','font-family','transform','animation-name','animation-duration','animation-play-state','transition-duration','mix-blend-mode','filter'];
  const styles = (node, pseudo) => { const s = getComputedStyle(node, pseudo); return Object.fromEntries(properties.map(name => [name,s.getPropertyValue(name)])); };
  const nodes = []; let current = element;
  for (let n=0; current && n<10; n++, current=current.parentElement) {
    const rect = current.getBoundingClientRect();
    nodes.push({tag:current.tagName,id:current.id,classes:String(current.className).slice(0,300),rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},styles:styles(current),before:styles(current,'::before'),after:styles(current,'::after')});
  }
  const rect = element.getBoundingClientRect();
  const hits = document.elementsFromPoint(Math.max(0,Math.min(innerWidth-1,rect.x+rect.width/2)),Math.max(0,Math.min(innerHeight-1,rect.y+rect.height/2))).slice(0,8).map(node => ({tag:node.tagName,id:node.id,classes:String(node.className).slice(0,150)}));
  const paint = ['fill','stroke'].map(property => {
    const value = getComputedStyle(element).getPropertyValue(property); const match = value.match(/url\(["']?(?:[^#]*#)([^"')]+)["']?\)/);
    const target = match && document.getElementById(match[1]);
    return {property,value,stops:target ? Array.from(target.querySelectorAll('stop')).slice(0,12).map(stop => ({offset:stop.getAttribute('offset'),color:getComputedStyle(stop).stopColor,opacity:getComputedStyle(stop).stopOpacity})) : []};
  });
  const layers=Array.from(element.querySelectorAll('*')).slice(0,100).filter(node=>{const style=getComputedStyle(node);return node.tagName==='CANVAS'||node.tagName==='IMG'||style.backgroundImage!=='none';}).slice(0,12).map(node=>({tag:node.tagName,classes:String(node.className).slice(0,150),background:getComputedStyle(node).backgroundColor,image:getComputedStyle(node).backgroundImage.slice(0,500),opacity:getComputedStyle(node).opacity,zIndex:getComputedStyle(node).zIndex}));
  return {paint,layers,backgrounds:nodes.map(node => ({tag:node.tag,id:node.id,color:node.styles['background-color'],image:node.styles['background-image'],opacity:node.styles.opacity})),nodes,hits,theme:{dark:matchMedia('(prefers-color-scheme: dark)').matches,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches}};
}`;
const inspectElement = new Function('element', `return (${inspectElementScript})(element)`) as (element: Element) => unknown;
// Includes the actual paint/container hierarchy, even when content is outside <main>.
// Static maintained code is serialized without transpiler helpers into Chromium.
const pageStructure = new Function(String.raw`
  const selector = (element) => {
    if (element.id && document.querySelectorAll('#'+CSS.escape(element.id)).length===1) return '#'+CSS.escape(element.id);
    const parts=[]; let node=element;
    for(let i=0; node && i<14; i++,node=node.parentElement){
      if(node.id&&document.querySelectorAll('#'+CSS.escape(node.id)).length===1){parts.unshift('#'+CSS.escape(node.id));break;}
      const tag=node.tagName.toLowerCase();
      const siblings=node.parentElement ? Array.from(node.parentElement.children).filter(item=>item.tagName===node.tagName) : [node];
      parts.unshift(tag+(siblings.length>1 ? ':nth-of-type('+(siblings.indexOf(node)+1)+')' : ''));
    }
    return parts.join(' > ').slice(0,600);
  };
  return Array.from(document.body.querySelectorAll('*')).slice(0,4000).filter(element=>{
    if(['SCRIPT','STYLE','NOSCRIPT','INPUT','TEXTAREA','OPTION'].includes(element.tagName)) return false;
    const rect=element.getBoundingClientRect(); if(!rect.width||!rect.height) return false;
    const style=getComputedStyle(element);
    return /^(A|BUTTON|H1|H2|ARTICLE|MAIN|NAV|CANVAS|IMG)$/.test(element.tagName)
      || /card|backdrop|gradient|banner|cover-flow/i.test(String(element.className))
      || style.backgroundImage!=='none';
  }).sort((a,b)=>{const rank=node=>(getComputedStyle(node).backgroundImage!=='none'?10:0)+(/card|banner/i.test(String(node.className))?5:0)+(node.tagName==='CANVAS'?8:0);return rank(b)-rank(a);}).slice(0,100).map(element=>{
    const rect=element.getBoundingClientRect();const style=getComputedStyle(element);
    return {tag:element.tagName,selector:selector(element),id:element.id,classes:String(element.className).slice(0,150),
      name:(element.getAttribute('aria-label') || element.querySelector('h1,h2,h3')?.textContent || (['A','BUTTON','H1','H2'].includes(element.tagName)?element.textContent:'' ) || '').replace(/\s+/g,' ').trim().slice(0,120),
      rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},inViewport:rect.bottom>0&&rect.top<innerHeight,
      background:style.backgroundColor,image:style.backgroundImage.slice(0,1000),opacity:style.opacity,
      canvas:element.tagName==='CANVAS'||Boolean(element.querySelector('canvas')),
      ancestors:Array.from((function*(node){for(let i=0;node&&i<4;i++,node=node.parentElement)yield node;})(element.parentElement)).map(node=>({tag:node.tagName,classes:String(node.className).slice(0,60),background:getComputedStyle(node).backgroundColor}))};
  });
`) as () => unknown;

/** Preserve complementary states; superseded blocked locators remain visible as history. */
export function mergeBrowserEvidence(previous: BrowserObservation[], incoming: BrowserObservation[], supersedes: string[] = []): BrowserObservation[] {
  const state = (record: BrowserObservation) => record.state ?? JSON.stringify([record.url, record.viewport, record.reducedMotion]);
  const key = (record: BrowserObservation) => record.checkKey ?? JSON.stringify([record.action, record.expected, record.criterionIds]);
  const retained = previous.flatMap(old => {
    const current = incoming.filter(record => record.round === old.round && record.stage === old.stage && state(record) === state(old));
    if (current.some(record => key(record) === key(old))) return [];
    if ((old.outcome === 'blocked' || (old.purpose === 'readiness' && old.outcome === 'failed')) && supersedes.includes(old.id) && incoming.some(record => record.round === old.round && record.stage === old.stage && record.url === old.url && record.viewport.width === old.viewport.width && record.viewport.height === old.viewport.height && record.reducedMotion === old.reducedMotion && record.outcome !== 'blocked' && record.criterionIds.some(id => old.criterionIds.includes(id)))) return [{...old, superseded: true}];
    if ((old.outcome === 'blocked' || (old.purpose === 'readiness' && old.outcome === 'failed')) && current.some(record => record.outcome !== 'blocked' && record.criterionIds.some(id => old.criterionIds.includes(id)))) return [{...old, superseded: true}];
    return [old];
  });
  return [...retained, ...incoming];
}
async function matchedStyles(page: Page, selector: string): Promise<unknown> {
  // Only CSS selectors are CDP-compatible; Playwright role/text locators still get computed styles.
  if (/^(?:text|role|internal):|>>/.test(selector)) return {note: 'Matched styles unavailable for this locator; computed styles are recorded'};
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    const {root} = await cdp.send('DOM.getDocument', {depth: 0});
    const {nodeId} = await cdp.send('DOM.querySelector', {nodeId: root.nodeId, selector});
    if (!nodeId) return {};
    const result = await cdp.send('CSS.getMatchedStylesForNode', {nodeId});
    const rules = (result.matchedCSSRules ?? []).slice(-12).map(match => ({selector: match.rule.selectorList.text,
      properties: match.rule.style.cssProperties.filter(property => /color|background|opacity|transform|animation|position|z-index|--/.test(property.name)).slice(0,20).map(({name,value}) => ({name,value}))}));
    return {rules, inheritedLevels: result.inherited?.length ?? 0};
  } catch {return {note: 'Matched CSS rules unavailable; computed styles remain available'};}
  finally {await cdp.detach();}
}

export const openBrowserSession: OpenBrowser = async (server, artifacts) => {
  await mkdir(artifacts, {recursive: true});
  let browser: Browser;
  // Headless Chromium no longer falls back to software WebGL on its own; without it,
  // WebGL canvases render blank. Navigation stays limited to the app's own origin.
  try {browser = await chromium.launch({headless: true, timeout: 10_000, args: ['--enable-unsafe-swiftshader']});}
  catch (cause) {throw Object.assign(new Error('Chromium could not start. Run npm run setup:browser in Machina, then retry; browser execution may also be restricted by this environment.', {cause}), {kind: 'browser_launch'});}
  const webgl = await (async () => {
    const probe = await browser.newPage();
    try {return await probe.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2') ?? document.createElement('canvas').getContext('webgl')));}
    catch {return undefined;}
    finally {await probe.close().catch(() => {});}
  })();
  let attempt = 0;
  return {
    webgl,
    close: () => browser.close(),
    run: async (plan, round, stage, parentSignal, seconds, selectedPages) => {
      const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(Math.max(1, seconds * 1000))]);
      const records: BrowserObservation[] = [];
      const capture = ++attempt;
      const context = await browser.newContext({serviceWorkers: 'block', acceptDownloads: false, viewport: {width: 1280, height: 800}});
      const abort = () => {void context.close().catch(() => {});};
      signal.addEventListener('abort', abort, {once: true});
      let index = 0;
      const failedRoutes = new Set<string>();
      try {
        signal.throwIfAborted();
        // Permit external assets, but prevent off-origin navigations and form submission.
        await context.route('**/*', async route => {
          const request = route.request();
          if ((request.isNavigationRequest() && new URL(request.url()).origin !== new URL(server.url).origin) || request.method() !== 'GET') return route.abort();
          return route.continue();
        });
        context.on('page', page => {page.on('dialog', dialog => {void dialog.dismiss();});});
        for (const [pageIndex, target] of plan.pages.entries()) {
          if ((selectedPages && !selectedPages.includes(pageIndex)) || failedRoutes.has(target.path)) continue;
          signal.throwIfAborted();
          const page = await context.newPage();
          page.setDefaultTimeout(4000); page.setDefaultNavigationTimeout(15_000);
          await page.setViewportSize({width: target.width, height: target.height});
          await page.emulateMedia({reducedMotion: target.reduced_motion ? 'reduce' : 'no-preference'});
          const errors: string[] = [];
          const runtimeErrors: string[] = [];
          page.on('pageerror', error => {if (runtimeErrors.length < 5) runtimeErrors.push(error.message.slice(0, 2000));});
          page.on('console', message => {
            if (message.type() !== 'error') return;
            const text = message.text().slice(0, 2000);
            if (/hydration|server[- ]rendered HTML|text content (?:does not match|did not match)|Unhandled Runtime Error/i.test(text)) {
              if (runtimeErrors.length < 5) runtimeErrors.push(text);
            } else if (errors.length < 10) errors.push(text);
          });
          const assertHealthy = async () => {
            if (runtimeErrors.length) throw new ApplicationFailure(runtimeErrors.join(' | '));
            const overlay = await applicationOverlay(page);
            if (overlay) throw new ApplicationFailure(overlay);
          };
          page.on('requestfailed', request => {if (errors.length < 10) errors.push(`Request failed: ${new URL(request.url()).pathname.slice(0,120)}`);});
          const pageStart = records.length;
          const url = localAppUrl(server.url, target.path);
          const record = (assertion: typeof target.assertions[number], outcome: BrowserObservation['outcome'], actual: string, artifact?: string) => records.push({
            id: `browser-${round}-${stage}-${capture}-${++index}`, criterionIds: assertion.criterion_ids, round, stage, timestamp: new Date().toISOString(),
            url, server: {pid: server.pid, project: server.project, owned: server.owned}, viewport: {width: target.width, height: target.height},
            reducedMotion: target.reduced_motion, action: `${assertion.kind} ${assertion.selector} ${assertion.property}`,
            state: JSON.stringify([target.path,target.width,target.height,target.reduced_motion,target.actions]),
            checkKey: JSON.stringify([assertion.kind,assertion.selector,assertion.property,assertion.expected,assertion.comparison,assertion.criterion_ids]),
            purpose: assertion.purpose ?? 'acceptance',
            expected: assertion.expected, actual: actual.slice(0,12_000), outcome, ...(artifact ? {artifact} : {}),
          });
          try {
            const response = await page.goto(url, {waitUntil: 'domcontentloaded'});
            if (response && response.status() >= 500) {
              await page.waitForTimeout(500);
              const details = await applicationOverlay(page).catch(() => undefined);
              const body = details ? '' : await page.locator('body').innerText().then(text => text.slice(0, 2000)).catch(() => '');
              throw new ApplicationFailure(`Application route returned HTTP ${response.status()}: ${details ?? (body || 'Server or compilation error')}`);
            }
            if (!response || !response.ok()) throw new Error('Requested app route did not return a successful response');
            // A fresh navigation after Builder completion avoids retaining the old DOM/HMR state.
            await page.waitForTimeout(500);
            await assertHealthy();
            const discovered = await page.evaluate(pageStructure) as unknown[];
            const targets: unknown[] = []; let used = 0;
            for (const node of discovered) {const size = JSON.stringify(node).length; if (used + size > 10_000) continue; used += size; targets.push(node);}
            record({...target.assertions[0], kind: 'inspect', selector: 'page structure'}, 'observed', JSON.stringify({targets, omitted: discovered.length - targets.length}));
            const unpainted = webgl === false && await page.locator('canvas').count() > 0 ? ` ${NO_WEBGL}` : '';
            if (unpainted) record({...target.assertions[0], kind: 'inspect', selector: 'webgl diagnostics'}, 'observed', NO_WEBGL);
            for (const action of target.actions) {
              signal.throwIfAborted();
              if (action.kind === 'wait') await page.waitForTimeout(Math.min(action.amount, 2000));
              else if (action.kind === 'scroll') await page.mouse.wheel(0, action.amount);
              else if (action.kind === 'reveal') await page.locator(action.selector).scrollIntoViewIfNeeded();
              else if (action.kind === 'click') await page.locator(action.selector).click();
              else if (action.kind === 'hover') await page.locator(action.selector).hover();
              else await page.locator(action.selector).fill(action.value);
              await page.waitForTimeout(100);
              await assertHealthy();
              localAppUrl(server.url, page.url());
            }
            const blockedCriteria = new Set<string>();
            const waited = new Set<string>();
            const resolve = async (selector: string) => {
              const locator = page.locator(selector);
              if (await locator.count() === 0 && !waited.has(selector)) {
                waited.add(selector);
                await locator.waitFor({state: 'attached', timeout: 4000}).catch(() => {});
              }
              return locator;
            };
            const ordered = [...target.assertions.filter(assertion => assertion.purpose === 'readiness'), ...target.assertions.filter(assertion => assertion.purpose !== 'readiness')];
            for (const assertion of ordered) {
              await assertHealthy();
              if (assertion.criterion_ids.some(id => blockedCriteria.has(id)) && assertion.purpose !== 'readiness' && assertion.kind !== 'inspect') {record(assertion, 'blocked', 'A browser prerequisite did not become ready; the requested behavior was not evaluated'); continue;}
              signal.throwIfAborted();
              try {
                const locator = await resolve(assertion.selector);
                const matches = await locator.count();
                if (matches !== 1) {if (assertion.purpose === 'readiness') assertion.criterion_ids.forEach(id => blockedCriteria.add(id)); record(assertion, 'blocked', `Locator matched ${matches} elements. ${matches === 0 ? 'Target was not found; use the page structure selectors and ancestor/paint map, including targets outside main.' : 'Choose one observed target using its unique selector or nth index.'}`); continue;}
                if (assertion.purpose === 'readiness' && assertion.kind !== 'inspect') {
                  let value = ''; let ready = false; const until = Date.now() + 8000;
                  do {
                    signal.throwIfAborted();
                    await assertHealthy();
                    if (assertion.kind === 'visible') {
                      const painted = await locator.evaluate(element => {
                        const rect = element.getBoundingClientRect();
                        if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) return false;
                        for (let node: Element | null = element; node; node = node.parentElement) {
                          const style = getComputedStyle(node);
                          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= .01) return false;
                        }
                        return true;
                      });
                      value = String(painted);
                    } else if (assertion.kind === 'style') value = await locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), assertion.property);
                    else if (assertion.kind === 'attribute') {
                      if (/value|token|password|secret/i.test(assertion.property)) throw new Error('Sensitive readiness attribute');
                      value = await locator.getAttribute(assertion.property) ?? '';
                    } else if (assertion.kind === 'text') value = (await locator.innerText()).slice(0,1000);
                    else if (assertion.kind === 'rect') {
                      const box = await locator.boundingBox();
                      if (!box || !['x','y','width','height'].includes(assertion.property)) throw new Error('Readiness bounds unavailable');
                      value = String(box[assertion.property as keyof typeof box]);
                    }
                    else throw new Error('Readiness checks support visible, style, attribute, text or rect');
                    ready = compareObserved(value, assertion.expected, assertion.comparison);
                    if (!ready && Date.now() < until) await page.waitForTimeout(250);
                  } while (!ready && Date.now() < until);
                  record(assertion, ready ? 'passed' : 'blocked', ready ? value : `Browser prerequisite not ready: ${assertion.kind} ${assertion.property}; expected ${assertion.expected}, observed ${value}.${unpainted}`);
                  if (!ready) assertion.criterion_ids.forEach(id => blockedCriteria.add(id));
                  continue;
                }
                let actual: string;
                if (assertion.kind === 'inspect') {
                  const observed = await locator.evaluate(inspectElement);
                  const matched = await matchedStyles(page, assertion.selector);
                  actual = JSON.stringify({observed, matched, errors});
                  record(assertion, 'observed', actual); continue;
                }
                if (assertion.kind === 'style_match') {
                  const reference = await resolve(assertion.expected); const count = await reference.count();
                  if (count !== 1) {record(assertion, 'blocked', `Reference locator matched ${count} elements; choose a unique observed reference target`); continue;}
                  const value = await locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), assertion.property);
                  const referenceValue = await reference.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), assertion.property);
                  if (!value || !referenceValue) {record(assertion, 'blocked', 'Requested CSS property is unavailable on the target or reference'); continue;}
                  record(assertion, compareObserved(value, referenceValue, assertion.comparison) ? 'passed' : 'failed', JSON.stringify({target: value, reference: referenceValue, referenceSelector: assertion.expected}));
                  continue;
                }
                if (assertion.kind === 'visible') actual = String(await locator.isVisible());
                else if (assertion.kind === 'text') actual = (await locator.innerText()).slice(0,1000);
                else if (assertion.kind === 'attribute') {
                  if (/value|token|password|secret/i.test(assertion.property)) throw new Error('Sensitive attribute inspection is not supported');
                  actual = await locator.getAttribute(assertion.property) ?? '';
                } else if (assertion.kind === 'rect') {
                  const rect = await locator.boundingBox();
                  if (!rect || !['x','y','width','height'].includes(assertion.property)) throw new Error('Bounding box or requested dimension unavailable');
                  actual = String(rect[assertion.property as keyof typeof rect]);
                } else actual = await locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), assertion.property);
                if (assertion.kind === 'style' && ['fill', 'stroke'].includes(assertion.property) && actual.includes('url(') && !assertion.expected.includes('url(')) {
                  record(assertion, 'blocked', 'SVG paint is a gradient reference, not a resolved color. Inspect the paint server and assert its stop-color values to establish tone.');
                  continue;
                }
                record(assertion, compareObserved(actual, assertion.expected, assertion.comparison) ? 'passed' : 'failed', actual);
              } catch (error) {if (error instanceof ApplicationFailure) throw error; await assertHealthy(); if (assertion.purpose === 'readiness') assertion.criterion_ids.forEach(id => blockedCriteria.add(id)); record(assertion, 'blocked', `Browser assertion could not be evaluated; refine the target or inspect the current UI state.${assertion.purpose === 'readiness' ? unpainted : ''}`); records.at(-1)!.error = originalError(error);}
            }
            await assertHealthy();
            if (errors.length) record({...target.assertions[0], kind: 'inspect', selector: 'page diagnostics'}, 'observed', JSON.stringify(errors));
            const stateId = createHash('sha256').update(JSON.stringify(target)).digest('hex').slice(0,8);
            const file = `round-${round}-${stage}-attempt-${capture}-page-${pageIndex + 1}-${stateId}.png`;
            await page.screenshot({path: join(artifacts, file), fullPage: false, timeout: 5000});
            await assertHealthy();
            for (const entry of records.slice(pageStart).filter(record => !record.artifact)) entry.artifact = `browser/${file}`;
          } catch (error) {
            if (error instanceof ApplicationFailure || runtimeErrors.length) {
              const message = runtimeErrors.length ? runtimeErrors.join(' | ') : (error as Error).message;
              // One actionable route failure replaces a cascade of unexecuted selector assertions.
              records.splice(pageStart);
              const criterion_ids = [...new Set(plan.pages.filter(item => item.path === target.path).flatMap(item => item.assertions.flatMap(check => check.criterion_ids)))];
              record({...target.assertions[0], criterion_ids, purpose: stage === 'after' ? 'acceptance' : 'readiness', kind: 'inspect', selector: 'application runtime', property: '', expected: 'No application runtime errors'}, stage === 'after' ? 'failed' : 'observed', message);
              const failure = records.at(-1)!;
              failure.failureKind = 'application';
              failure.errorSignature = createHash('sha256').update(message.split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 500)).digest('hex');
              const file = `round-${round}-${stage}-attempt-${capture}-page-${pageIndex + 1}-error.png`;
              await page.screenshot({path: join(artifacts, file), fullPage: false, timeout: 5000}).then(() => {failure.artifact = `browser/${file}`;}).catch(() => {});
              failedRoutes.add(target.path);
            } else {
              const reason = error instanceof Error && /Requested app route/.test(error.message) ? error.message : 'Page navigation or planned interaction failed; the required app state was not verified';
              for (const assertion of target.assertions) {record(assertion, 'blocked', reason); records.at(-1)!.error = originalError(error);}
            }
          } finally {await page.close().catch(() => {});}
        }
      } finally {signal.removeEventListener('abort', abort); await context.close();}
      return records;
    },
  };
};
