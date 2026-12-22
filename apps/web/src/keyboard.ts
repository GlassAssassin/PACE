// A phone's on-screen keyboard (Phase 6, Part 6b). Where the browser makes the page shorter when
// the keyboard opens (index.html asks for that), nothing here is needed. Where it lays the keyboard
// over the page instead (Safari on an iPhone), whatever is pinned to the bottom of the screen would
// sit under it. This keeps the height the keyboard covers in the CSS variable `--kb`, and
// `.kb-clear` in styles.css lifts pinned things by that much.

/** How much of the bottom of the page the keyboard covers, in CSS pixels. Zero on a computer. */
export function keyboardInset(layoutHeight: number, view: { height: number; offsetTop: number; scale?: number } | null | undefined): number {
  if (!view) return 0;
  // A pinch-zoomed page has a small visual viewport too, and that is not a keyboard.
  if (view.scale !== undefined && Math.abs(view.scale - 1) > 0.01) return 0;
  const covered = layoutHeight - view.height - view.offsetTop;
  // A browser bar sliding in or out moves this by a few dozen pixels. A keyboard is far taller.
  return covered > 120 ? Math.round(covered) : 0;
}

/** Keeps `--kb` up to date for as long as the page is open. */
export function watchKeyboard(): void {
  const view = window.visualViewport;
  if (!view) return;
  const set = (): void => document.documentElement.style.setProperty('--kb', `${keyboardInset(window.innerHeight, view)}px`);
  view.addEventListener('resize', set);
  view.addEventListener('scroll', set);
  set();
}
