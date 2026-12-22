// A small, safe arithmetic evaluator (spec/08 §8.4). Model-written expressions are untrusted, so this
// is a hand-written parser over a fixed whitelist: numbers, variables, operators and named functions.
// There is no eval, no property access and no way to define or import anything.

export class MathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathError';
  }
}

const MAX_LENGTH = 500;
const MAX_TOKENS = 300;
const MAX_DEPTH = 40;

type Token = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

const OPERATORS = ['==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '%', '^', '(', ')', ','];
// Maps, not plain objects: a lookup of "constructor" or "__proto__" must find nothing.
const CONSTANTS = new Map<string, number>([
  ['pi', Math.PI],
  ['e', Math.E],
]);

function gcd(a: number, b: number): number {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) [a, b] = [b, a % b];
  return a;
}

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > 170) throw new MathError('factorial needs a whole number from 0 to 170.');
  let out = 1;
  for (let i = 2; i <= n; i++) out *= i;
  return out;
}

function arity(name: string, args: number[], min: number, max = min): void {
  if (args.length < min || args.length > max) throw new MathError(`${name} takes ${min === max ? min : `${min} to ${max}`} argument(s).`);
}

const FUNCTION_TABLE: Record<string, (args: number[]) => number> = {
  abs: (a) => (arity('abs', a, 1), Math.abs(a[0]!)),
  sqrt: (a) => (arity('sqrt', a, 1), Math.sqrt(a[0]!)),
  floor: (a) => (arity('floor', a, 1), Math.floor(a[0]!)),
  ceil: (a) => (arity('ceil', a, 1), Math.ceil(a[0]!)),
  round: (a) => {
    arity('round', a, 1, 2);
    const digits = a[1] ?? 0;
    if (!Number.isInteger(digits) || digits < 0 || digits > 12) throw new MathError('round takes 0 to 12 decimal places.');
    const f = 10 ** digits;
    return Math.round((a[0]! + Number.EPSILON) * f) / f;
  },
  min: (a) => (arity('min', a, 1, 20), Math.min(...a)),
  max: (a) => (arity('max', a, 1, 20), Math.max(...a)),
  gcd: (a) => (arity('gcd', a, 2), gcd(a[0]!, a[1]!)),
  lcm: (a) => {
    arity('lcm', a, 2);
    const g = gcd(a[0]!, a[1]!);
    return g === 0 ? 0 : Math.abs(Math.round(a[0]!) * Math.round(a[1]!)) / g;
  },
  mod: (a) => {
    arity('mod', a, 2);
    if (a[1] === 0) throw new MathError('Division by zero.');
    return ((a[0]! % a[1]!) + a[1]!) % a[1]!;
  },
  pow: (a) => (arity('pow', a, 2), Math.pow(a[0]!, a[1]!)),
  exp: (a) => (arity('exp', a, 1), Math.exp(a[0]!)),
  ln: (a) => (arity('ln', a, 1), Math.log(a[0]!)),
  log10: (a) => (arity('log10', a, 1), Math.log10(a[0]!)),
  log: (a) => (arity('log', a, 1, 2), a.length === 2 ? Math.log(a[0]!) / Math.log(a[1]!) : Math.log(a[0]!)),
  sin: (a) => (arity('sin', a, 1), Math.sin(a[0]!)),
  cos: (a) => (arity('cos', a, 1), Math.cos(a[0]!)),
  tan: (a) => (arity('tan', a, 1), Math.tan(a[0]!)),
  factorial: (a) => (arity('factorial', a, 1), factorial(a[0]!)),
  choose: (a) => {
    arity('choose', a, 2);
    const [n, k] = [a[0]!, a[1]!];
    if (!Number.isInteger(n) || !Number.isInteger(k) || k < 0 || k > n) throw new MathError('choose needs whole numbers with 0 ≤ k ≤ n.');
    return Math.round(factorial(n) / (factorial(k) * factorial(n - k)));
  },
};

const FUNCTIONS = new Map(Object.entries(FUNCTION_TABLE));

