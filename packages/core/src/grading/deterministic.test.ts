import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Exercise, ExerciseOfType, ExerciseResponse } from '../content/exercise';
import { exerciseSchema, responseSchema } from '../content/exercise';
import { gradeDeterministic, gradeNumeric, GradingError, type ClosedType } from './deterministic';

const shared: Omit<Exercise, 'type' | 'answer'> = {
  id: 'e1', node_id: 'n1', difficulty: 5, prompt_md: 'Answer this.', assets: [],
  accept: [], rubric: [], hints: [], explanation_md: '', distractor_feedback: [],
  misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1,
};

function exercise<T extends Exercise['type']>(
  fields: { type: T } & Omit<ExerciseOfType<T>, keyof typeof shared> & Partial<typeof shared>,
): ExerciseOfType<T> {
  return { ...shared, ...fields } as ExerciseOfType<T>;
}

const choices = ['a', 'b', 'c', 'd'].map((id) => ({ id, text_md: id }));
const feedback = ['a', 'b', 'c', 'd'].map((id) => ({ option_id: id, feedback_md: `Why ${id}`, misconception_tag: `tag_${id}` }));
const short = exercise({ type: 'short_answer', answer: { canonical: 'planet' }, accept: ['world'] });
const mcq = exercise({ type: 'mcq', options: choices, answer: { option_ids: ['b'] }, distractor_feedback: feedback });
const multi = exercise({ type: 'multi_select', options: choices, answer: { option_ids: ['a', 'c'] }, distractor_feedback: feedback });
const cloze = exercise({ type: 'cloze', answer: { blanks: [
  { id: 'b1', accept: ['résumé'] }, { id: 'b2', accept: ['planet', 'world'] }, { id: 'b3', accept: ['3/4'] },
] } });
const ordering = exercise({ type: 'ordering', items: choices, answer: { order: ['a', 'b', 'c', 'd'] } });
const matching = exercise({ type: 'matching', left: choices.slice(0, 2), right: choices.slice(2), answer: { pairs: [
  { left: 'a', right: 'd' }, { left: 'b', right: 'c' },
] } });
const exercises = [short, mcq, multi, cloze, ordering, matching];

function keyResponse(item: Exercise): ExerciseResponse {
  switch (item.type) {
    case 'short_answer': return { type: item.type, text: item.answer.canonical };
    case 'mcq':
    case 'multi_select': return { type: item.type, option_ids: [...item.answer.option_ids] };
    case 'cloze': return { type: item.type, blanks: item.answer.blanks.map((blank) => ({ id: blank.id, text: blank.accept[0]! })) };
    case 'ordering': return { type: item.type, order: [...item.answer.order] };
    case 'matching': return { type: item.type, pairs: item.answer.pairs.map((pair) => ({ ...pair })) };
    default: return { type: item.type, text: '' };
  }
}

describe('short_answer', () => {
  it('grades the canonical answer and additional accepted answers as one part', () => {
    expect(gradeDeterministic(short, { type: 'short_answer', text: ' WORLD! ' })).toEqual({
      score: 1, correct: true, parts: [{ id: 'answer', correct: true, match: 'exact' }],
      textMatch: 'exact', feedback: [], blank: false,
    });
    expect(gradeDeterministic(short, { type: 'short_answer', text: 'wrong' }).score).toBe(0);
  });

  it('compares single numbers through the shared numeric helpers', () => {
    const numeric = exercise({ type: 'short_answer', answer: { canonical: '0.75' } });
    expect(gradeDeterministic(numeric, { type: 'short_answer', text: '3/4' }).textMatch).toBe('exact');
  });

  it.each(['right', 'wrong'] as const)('treats accents as %s and preserves match quality', (accents) => {
    const item = exercise({ type: 'short_answer', answer: { canonical: 'está' } });
    const grade = gradeDeterministic(item, { type: 'short_answer', text: 'esta' }, { accents });
    expect(grade.correct).toBe(accents === 'right');
    expect(grade.score).toBe(accents === 'right' ? 1 : 0);
    expect(grade.textMatch).toBe('accent');
  });

  it.each(['right', 'wrong'] as const)('treats typos as %s', (typos) => {
    const grade = gradeDeterministic(short, { type: 'short_answer', text: 'plnaet' }, { typos });
    expect(grade.parts).toEqual([{ id: 'answer', correct: typos === 'right', match: 'typo' }]);
  });

  it('accepts accents and typos by default', () => {
    expect(gradeDeterministic(short, { type: 'short_answer', text: 'plnaet' }).correct).toBe(true);
    expect(gradeDeterministic(exercise({ type: 'short_answer', answer: { canonical: 'está' } }),
      { type: 'short_answer', text: 'esta' }).correct).toBe(true);
  });
});

