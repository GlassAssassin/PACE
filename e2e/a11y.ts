// Automated accessibility checks, written with Playwright's own tools and plain DOM measurement
// (no extra dependency). They cover what a machine can decide: names, roles, reading without
// color or pictures, contrast, target size, keyboard reach, a visible focus mark, and motion.
// They do not replace a person using a screen reader.
import { expect, type Locator, type Page } from '@playwright/test';

/** Problems found inside `root` by looking at the page as drawn. An empty list is a pass. */
export async function staticProblems(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const problems: string[] = [];
    const all = [el, ...el.querySelectorAll<HTMLElement>('*')] as HTMLElement[];
    const style = (n: Element) => getComputedStyle(n);
    const shown = (n: Element): boolean => {
      const r = n.getBoundingClientRect();
      const s = style(n);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const label = (n: Element): string => `<${n.tagName.toLowerCase()}> "${(n.getAttribute('aria-label') ?? n.textContent ?? '').trim().slice(0, 40)}"`;
    const off = (n: Element): boolean => !!n.closest('[disabled], [aria-disabled="true"]');

    // Colors are read by painting them, so any CSS color syntax comes back as plain numbers.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (top: number[], under: number[]): number[] => {
      const a = top[3]! + under[3]! * (1 - top[3]!);
      if (a === 0) return [0, 0, 0, 0];
      return [...[0, 1, 2].map((i) => (top[i]! * top[3]! + under[i]! * under[3]! * (1 - top[3]!)) / a), a];
    };
    const backdrop = (n: Element): number[] => {
      const layers: number[][] = [];
      for (let p: Element | null = n; p; p = p.parentElement) {
        const c = rgba(style(p).backgroundColor);
        if (c[3]! > 0) layers.push(c);
        if (c[3] === 1) break;
      }
      return layers.reverse().reduce((bg, layer) => over(layer, bg), [255, 255, 255, 1]);
    };
    const luminance = (c: number[]): number => {
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const opacity = (n: Element): number => {
      let o = 1;
      for (let p: Element | null = n; p; p = p.parentElement) o *= Number(style(p).opacity);
      return o;
    };

    // 1. Text contrast (WCAG 1.4.3): 4.5 to 1, or 3 to 1 for large text. Text of a switched-off control is exempt.
    for (const n of all) {
      const own = [...n.childNodes].some((c) => c.nodeType === Node.TEXT_NODE && c.textContent!.trim().length > 0);
      if (!own || !shown(n) || off(n)) continue;
      const s = style(n);
      const svgText = n instanceof SVGElement;
      const fg = rgba(svgText ? s.fill : s.color);
      fg[3] = fg[3]! * opacity(n);
      const bg = backdrop(n);
      const [hi, lo] = [luminance(over(fg, bg)), luminance(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(s.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)} on ${label(n)}`);
    }

    // 2. Pictures: every drawing is either hidden from assistive technology or named (1.1.1).
    for (const svg of el.querySelectorAll('svg')) {
      const hidden = svg.closest('[aria-hidden="true"]');
      const named = svg.getAttribute('role') === 'img' && (svg.getAttribute('aria-label') ?? '').trim();
      if (!hidden && !named) problems.push(`an svg is neither aria-hidden nor a named image`);
    }
    for (const img of el.querySelectorAll('img')) if (img.getAttribute('alt') === null) problems.push('an image has no alt');

    // 3. Controls: big enough to hit (2.5.8), and never pulled out of the natural tab order (2.4.3).
    for (const c of el.querySelectorAll<HTMLElement>('button, input, textarea, select, summary, [role="radio"]')) {
      if (!shown(c)) continue;
      const r = c.getBoundingClientRect();
      if (r.width < 24 || r.height < 24) problems.push(`target ${Math.round(r.width)}×${Math.round(r.height)} on ${label(c)}`);
    }
    for (const n of all) if (n.tabIndex > 0) problems.push(`positive tabindex on ${label(n)}`);

    // 4. Structure that assistive technology relies on (1.3.1).
    const ids = all.map((n) => n.id).filter(Boolean);
    for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) problems.push(`the id "${id}" is used twice`);
    for (const l of el.querySelectorAll('label[for]')) if (!document.getElementById(l.getAttribute('for')!)) problems.push(`a label points at nothing: ${label(l)}`);
    for (const list of el.querySelectorAll('ul, ol')) if ([...list.children].some((c) => c.tagName !== 'LI')) problems.push('a list holds something that is not a list item');
    for (const th of el.querySelectorAll('th')) if (!th.getAttribute('scope')) problems.push(`a table header has no scope: ${label(th)}`);
    for (const live of el.querySelectorAll('[aria-live]')) if (!['polite', 'assertive'].includes(live.getAttribute('aria-live')!)) problems.push('a live region with an unknown setting');

    // 5. The state in words (spec/08 §8.3): present, announced politely, and not empty.
    const state = el.querySelector('[data-testid="widget-state"]');
    if (!state) problems.push('no text description of the state');
    else {
      if (state.getAttribute('role') !== 'status' || state.getAttribute('aria-live') !== 'polite') problems.push('the state description is not a polite status');
      if ((state.textContent ?? '').trim().length < 12) problems.push('the state description is empty');
    }
    if ((el.querySelector('[data-testid="widget-text-alternative"]')?.textContent ?? '').trim().length < 20) problems.push('no text alternative');

    // 6. Nothing spills sideways (1.4.10): the widget fits its column, and anything wider scrolls inside itself.
    if (el.scrollWidth - el.clientWidth > 1) problems.push(`the widget is ${el.scrollWidth - el.clientWidth}px wider than its column`);
    const edge = el.getBoundingClientRect().right + 1;
    for (const n of all) {
      if (!shown(n) || n.closest('.sr-only')) continue;
      const scroller = n.parentElement?.closest('[role="region"][tabindex]');
      if (!scroller && n.getBoundingClientRect().right > edge) problems.push(`${label(n)} sticks out of the widget`);
    }
    return [...new Set(problems)];
  });
}

/** Every control inside `root` has an accessible name (4.1.2), by Playwright's own computation. */
export async function expectNamedControls(root: Locator, what: string): Promise<void> {
  const controls = await root.locator('button, input, textarea, select, summary, [role="radio"], [role="region"][tabindex]').all();
  for (const control of controls) await expect(control, `${what}: every control needs a name`).toHaveAccessibleName(/\S/);
}

/**
 * Walks the widget with the Tab key alone (2.1.1): every control that can take focus is reached,
 * in the order it appears, and each one shows where the focus is (2.4.7).
 */
export async function expectKeyboardReach(page: Page, root: Locator, what: string): Promise<number> {
  // Marks from an earlier walk (one that failed part-way, say) must not be mistaken for this one's.
  await page.evaluate(() => document.querySelectorAll('[data-tab-root], [data-tab-stop]').forEach((n) => (n.removeAttribute('data-tab-root'), n.removeAttribute('data-tab-stop'))));
  const count = await root.evaluate((el) => {
    const focusable = [...el.querySelectorAll<HTMLElement>('button, input, textarea, select, summary, [tabindex]')].filter((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !(c as HTMLButtonElement).disabled && c.tabIndex >= 0;
    });
    focusable.forEach((c, i) => c.setAttribute('data-tab-stop', String(i)));
    el.setAttribute('data-tab-root', '');
    return focusable.length;
  });
  if (count === 0) return 0;
  await root.locator('[data-tab-stop="0"]').focus();
  // Step off and back on, so the first control is reached by keyboard like the rest.
  await page.keyboard.press('Shift+Tab');
  const reached: number[] = [];
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      // Only a control of this widget counts; focus anywhere else is reported as having left it.
      const active = focused?.closest('[data-tab-root]') ? focused : null;
      const s = active ? getComputedStyle(active) : null;
      const marked = !!s && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none');
      return { stop: active?.getAttribute('data-tab-stop') ?? null, marked, name: (focused?.getAttribute('aria-label') ?? focused?.textContent ?? '').trim().slice(0, 30) };
    });
    // Focus that has left the widget has no stop number; that must never read as "the first control".
    expect(at.stop, `${what}: Tab left the widget, or landed on something that isn't one of its controls ("${at.name}")`).not.toBeNull();
    expect(at.marked, `${what}: no visible focus on "${at.name}"`).toBe(true);
    reached.push(Number(at.stop));
  }
  expect(reached, `${what}: Tab reaches every control, in order`).toEqual(Array.from({ length: count }, (_, i) => i));
  return count;
}

/** With "reduce motion" on, nothing inside `root` animates or eases (2.3.3). */
export async function movingParts(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const seconds = (v: string): number => Math.max(...v.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x) || 0)));
    return [el, ...el.querySelectorAll('*')]
      .filter((n) => {
        const s = getComputedStyle(n);
        return seconds(s.transitionDuration) > 0.001 || (s.animationName !== 'none' && seconds(s.animationDuration) > 0.001);
      })
      .map((n) => `<${n.tagName.toLowerCase()} class="${String(n.getAttribute('class')).slice(0, 60)}">`);
  });
}
