// The HTML and CSS runner (spec/10 §10.5: "a live preview in a sandboxed iframe on the sandbox
// origin"). The learner's page is put in an inner frame through `srcdoc`. That frame:
//   - can run no script: its `sandbox` attribute has no `allow-scripts`, and it inherits this
//     page's policy, which allows script from the sandbox's own files only;
//   - can load nothing from elsewhere: no images, fonts, styles or frames from another origin,
//     and no form can be sent (the same inherited policy);
//   - cannot open a window or move the page that holds it (no `allow-popups`, no
//     `allow-top-navigation`).
// It keeps `allow-same-origin` only so this page can read the result: the elements and their
// computed styles. With no script inside it, there is nothing in the frame to use that.
import type { DomCheck, RunRequest, RunResult, TestResult } from '@pace/core/code';

const FRAME_SANDBOX = 'allow-same-origin';

function frame(parent: HTMLElement, html: string, title: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('iframe');
    el.setAttribute('sandbox', FRAME_SANDBOX);
    el.setAttribute('referrerpolicy', 'no-referrer');
    el.title = title;
    const timer = setTimeout(() => reject(new Error('The page took too long to load.')), 5000);
    el.addEventListener('load', () => {
      clearTimeout(timer);
      resolve(el);
    });
    el.srcdoc = html;
    parent.replaceChildren(el);
  });
}

/** Shows a page in the visible part of the runner, for the live preview. */
export function showPreview(html: string): void {
  const stage = document.getElementById('stage');
  if (stage) void frame(stage, html, 'Preview of your page').catch(() => undefined);
}

/** A page ready to be drawn, and the style sheets to put into it once it is: each with the mark of the empty block that waits for it. */
export interface PageWithSheets {
  html: string;
  sheets: { mark: string; css: string }[];
}

const SHEET_MARK = 'data-pace-sheet';

/**
 * A project's page made ready for its style sheets: every `<link rel="stylesheet" href="styles.css">`
 * that names one of the project's own .css files is replaced, where it stands, by an empty `<style>`
 * block with a mark of this run's own. The text of the sheet is not put into the page's text at
 * all: it is put into the block after the page is drawn (`fillSheets`), as text, so it is exactly
 * the CSS that was written and nothing in it, not even "</style>", can become part of the page.
 *
 * The page is read with the browser's own parser into a document that is never shown: nothing in
 * it runs or loads while it is read. A link that names no file of the project is left as it is,
 * and finds nothing. A page that links none of its style sheets is returned exactly as written.
 */
