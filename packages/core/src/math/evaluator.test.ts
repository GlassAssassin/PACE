import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { compile, evaluate, MathError, numbersMatch, parseNumericAnswer, variablesIn } from './evaluator';

describe('evaluate', () => {
  it('follows the usual order of operations', () => {
    expect(evaluate('2 + 3 * 4')).toBe(14);
    expect(evaluate('(2 + 3) * 4')).toBe(20);
    expect(evaluate('2 ^ 3 ^ 2')).toBe(512);
    expect(evaluate('-2 ^ 2')).toBe(-4);
    expect(evaluate('10 - 4 - 3')).toBe(3);
    expect(evaluate('7 % 3')).toBe(1);
    expect(evaluate('1.5e2 + .5')).toBe(150.5);
  });

  it('uses variables and constants', () => {
    expect(evaluate('(12 - b) / a', { a: 3, b: 3 })).toBe(3);
    expect(evaluate('2 * pi')).toBeCloseTo(6.283185, 5);
    expect(evaluate('e', { e: 5 })).toBe(5);
  });

  it('supports the whitelisted functions', () => {
    expect(evaluate('sqrt(16) + abs(-3)')).toBe(7);
    expect(evaluate('round(2.675, 2)')).toBe(2.68);
    expect(evaluate('gcd(12, 18) + lcm(4, 6)')).toBe(18);
    expect(evaluate('mod(-1, 5)')).toBe(4);
    expect(evaluate('max(1, 9, 4) - min(3, 2)')).toBe(7);
    expect(evaluate('choose(5, 2) + factorial(4)')).toBe(34);
    expect(evaluate('log(8, 2)')).toBeCloseTo(3, 9);
  });

  it('evaluates comparisons and logic for template constraints', () => {
    expect(evaluate('a != b and a > 1', { a: 3, b: 5 })).toBe(1);
    expect(evaluate('a == b or not (a < 10)', { a: 3, b: 5 })).toBe(0);
    expect(evaluate('0.1 + 0.2 == 0.3')).toBe(1);
  });

  it('if() evaluates only the branch it picks', () => {
    expect(evaluate('if(a > 0, 10 / a, 0)', { a: 0 })).toBe(0);
    expect(evaluate('if(op_index == 1, (12 - 3) / a, (12 + 3) / a)', { op_index: 2, a: 3 })).toBe(5);
    expect(() => evaluate('if(1, 2)')).toThrow('if takes 3 arguments');
  });

  it('lists the variables an expression reads', () => {
    expect(variablesIn('(12 - b) / a + sqrt(b) * pi').sort()).toEqual(['a', 'b', 'pi']);
    expect(variablesIn('a != b and not (max(a, 2) > c)').sort()).toEqual(['a', 'b', 'c']);
    expect(() => variablesIn('2 +')).toThrow(MathError);
  });

  it('accepts typographic operators', () => {
    expect(evaluate('17 × 23')).toBe(391);
    expect(evaluate('12 ÷ 4 − 1')).toBe(2);
  });

  it('refuses anything outside the whitelist', () => {
    for (const bad of ['constructor', 'process.exit(1)', 'a.b', 'x = 5', 'alert(1)', '[1,2]', '"text"', 'globalThis', '1; 2', 'require("fs")', '`x`']) {
      expect(() => evaluate(bad), bad).toThrow(MathError);
    }
  });

  it('finds nothing on Object.prototype, as a function or as a name', () => {
    for (const bad of ['__proto__(1)', 'constructor(5) * 2', 'toString(1)', 'hasOwnProperty(1)', 'valueOf()', '__proto__ == 1', 'constructor', 'toString + 1', '__defineGetter__(1, 2)']) {
      expect(() => evaluate(bad), bad).toThrow(MathError);
    }
    // A variable that is not a number is refused too, whatever the caller passed in.
    expect(() => evaluate('a + 1', { a: '2' as unknown as number })).toThrow('Unknown name');
  });

  it('refuses results that are not finite numbers', () => {
    expect(() => evaluate('1 / 0')).toThrow('Division by zero.');
    expect(() => evaluate('sqrt(-1)')).toThrow(MathError);
    expect(() => evaluate('10 ^ 400')).toThrow(MathError);
    expect(() => evaluate('factorial(200)')).toThrow(MathError);
  });

  it('refuses oversized and deeply nested input', () => {
    expect(() => evaluate(`${'('.repeat(60)}1${')'.repeat(60)}`)).toThrow('nested too deeply');
    expect(() => evaluate('1+'.repeat(300) + '1')).toThrow('too long');
  });

  it('reports syntax problems', () => {
    expect(() => evaluate('2 +')).toThrow(MathError);
    expect(() => evaluate('(2 + 3')).toThrow('closing bracket');
    expect(() => evaluate('2 3')).toThrow(MathError);
    expect(() => evaluate('abs()')).toThrow(MathError);
  });

  it('compiles once and evaluates many times', () => {
    const f = compile('a * a + 1');
    expect([1, 2, 3].map((a) => f({ a }))).toEqual([2, 5, 10]);
  });

  it('property: agrees with JavaScript on integer arithmetic', () => {
    fc.assert(
      fc.property(fc.integer({ min: -50, max: 50 }), fc.integer({ min: -50, max: 50 }), fc.integer({ min: 1, max: 20 }), (a, b, c) => {
        return evaluate('(a + b) * c - a / c', { a, b, c }) === (a + b) * c - a / c;
      }),
    );
  });

  it('property: never throws anything except MathError on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        try {
          evaluate(text);
        } catch (e) {
          return e instanceof MathError;
        }
        return true;
      }),
    );
  });
});

describe('numbersMatch', () => {
  it('compares with a tolerance that scales with size', () => {
    expect(numbersMatch(0.1 + 0.2, 0.3)).toBe(true);
    expect(numbersMatch(1_000_000, 1_000_000.4)).toBe(true);
    expect(numbersMatch(3, 3.01)).toBe(false);
  });
});

describe('parseNumericAnswer', () => {
  it('reads the ways people write numbers', () => {
    expect(parseNumericAnswer('0.75')).toBe(0.75);
    expect(parseNumericAnswer(' 3/4 ')).toBe(0.75);
    expect(parseNumericAnswer('−3')).toBe(-3);
    expect(parseNumericAnswer('1,234.5')).toBe(1234.5);
    expect(parseNumericAnswer('25%')).toBe(0.25);
    expect(parseNumericAnswer('2 1/2')).toBe(2.5);
    expect(parseNumericAnswer('1e3')).toBe(1000);
    expect(parseNumericAnswer('$5.50')).toBe(5.5);
    expect(parseNumericAnswer('-£1,200')).toBe(-1200);
    expect(parseNumericAnswer('€ 3/4')).toBe(0.75);
  });

  it('returns null for anything that is not one number', () => {
    for (const bad of ['', 'x = 3', 'three', '3 or 4', '1/0', '3 apples', '1,23', '$', '$$5', '--5']) expect(parseNumericAnswer(bad), bad).toBeNull();
  });
});