describe('cloze', () => {
  it('uses each blank accept list, preserves key order, ignores unknown ids and marks omitted blanks wrong', () => {
    const grade = gradeDeterministic(cloze, { type: 'cloze', blanks: [
      { id: 'b2', text: 'world' }, { id: 'unknown', text: '3/4' }, { id: 'b1', text: 'resume' },
    ] });
    expect(grade.parts).toEqual([
      { id: 'b1', correct: true, match: 'accent' },
      { id: 'b2', correct: true, match: 'exact' },
      { id: 'b3', correct: false, match: 'none' },
    ]);
    expect(grade.score).toBe(2 / 3);
    expect(grade.correct).toBe(false);
    expect(grade.textMatch).toBe('accent');
    expect(grade.feedback).toEqual([]);
  });

  it('reports the weakest right match and excludes rejected matches', () => {
    const response = { type: 'cloze', blanks: [
      { id: 'b1', text: 'resume' }, { id: 'b2', text: 'plnaet' }, { id: 'b3', text: '0.75' },
    ] } as const;
    const given = { ...response, blanks: [...response.blanks] };
    expect(gradeDeterministic(cloze, given).textMatch).toBe('typo');
    expect(gradeDeterministic(cloze, given, { typos: 'wrong' }).textMatch).toBe('accent');
    const strict = gradeDeterministic(cloze, given, { typos: 'wrong', accents: 'wrong' });
    expect(strict.textMatch).toBe('exact');
    expect(strict.score).toBe(1 / 3);
    expect(gradeDeterministic(cloze, { type: 'cloze', blanks: [] }).textMatch).toBe('none');
  });

  it('uses the first response for a repeated blank id', () => {
    const grade = gradeDeterministic(cloze, { type: 'cloze', blanks: [
      { id: 'b1', text: 'wrong' }, { id: 'b1', text: 'résumé' },
    ] });
    expect(grade.score).toBe(0);
  });
});

describe('mcq', () => {
  it('grades a single choice and gives feedback only for a picked distractor', () => {
    expect(gradeDeterministic(mcq, { type: 'mcq', option_ids: ['b'] })).toEqual({
      score: 1, correct: true, parts: [{ id: 'choice', correct: true }], feedback: [], blank: false,
    });
    const wrong = gradeDeterministic(mcq, { type: 'mcq', option_ids: ['d'] });
    expect(wrong.score).toBe(0);
    expect(wrong.feedback).toEqual([feedback[3]]);
    expect(wrong.textMatch).toBeUndefined();
  });

  it.each([{ option_ids: [] }, { option_ids: ['unknown'] }])('rejects missing or unknown picks %j', ({ option_ids }) => {
    expect(gradeDeterministic(mcq, { type: 'mcq', option_ids }).correct).toBe(false);
  });
});

describe('multi_select', () => {
  it('has one correctness part per option in option order', () => {
    const grade = gradeDeterministic(multi, { type: 'multi_select', option_ids: ['a'] });
    expect(grade.parts).toEqual([
      { id: 'a', correct: true }, { id: 'b', correct: true },
      { id: 'c', correct: false }, { id: 'd', correct: true },
    ]);
    expect(grade.score).toBe(0.5);
    expect(grade.correct).toBe(false);
  });

  it('subtracts wrong picks, clamps at zero and returns feedback in unique pick order', () => {
    const grade = gradeDeterministic(multi, { type: 'multi_select', option_ids: ['d', 'a', 'b', 'd'] });
    expect(grade.score).toBe(0);
    expect(grade.feedback).toEqual([feedback[3], feedback[1]]);
    expect(gradeDeterministic(multi, { type: 'multi_select', option_ids: ['a', 'c', 'd'] }).score).toBe(0.5);
  });

  it('ignores duplicates and unknown ids when comparing picked and key sets', () => {
    const grade = gradeDeterministic(multi, { type: 'multi_select', option_ids: ['unknown', 'c', 'a', 'a'] });
    expect(grade.correct).toBe(true);
    expect(grade.score).toBe(1);
    expect(grade.feedback).toEqual([]);
    expect(grade.textMatch).toBeUndefined();
    expect(gradeDeterministic(multi, { type: 'multi_select', option_ids: [] }).score).toBe(0);
  });
});