export function pageWithStyleSheets(files: readonly { name: string; content: string }[], entry: string): PageWithSheets {
  const page = files.find((f) => f.name === entry)?.content ?? '';
  const byName = new Map(files.filter((f) => f.name !== entry && f.name.endsWith('.css')).map((f) => [f.name, f.content]));
  if (byName.size === 0) return { html: page, sheets: [] };
  const doc = new DOMParser().parseFromString(page, 'text/html');
  // A mark nobody can have written into the page beforehand.
  const run = Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('');
  const sheets: PageWithSheets['sheets'] = [];
  for (const link of [...doc.querySelectorAll('link[href]')]) {
    if (!(link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')) continue;
    const css = byName.get((link.getAttribute('href') ?? '').trim().replace(/^\.\//, ''));
    if (css === undefined) continue;
    const style = doc.createElement('style');
    const media = link.getAttribute('media');
    if (media) style.setAttribute('media', media);
    const mark = `${run}-${sheets.length}`;
    style.setAttribute(SHEET_MARK, mark);
    link.replaceWith(style);
    sheets.push({ mark, css });
  }
  if (sheets.length === 0) return { html: page, sheets: [] };
  // The doctype decides how the browser lays the page out, so a page that had one keeps it.
  return { html: `${doc.doctype ? '<!DOCTYPE html>\n' : ''}${doc.documentElement.outerHTML}`, sheets };
}

/** Puts each style sheet into the block that waits for it in the drawn page. The page runs no script; this page reaches into it. */
function fillSheets(el: HTMLIFrameElement, sheets: PageWithSheets['sheets']): void {
  const doc = el.contentDocument;
  if (!doc) return;
  for (const sheet of sheets) {
    for (const style of doc.querySelectorAll(`style[${SHEET_MARK}="${sheet.mark}"]`)) {
      style.removeAttribute(SHEET_MARK);
      style.textContent = sheet.css;
    }
  }
}

/** Shows a project's page with the style sheets it links, for the live preview of a page with style sheets. */
export function showProjectPreview(files: readonly { name: string; content: string }[], entry: string): void {
  const stage = document.getElementById('stage');
  if (!stage) return;
  const { html, sheets } = pageWithStyleSheets(files, entry);
  void frame(stage, html, 'Preview of your page')
    .then((el) => fillSheets(el, sheets))
    .catch(() => undefined);
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A style value as the browser itself reads it, so "red" and "rgb(255, 0, 0)" are the same answer. */
function computedFor(doc: Document, property: string, value: string): string | null {
  const probe = doc.createElement('div');
  // Inline and important, so no rule in the learner's own stylesheet (not even an !important one) can change the expected value.
  probe.style.setProperty(property, value, 'important');
  // A value the browser does not accept for this property leaves the style empty.
  if (!probe.style.getPropertyValue(property)) return null;
  doc.body.appendChild(probe);
  const computed = doc.defaultView?.getComputedStyle(probe).getPropertyValue(property) ?? null;
  probe.remove();
  return computed;
}

function checkDom(doc: Document, id: string, selector: string, check: DomCheck): TestResult {
  const base = { id, expected: null, actual: null, message: null, rows: null };
  const pass = (): TestResult => ({ ...base, passed: true, reason: 'pass' });
  const wrong = (expected: string, actual: string): TestResult => ({ ...base, passed: false, reason: 'wrong', expected, actual });
  let found: Element[];
  try {
    found = [...doc.querySelectorAll(selector)];
  } catch {
    return { ...base, passed: false, reason: 'error', message: `"${selector}" is not a selector the browser understands.` };
  }
  if (check.is === 'count') return found.length === check.count ? pass() : wrong(`${check.count} matching ${selector}`, `${found.length}`);
  const el = found[0];
  if (!el) return wrong(`an element matching ${selector}`, 'none on the page');
  if (check.is === 'exists') return pass();
  if (check.is === 'text') {
    const actual = squash(el.textContent ?? '');
    return actual.toLowerCase() === squash(check.text).toLowerCase() ? pass() : wrong(`"${squash(check.text)}"`, `"${actual.slice(0, 300)}"`);
  }
  if (check.is === 'attribute') {
    const actual = el.getAttribute(check.name);
    return actual !== null && squash(actual) === squash(check.value) ? pass() : wrong(`${check.name}="${check.value}"`, actual === null ? `no ${check.name} attribute` : `${check.name}="${actual.slice(0, 300)}"`);
  }
  const view = doc.defaultView;
  if (!view) return { ...base, passed: false, reason: 'error', message: 'The page could not be measured.' };
  const actual = view.getComputedStyle(el).getPropertyValue(check.property);
  const expected = computedFor(doc, check.property, check.value);
  if (expected === null) return { ...base, passed: false, reason: 'error', message: `"${check.value}" is not a value the browser accepts for ${check.property}.` };
  return squash(actual) === squash(expected) ? pass() : wrong(`${check.property}: ${squash(expected)}`, `${check.property}: ${squash(actual) || 'not set'}`);
}

/** Renders the page out of sight and applies each check to it. */
export async function runHtml(request: RunRequest): Promise<RunResult> {
  const began = performance.now();
  const bench = document.getElementById('bench');
  const empty = (status: RunResult['status']): RunResult => ({
    type: 'result',
    id: request.id,
    status,
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    durationMs: Math.round(performance.now() - began),
    tests: request.tests.map((t) => ({ id: t.id, passed: false, reason: 'not_run', expected: null, actual: null, message: null, rows: null })),
  });
  if (!bench) return empty('crashed');
  let el: HTMLIFrameElement;
  try {
    el = await frame(bench, request.files[0]?.content ?? '', 'Page being checked');
  } catch {
    // The page never finished loading. It is taken away, not left behind.
    bench.replaceChildren();
    return empty('crashed');
  }
  const doc = el.contentDocument;
  if (!doc) {
    bench.replaceChildren();
    return empty('crashed');
  }
  const tests = request.tests.map((t): TestResult => (t.kind === 'dom' ? checkDom(doc, t.id, t.selector, t.check) : { id: t.id, passed: false, reason: 'error', expected: null, actual: null, message: 'This kind of test cannot be run for a web page.', rows: null }));
  bench.replaceChildren();
  return { ...empty('ok'), tests, durationMs: Math.round(performance.now() - began) };
}