function tokenize(source: string): Token[] {
  if (source.length > MAX_LENGTH) throw new MathError('The expression is too long.');
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(source.slice(i));
    if (num) {
      tokens.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
    if (id) {
      tokens.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    // Typographic operators that models and learners write.
    const mapped = { '×': '*', '·': '*', '÷': '/', '−': '-', '≤': '<=', '≥': '>=', '≠': '!=' }[ch];
    const op = mapped ?? OPERATORS.find((o) => source.startsWith(o, i));
    if (!op) throw new MathError(`Unexpected character "${ch}".`);
    tokens.push({ t: 'op', v: op });
    i += mapped ? 1 : op.length;
    if (tokens.length > MAX_TOKENS) throw new MathError('The expression is too long.');
  }
  return tokens;
}

type Node = (vars: Record<string, number>) => number;

/** Parses an expression once. The returned function evaluates it with a set of variables. */
export function compile(source: string): Node {
  const tokens = tokenize(source);
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const isWord = (v: string) => peek()?.t === 'id' && peek()!.v === v;
  const take = () => tokens[pos++];
  const nested = <T>(fn: () => T): T => {
    if (++depth > MAX_DEPTH) throw new MathError('The expression is nested too deeply.');
    try {
      return fn();
    } finally {
      depth--;
    }
  };

  const expression = (): Node => nested(or);
  function or(): Node {
    let left = and();
    while (isWord('or')) {
      take();
      const l = left;
      const r = and();
      left = (v) => (l(v) !== 0 || r(v) !== 0 ? 1 : 0);
    }
    return left;
  }
  function and(): Node {
    let left = not();
    while (isWord('and')) {
      take();
      const l = left;
      const r = not();
      left = (v) => (l(v) !== 0 && r(v) !== 0 ? 1 : 0);
    }
    return left;
  }
  function not(): Node {
    if (isWord('not')) {
      take();
      const inner = nested(not);
      return (v) => (inner(v) === 0 ? 1 : 0);
    }
    return comparison();
  }
  function comparison(): Node {
    const left = sum();
    const tok = peek();
    if (tok?.t === 'op' && ['==', '!=', '<=', '>=', '<', '>'].includes(tok.v)) {
      take();
      const right = sum();
      const op = tok.v;
      return (v) => {
        const [a, b] = [left(v), right(v)];
        const eq = Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
        const result = op === '==' ? eq : op === '!=' ? !eq : op === '<=' ? a < b || eq : op === '>=' ? a > b || eq : op === '<' ? a < b && !eq : a > b && !eq;
        return result ? 1 : 0;
      };
    }
    return left;
  }
  function sum(): Node {
    let left = term();
    while (isOp('+') || isOp('-')) {
      const op = take()!.v;
      const l = left;
      const r = term();
      left = op === '+' ? (v) => l(v) + r(v) : (v) => l(v) - r(v);
    }
    return left;
  }
  function term(): Node {
    let left = unary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = take()!.v;
      const l = left;
      const r = unary();
      left =
        op === '*'
          ? (v) => l(v) * r(v)
          : (v) => {
              const d = r(v);
              if (d === 0) throw new MathError('Division by zero.');
              return op === '/' ? l(v) / d : l(v) % d;
            };
    }
    return left;
  }
  function unary(): Node {
    if (isOp('-')) {
      take();
      const inner = nested(unary);
      return (v) => -inner(v);
    }
    if (isOp('+')) {
      take();
      return nested(unary);
    }
    return power();
  }
  function power(): Node {
    const base = primary();
    if (isOp('^')) {
      take();
      const exponent = nested(unary);
      return (v) => Math.pow(base(v), exponent(v));
    }
    return base;
  }
  function primary(): Node {
    const tok = take();
    if (!tok) throw new MathError('The expression ended unexpectedly.');
    if (tok.t === 'num') return () => tok.v;
    if (tok.t === 'op' && tok.v === '(') {
      const inner = expression();
      if (!isOp(')')) throw new MathError('A closing bracket is missing.');
      take();
      return inner;
    }
    if (tok.t === 'id') {
      const name = tok.v;
      if (isOp('(')) {
        take();
        const lower = name.toLowerCase();
        const fn = FUNCTIONS.get(lower);
        if (!fn && lower !== 'if') throw new MathError(`Unknown function "${name}".`);
        const args: Node[] = [];
        if (!isOp(')')) {
          do args.push(expression());
          while (isOp(',') && take());
        }
        if (!isOp(')')) throw new MathError('A closing bracket is missing.');
        take();
        if (!fn) {
          // if(condition, a, b) evaluates only the branch it picks, so the other may be undefined.
          const [cond, yes, no] = args;
          if (args.length !== 3 || !cond || !yes || !no) throw new MathError('if takes 3 arguments: if(condition, a, b).');
          return (v) => (cond(v) !== 0 ? yes(v) : no(v));
        }
        return (v) => fn(args.map((a) => a(v)));
      }
      return (v) => {
        const value = Object.hasOwn(v, name) ? v[name] : CONSTANTS.get(name.toLowerCase());
        if (typeof value !== 'number') throw new MathError(`Unknown name "${name}".`);
        return value;
      };
    }
    throw new MathError(`Unexpected "${tok.v}".`);
  }

  const root = expression();
  if (pos < tokens.length) throw new MathError(`Unexpected "${String(tokens[pos]!.v)}".`);
  return (vars) => {
    const value = root(vars);
    if (!Number.isFinite(value)) throw new MathError('The result is not a finite number.');
    return value;
  };
}

