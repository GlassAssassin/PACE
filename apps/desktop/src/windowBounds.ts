// Where the window opens: where it was last time, if that place still exists.

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_SIZE = { width: 1280, height: 860 };
/** The interface works down to a phone's width. */
export const MIN_SIZE = { width: 390, height: 560 };

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000;

/**
 * The saved place, when it can still be used: the size is sensible and enough of the window's top edge
 * is on a screen that is connected now to take hold of it. Otherwise null, and the system chooses.
 * `screens` are the usable areas of the connected screens.
 */
export function restoreBounds(saved: unknown, screens: readonly Bounds[]): Bounds | null {
  if (!saved || typeof saved !== 'object') return null;
  const b = saved as Partial<Bounds>;
  if (!whole(b.x) || !whole(b.y) || !whole(b.width) || !whole(b.height)) return null;
  const bounds: Bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  if (bounds.width < MIN_SIZE.width || bounds.height < MIN_SIZE.height) return null;
  // The strip along the top of the window that can be dragged.
  const grip = { left: bounds.x, right: bounds.x + bounds.width, top: bounds.y, bottom: bounds.y + 32 };
  for (const s of screens) {
    const overlapX = Math.min(grip.right, s.x + s.width) - Math.max(grip.left, s.x);
    const overlapY = Math.min(grip.bottom, s.y + s.height) - Math.max(grip.top, s.y);
    if (overlapX >= 120 && overlapY >= 24 && bounds.width <= s.width + 32 && bounds.height <= s.height + 32) return bounds;
  }
  return null;
}
