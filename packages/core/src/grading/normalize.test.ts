import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { editDistance, foldDiacritics, matchText, normalizeAnswer } from './normalize';

describe('normalizeAnswer', () => {
  it.each([
    ['  HOLA\n\t mundo  ', 'hola mundo'],
    ['¿ESTÁ aquí?', '¿está aquí'],
    ['Straße', 'strasse'],
    ['STRAẞE', 'strasse'],
    ['１２３ ＡＢＣ', '123 abc'],
    ['“L’été — c’est l’heure!”', "l'été - c'est l'heure"],
    ['a‐b‑c‒d–e—f―g−h', 'a-b-c-d-e-f-g-h'],
    ['  "\'Résumé!\'".  ', 'résumé'],
    ['hello.!?;:,', 'hello'],
    ['... ? ;', ''],
    ['élève', 'élève'],
    ['e\u0301le\u0300ve', 'élève'],
    ['ΕΛΛΑΣ', 'ελλασ'],
    ['Ελλας', 'ελλασ'],
    ['日本語', '日本語'],
    ["'tis", "'tis"],
    ["dogs'", "dogs'"],
  ])('normalizes %j to %j', (given, expected) => {
    expect(normalizeAnswer(given)).toBe(expected);
  });

  it('keeps dotless i distinct', () => {
    expect(normalizeAnswer('ı')).not.toBe(normalizeAnswer('I'));
  });

  it('is idempotent on arbitrary Unicode text', () => {
    const unicode = fc.array(fc.integer({ min: 0, max: 0x10ffff }), { maxLength: 40 })
      .map((points) => String.fromCodePoint(...points));
    fc.assert(fc.property(unicode, (text) => {
      expect(normalizeAnswer(normalizeAnswer(text))).toBe(normalizeAnswer(text));
    }));
  });
});

describe('foldDiacritics', () => {
  it('normalizes first and removes combining marks in several scripts', () => {
    expect(foldDiacritics(' “ESTÁ!” ')).toBe('esta');
    expect(foldDiacritics('ÉLÈVE')).toBe('eleve');
    expect(foldDiacritics('ÜBER Straße')).toBe('uber strasse');
    expect(foldDiacritics('άλφα')).toBe('αλφα');
    expect(foldDiacritics('か\u3099')).toBe('か');
  });
});

describe('editDistance', () => {
  it.each([
    ['', '', 0], ['', 'abc', 3], ['abc', '', 3], ['same', 'same', 0],
    ['kitten', 'sitting', 3], ['abc', 'acb', 1], ['CA', 'ABC', 2],
    ['😀a', 'a😀', 1], ['😀', '😃', 1], ['😀', '', 1],
  ])('measures %j against %j', (a, b, expected) => {
    expect(editDistance(a, b)).toBe(expected);
  });

  it('caps distances above the threshold, including length and row early stops', () => {
    expect(editDistance('abcdefgh', 'a', 2)).toBe(3);
    expect(editDistance('x'.repeat(10000), 'y'.repeat(10000), 1)).toBe(2);
    expect(editDistance('kitten', 'sitting', 1)).toBe(2);
    expect(editDistance('abc', 'acb', 1)).toBe(1);
    expect(editDistance('same', 'same', 0)).toBe(0);
    expect(editDistance('a', 'b', 0)).toBe(1);
  });

  it('property: bounded results agree with the unbounded distance and are symmetric', () => {
    const word = fc.array(fc.constantFrom('a', 'b', 'c', '😀'), { maxLength: 10 }).map((chars) => chars.join(''));
    fc.assert(fc.property(word, word, fc.integer({ min: 0, max: 5 }), (a, b, max) => {
      const full = editDistance(a, b);
      expect(editDistance(b, a)).toBe(full);
      expect(editDistance(a, b, max)).toBe(Math.min(full, max + 1));
    }), { numRuns: 500 });
  });
});

describe('matchText', () => {
  it.each([
    [' HOLA! ', ['hola'], 'exact'],
    ['STRASSE', ['Straße'], 'exact'],
    ['3/4', ['0.75'], 'exact'],
    ['25%', ['0.25'], 'exact'],
    ['$5.50', ['5.5'], 'exact'],
    ['０．５', ['1/2'], 'exact'],
    ['0.30000001', ['0.3'], 'exact'],
    ['esta', ['está'], 'accent'],
    ['resume', ['résumé'], 'accent'],
    ['plnaet', ['planet'], 'typo'],
    ['planets', ['planet'], 'typo'],
    ['plane', ['planet'], 'typo'],
    ['plat', ['plant'], 'none'],
    ['123457', ['123456'], 'none'],
    ['0.2501', ['0.2500'], 'none'],
    ['😀😀😃', ['😀😀😀'], 'none'],
    ['', [''], 'none'],
    [' \t ', [''], 'none'],
    ['!!!', ['!!!'], 'none'],
    ['wrong', [], 'none'],
    ['wrong', ['answer'], 'none'],
  ] as const)('matches %j as %s', (given, accepted, expected) => {
    expect(matchText(given, accepted)).toBe(expected);
  });

  it('chooses the best match regardless of accepted answer order', () => {
    expect(matchText('resume', ['resumes', 'résumé', 'RESUME!'])).toBe('exact');
    expect(matchText('resume', ['resumes', 'résumé'])).toBe('accent');
    expect(matchText('resume', ['résumé', 'resumes'])).toBe('accent');
    expect(matchText('resume', ['wrong', 'resumes'])).toBe('typo');
  });
});