describe('ordering', () => {
  it('reports positional parts but scores the longest common subsequence', () => {
    const grade = gradeDeterministic(ordering, { type: 'ordering', order: ['b', 'a', 'c', 'd'] });
    expect(grade.parts).toEqual([
      { id: 'a', correct: false }, { id: 'b', correct: false },
      { id: 'c', correct: true }, { id: 'd', correct: true },
    ]);
    expect(grade.score).toBe(3 / 4);
    expect(grade.correct).toBe(false);
    expect(grade.feedback).toEqual([]);
    expect(grade.textMatch).toBeUndefined();
  });

  it('drops unknown and duplicate ids before comparing the sequence', () => {
    const grade = gradeDeterministic(ordering, { type: 'ordering', order: ['unknown', 'a', 'a', 'b', 'c', 'd'] });
    expect(grade.correct).toBe(true);
    expect(grade.score).toBe(1);
    expect(gradeDeterministic(ordering, { type: 'ordering', order: ['a', 'c'] }).score).toBe(0.5);
    expect(gradeDeterministic(ordering, { type: 'ordering', order: [] }).score).toBe(0);
  });

  it('reserves full credit for the whole key when a known extra item is present', () => {
    const item = { ...ordering, items: [...choices, { id: 'extra', text_md: 'Extra' }] };
    const grade = gradeDeterministic(item, { type: 'ordering', order: ['a', 'b', 'c', 'd', 'extra'] });
    expect(grade.correct).toBe(false);
    expect(grade.score).toBeLessThan(1);
  });
});

describe('matching', () => {
  it('reports one part per left id in key order, scoring right pairs', () => {
    const grade = gradeDeterministic(matching, { type: 'matching', pairs: [
      { left: 'b', right: 'd' }, { left: 'a', right: 'd' }, { left: 'unknown', right: 'c' },
    ] });
    expect(grade.parts).toEqual([{ id: 'a', correct: true }, { id: 'b', correct: false }]);
    expect(grade.score).toBe(0.5);
    expect(grade.correct).toBe(false);
    expect(grade.feedback).toEqual([]);
    expect(grade.textMatch).toBeUndefined();
  });

  it('counts only the first pairing for each left id and rejects missing or unknown right ids', () => {
    const grade = gradeDeterministic(matching, { type: 'matching', pairs: [
      { left: 'a', right: 'unknown' }, { left: 'a', right: 'd' },
    ] });
    expect(grade.parts.every((part) => !part.correct)).toBe(true);
    expect(grade.score).toBe(0);
    expect(gradeDeterministic(matching, { type: 'matching', pairs: [
      { left: 'a', right: 'd' }, { left: 'a', right: 'c' }, { left: 'b', right: 'c' },
    ] }).correct).toBe(true);
  });
});

describe('blank responses and errors', () => {
  it.each([
    [short, { type: 'short_answer', text: ' \n\t' }],
    [cloze, { type: 'cloze', blanks: [] }],
    [cloze, { type: 'cloze', blanks: [{ id: 'b1', text: '  ' }] }],
    [mcq, { type: 'mcq', option_ids: [] }],
    [multi, { type: 'multi_select', option_ids: [] }],
    [ordering, { type: 'ordering', order: [] }],
    [matching, { type: 'matching', pairs: [] }],
  ] satisfies [Exercise, ExerciseResponse][])('marks an empty $0.type response blank', (item, response) => {
    const grade = gradeDeterministic(item, response);
    expect(grade.blank).toBe(true);
    expect(grade.correct).toBe(false);
    expect(grade.score).toBe(0);
  });

  it('treats submitted text and unknown picks as nonblank even when they earn no credit', () => {
    expect(gradeDeterministic(short, { type: 'short_answer', text: '!!!' }).blank).toBe(false);
    expect(gradeDeterministic(cloze, { type: 'cloze', blanks: [{ id: 'unknown', text: 'yes' }] }).blank).toBe(false);
    expect(gradeDeterministic(multi, { type: 'multi_select', option_ids: ['unknown'] }).blank).toBe(false);
    expect(gradeDeterministic(ordering, { type: 'ordering', order: ['unknown'] }).blank).toBe(false);
  });

  it('throws GradingError for mismatched response types', () => {
    expect(() => gradeDeterministic(short, { type: 'mcq', option_ids: [] })).toThrow(GradingError);
  });

  it.each(['free_recall', 'free_response', 'worked_problem'] as const)('rejects the open type %s', (type) => {
    const item = type === 'worked_problem'
      ? exercise({ type, answer: { final_answer_md: 'Answer', check_md: '' } })
      : exercise({ type, answer: { model_answer_md: 'Answer' } });
    expect(() => gradeDeterministic(item, { type, text: '' })).toThrow(GradingError);
  });
});