/** Names an expression may not use for a variable: functions, logic words and `if`. */
export const RESERVED_NAMES: readonly string[] = [...FUNCTIONS.keys(), 'if', 'and', 'or', 'not'];

/** The functions the evaluator knows, for prompts and error messages. */
export const FUNCTION_NAMES: readonly string[] = [...FUNCTIONS.keys(), 'if'];

/**
 * Lists the variable names an expression reads, without evaluating it. Built-in constants (pi, e)
 * are included, because a variable of the same name would replace them. Throws MathError when the
 * expression doesn't parse.
 */
export function variablesIn(source: string): string[] {
  compile(source);
  const tokens = tokenize(source);
  const names = new Set<string>();
  tokens.forEach((tok, i) => {
    if (tok.t !== 'id' || ['and', 'or', 'not'].includes(tok.v)) return;
    const next = tokens[i + 1];
    if (next?.t === 'op' && next.v === '(') return;
    names.add(tok.v);
  });
  return [...names];
}

/** Evaluates an expression with optional variables. Throws MathError on anything it won't compute. */
export function evaluate(source: string, vars: Record<string, number> = {}): number {
  return compile(source)(vars);
}

/** Are two numbers equal within a tolerance that scales with their size? */
export function numbersMatch(a: number, b: number, tolerance = 1e-6): boolean {
  return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * Reads a number a learner typed: "0.75", "3/4", "1,234.5", "−3", "25%", "2 1/2", "$5.50".
 * Returns null when the text isn't a single number.
 */
export function parseNumericAnswer(text: string): number | null {
  const cleaned = text
    .trim()
    .replace(/−/g, '-')
    .replace(/\s+/g, ' ')
    // A currency sign in front of the number, before or after a minus sign, is not part of the value.
    .replace(/^(-?)\s*[$€£¥]\s*(-?)/, '$1$2');
  if (!cleaned || cleaned.length > 60) return null;
  const percent = cleaned.endsWith('%');
  const body = (percent ? cleaned.slice(0, -1) : cleaned).trim().replace(/(\d),(?=\d{3}(\D|$))/g, '$1');
  let value: number | null = null;
  const mixed = /^(-?)(\d+) (\d+)\/(\d+)$/.exec(body);
  const fraction = /^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/.exec(body);
  if (mixed) {
    const den = Number(mixed[4]);
    if (den !== 0) value = (mixed[1] ? -1 : 1) * (Number(mixed[2]) + Number(mixed[3]) / den);
  } else if (fraction) {
    const den = Number(fraction[2]);
    if (den !== 0) value = Number(fraction[1]) / den;
  } else if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(body)) {
    value = Number(body);
  }
  if (value === null || !Number.isFinite(value)) return null;
  return percent ? value / 100 : value;
}
