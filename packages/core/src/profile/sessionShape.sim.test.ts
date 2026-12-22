import { describe, expect, it } from 'vitest';
import { createRng } from '../random';
import { isLook, readSessionShape, SESSION_RULES, type SessionRules, type SessionShapeReadout, type TimedAnswer } from './sessionShape';

const LOOKS = [10, 20, 40, 80] as const;
const LEARNERS = 200;
const SHUFFLES = 1023;
const SEED = 'session-shape-simulation-v1';
// About 4 and 8 seconds on a quiet machine. The whole suite runs many files at once, and other sessions may be running theirs.
const SIM_TIMEOUT = 90_000;
interface Case { name: string; drop: number; point: number | null; harderAfter?: number; baseline?: [number, number]; minutes?: [number, number] }
const CASES: Case[] = [
  { name: 'No fade', drop: 0, point: null },
  ...[0.10, 0.20, 0.30].flatMap((drop) => [15, 25].map((point) => ({ name: `${drop.toFixed(2)} after ${point}`, drop, point }))),
  { name: 'No fade; later 0.10 harder', drop: 0, point: null, harderAfter: 20 },
  // The test assumes a sitting's before-minus-after difference is as likely to fall either side of zero when there is
  // no fade. That is not exact: with accuracy near 1 and few answers before a cut, the difference is lopsided. These
  // two cases press on it (an independent review asked for them).
  { name: 'No fade; very accurate (0.92 to 0.98)', drop: 0, point: null, baseline: [0.92, 0.98] },
  { name: 'No fade; very accurate, short sittings (12 to 22 min)', drop: 0, point: null, baseline: [0.92, 0.98], minutes: [12, 22] },
];
type Fade = Extract<SessionShapeReadout, { status: 'fade' }>;
interface History { answers: TimedAnswer[]; ends: number[] }
interface Result { at: (Fade | null)[]; first: Fade | null }

/** Same timing, baseline, day effects and outcome draws across cases and rules. */
function history(learner: number, scenario: Case): History {
  const rng = createRng(`${SEED}:${learner}:answers`);
  const [low, high] = scenario.baseline ?? [0.55, 0.9];
  const [shortest, longest] = scenario.minutes ?? [8, 50];
  const baseline = low + (high - low) * rng.next();
  const answers: TimedAnswer[] = [];
  const ends: number[] = [];
  for (let day = 0; ends.length < LOOKS.at(-1)!; day++) {
    const duration = shortest + (longest - shortest) * rng.next();
    const daily = baseline + (rng.next() - 0.5) * 0.16;
    const start = answers.length;
    for (let minute = 0; minute <= duration; minute += 0.5 + 2.5 * rng.next()) {
      const fade = scenario.point !== null && minute >= scenario.point ? scenario.drop : 0;
      const harder = scenario.harderAfter !== undefined && minute >= scenario.harderAfter ? 0.10 : 0;
      const probability = Math.max(0, Math.min(1, daily - fade - harder));
      answers.push({ at: day * 86_400_000 + Math.round(minute * 60_000), outcome: rng.next() < probability ? 1 : 0 });
    }
    // Keep short, uncounted sittings in the input too. Prefixes stop at counted ones.
    if (answers.length - start >= SESSION_RULES.minAnswers) ends.push(answers.length);
  }
  return { answers, ends };
}

function evaluateHistory(data: History, learner: number, overrides: Partial<SessionRules>): Result {
  const at = LOOKS.map((look) => {
    expect(isLook(look)).toBe(true);
    const verdict = readSessionShape(data.answers.slice(0, data.ends[look - 1]!), `${SEED}:${learner}:test`, overrides);
    expect(verdict.sittings).toBe(look);
    return verdict.status === 'fade' ? verdict : null;
  });
  return { at, first: at.find((readout) => readout !== null) ?? null };
}