describe('gradeNumeric', () => {
  it('returns the parsed value and applies the shared default and supplied tolerances', () => {
    expect(gradeNumeric('3/4', 0.75)).toEqual({ parsed: 0.75, correct: true });
    expect(gradeNumeric('$5.50', 5.5)).toEqual({ parsed: 5.5, correct: true });
    expect(gradeNumeric('25%', 0.25).correct).toBe(true);
    expect(gradeNumeric('1000000.4', 1000000).correct).toBe(true);
    expect(gradeNumeric('1.01', 1).correct).toBe(false);
    expect(gradeNumeric('1.01', 1, 0.02).correct).toBe(true);
    expect(gradeNumeric('1.0000001', 1, 0).correct).toBe(false);
    expect(gradeNumeric('3 apples', 3)).toEqual({ parsed: null, correct: false });
    expect(gradeNumeric('', 0)).toEqual({ parsed: null, correct: false });
  });
});

describe('properties', () => {
  const id = fc.oneof(
    fc.constantFrom('a', 'b', 'c', 'd', 'b1', 'b2', 'b3', 'unknown', 'constructor', 'toString'),
    fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/),
  );
  const ids = fc.array(id, { maxLength: 10 });
  const text = fc.oneof(fc.string({ maxLength: 600 }), fc.constantFrom('', '  ', 'résumé', 'resume', 'plnaet', '3/4'));
  const responses: Record<ClosedType, fc.Arbitrary<ExerciseResponse>> = {
    short_answer: fc.record({ type: fc.constant('short_answer'), text }),
    mcq: fc.record({ type: fc.constant('mcq'), option_ids: fc.array(id, { maxLength: 1 }) }),
    multi_select: fc.record({ type: fc.constant('multi_select'), option_ids: ids }),
    cloze: fc.record({ type: fc.constant('cloze'), blanks: fc.array(fc.record({ id, text }), { maxLength: 12 }) }),
    ordering: fc.record({ type: fc.constant('ordering'), order: ids }),
    matching: fc.record({ type: fc.constant('matching'), pairs: fc.array(fc.record({ left: id, right: id }), { maxLength: 10 }) }),
  };
  const keyExercises: Record<ClosedType, fc.Arbitrary<Exercise>> = {
    short_answer: fc.string({ maxLength: 200 }).map((suffix) => ({ ...short, answer: { canonical: `Answer ${suffix}` } })),
    mcq: fc.constantFrom('a', 'b', 'c', 'd').map((id) => ({ ...mcq, answer: { option_ids: [id] } })),
    multi_select: fc.shuffledSubarray(['a', 'b', 'c', 'd'], { minLength: 1 })
      .map((option_ids) => ({ ...multi, answer: { option_ids } })),
    cloze: fc.array(fc.constantFrom('résumé', 'planet', '3/4'), { minLength: 1, maxLength: 12 })
      .map((answers) => ({ ...cloze, answer: { blanks: answers.map((text, i) => ({ id: `b${i + 1}`, accept: [text] })) } })),
    ordering: fc.shuffledSubarray(['a', 'b', 'c', 'd'], { minLength: 4, maxLength: 4 })
      .map((order) => ({ ...ordering, answer: { order } })),
    matching: fc.shuffledSubarray(['c', 'd'], { minLength: 2, maxLength: 2 })
      .map((rights) => ({ ...matching, answer: { pairs: ['a', 'b'].map((left, i) => ({ left, right: rights[i]! })) } })),
  };

  it.each(exercises)('the $type key always earns full credit, including with strict text options', (item) => {
    fc.assert(fc.property(keyExercises[item.type], (key) => {
      exerciseSchema.parse(key);
      const grade = gradeDeterministic(key, keyResponse(key), { accents: 'wrong', typos: 'wrong' });
      expect(grade.correct).toBe(true);
      expect(grade.score).toBe(1);
    }));
  });

  it.each(exercises)('never throws for arbitrary well-typed $type responses and keeps scores in range', (item) => {
    fc.assert(fc.property(responses[item.type], fc.boolean(), fc.boolean(), (response, accents, typos) => {
      responseSchema.parse(response);
      const before = JSON.stringify({ item, response });
      const grade = gradeDeterministic(item, response, {
        accents: accents ? 'right' : 'wrong', typos: typos ? 'right' : 'wrong',
      });
      expect(Number.isFinite(grade.score)).toBe(true);
      expect(grade.score).toBeGreaterThanOrEqual(0);
      expect(grade.score).toBeLessThanOrEqual(1);
      if (grade.correct) expect(grade.score).toBe(1);
      expect(JSON.stringify({ item, response })).toBe(before);
    }), { numRuns: 200 });
  });
});
