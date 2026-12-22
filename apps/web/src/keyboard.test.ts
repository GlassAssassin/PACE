import { describe, expect, it } from 'vitest';
import { keyboardInset } from './keyboard';

describe('how much of the page the on-screen keyboard covers', () => {
  it('is nothing on a computer, where the page and what is seen of it are the same height', () => {
    expect(keyboardInset(900, { height: 900, offsetTop: 0, scale: 1 })).toBe(0);
    expect(keyboardInset(900, null)).toBe(0);
    expect(keyboardInset(900, undefined)).toBe(0);
  });

  it('is the height of the keyboard on a phone that lays it over the page', () => {
    expect(keyboardInset(844, { height: 508, offsetTop: 0, scale: 1 })).toBe(336);
    // The page scrolled up under the keyboard: what is hidden at the bottom is less.
    expect(keyboardInset(844, { height: 508, offsetTop: 100, scale: 1 })).toBe(236);
  });

  it('ignores a browser bar sliding in, and a page that is pinch-zoomed', () => {
    expect(keyboardInset(844, { height: 780, offsetTop: 0, scale: 1 })).toBe(0);
    expect(keyboardInset(844, { height: 422, offsetTop: 0, scale: 2 })).toBe(0);
  });
});