const percent = (value: number): string => `${(100 * value).toFixed(1)}%`;
function mean(values: number[]): string {
  return values.length === 0 ? '-' : (values.reduce((total, value) => total + value, 0) / values.length).toFixed(1);
}

describe('session-shape threshold simulation', () => {
  it('compares bounded alternatives on common seeded histories', () => {
    const learners = 64;
    const shuffles = 1023;
    const scenarios = [CASES[0]!, CASES[3]!, CASES[4]!];
    const variants: { name: string; overrides: Partial<SessionRules> }[] = [
      { name: 'Selected', overrides: {} },
      { name: '3 answers/side', overrides: { minAnswersPerSide: 3 } },
      { name: '4 answers/side', overrides: { minAnswersPerSide: 4 } },
      { name: 'Minimum drop 0.15', overrides: { minDrop: 0.15 } },
      { name: 'Cuts 10/20/30', overrides: { cuts: [10, 20, 30] } },
      { name: 'Whole-sequence alpha 0.025', overrides: { alpha: 0.025 } },
    ];
    const inputs = scenarios.map((scenario) => Array.from({ length: learners }, (_, learner) => history(learner, scenario)));
    const rows: string[] = [];
    for (const variant of variants) {
      const results = inputs.map((cell) => cell.map((data, learner) => evaluateHistory(data, learner, { ...variant.overrides, shuffles })));
      const rates = results.flatMap((cell, i) => {
        const any = percent(cell.filter((result) => result.first !== null).length / learners);
        const by20 = percent(cell.filter((result) => result.at.slice(0, 2).some((readout) => readout !== null)).length / learners);
        return i === 0 ? [any] : [`${by20} / ${any}`];
      });
      rows.push(`| ${variant.name} | ${rates.join(' | ')} |`);
    }
    console.log(`Tuning: ${learners} learners/cell; ${shuffles} shuffles/test; any scheduled look through 80.`);
    console.log([
      '| Rules | No fade called fade by 80 | 0.20 after 15 detected by 20 / 80 | 0.20 after 25 detected by 20 / 80 |',
      '| --- | ---: | ---: | ---: |', ...rows,
    ].join('\n'));
  }, SIM_TIMEOUT);

  it('reports cumulative false alarms, detection, location and support at every scheduled look', () => {
    const rows: string[] = [];
    for (const scenario of CASES) {
      const results = Array.from({ length: LEARNERS }, (_, learner) => evaluateHistory(history(learner, scenario), learner, { shuffles: SHUFFLES }));
      const any = results.filter((result) => result.first !== null).length / LEARNERS;
      for (let i = 0; i < LOOKS.length; i++) {
        const found = results.flatMap((result) => result.at[i] ? [result.at[i]!] : []);
        const by = results.filter((result) => result.at.slice(0, i + 1).some((verdict) => verdict !== null)).length / LEARNERS;
        const errors = scenario.point === null ? [] : found.map((verdict) => Math.abs(verdict.fadeAfterMinutes - scenario.point!));
        rows.push(`| ${scenario.name} | ${LOOKS[i]} | ${percent(found.length / LEARNERS)} | ${percent(by)} | ${mean(errors)} | ${mean(found.map((verdict) => verdict.comparedSittings))} |`);
      }
      if (scenario.drop === 0 && scenario.harderAfter === undefined) expect(any, 'no-fade histories called fade at any look through 80').toBeLessThanOrEqual(0.05);
      if (scenario.drop === 0.20) expect(any, `detection for ${scenario.name}`).toBeGreaterThan(0.65);
    }
    console.log(`Seed: ${SEED}; ${LEARNERS} learners/case; ${SHUFFLES} shuffles/test; production=${SESSION_RULES.shuffles}.`);
    console.log([
      '| Case | Counted sittings | Fade at this look | Fade by any look so far | Mean absolute cut error (min) | Mean compared sittings (fade reports) |',
      '| --- | ---: | ---: | ---: | ---: | ---: |', ...rows,
    ].join('\n'));
  }, SIM_TIMEOUT);
});
