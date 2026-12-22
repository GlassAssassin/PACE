import { describe, expect, it } from 'vitest';
import { gradeDeterministic } from '../grading/deterministic';
import type { LessonExercise } from '../code/schema';
import { answerEvidence, answerFromKey, wrongProbeAnswer, JOURNEYS, CallCounter, redact, renderRealCheck, serializeRealCheck, whatToFix, type CheckCall, type CheckJourney, type RealCheckRun } from './realCheck';

const call = (patch: Partial<CheckCall> = {}): CheckCall => ({
  id: 'c1', order: 1, taskId: 'lesson.build', instanceId: 't1', jobKind: 'lesson.generate', mode: null,
  attempt: 1, status: 'ok', promptVersion: 'hash', model: 'mock', durationMs: 250,
  usage: { inputTokens: 30, outputTokens: 40 }, problems: [], problemSource: null, repairCauses: [], ...patch,
});
const journey = (patch: Partial<CheckJourney> = {}): CheckJourney => ({
  journey: 'widgets', subject: 'Interactive algebra', status: 'passed', startedAt: 'start', finishedAt: 'finish',
  reached: 'first lesson published', error: null, notes: [], calls: [call()],
  tasks: [{ id: 't1', taskId: 'lesson.build', mode: null, jobKind: 'lesson.generate', status: 'succeeded', attempts: 1, errors: [], callIds: ['c1'] }],
  state: { jobs: [] }, features: { widgets: ['parameter_slider'] }, published: [{ id: 'v1' }], refused: [], ...patch,
});
const run = (j = journey()): RealCheckRun => ({
  notice: 'Demo mode: no AI was called. This tests the harness only.', schemaVersion: 1, engine: 'mock',
  startedAt: 'start', finishedAt: 'finish', options: { only: ['widgets'], stop: false, maxCalls: 60 },
  dispatches: j.calls.length, limitReached: false, journeys: [j],
});

describe('real-check call gate', () => {
  it('allows the exact limit and refuses every further attempt, including repairs', () => {
    const c = new CallCounter(3);
    expect([c.acquire().ok, c.acquire().ok, c.acquire().ok, c.acquire().ok, c.acquire().ok]).toEqual([true, true, true, false, false]);
    expect(c.used).toBe(3);
    expect(c.refused).toBe(2);
    expect(c.reason).toContain('next call was not sent');
  });
  it('shares a cap across journeys and concurrent callers without overshoot', async () => {
    const c = new CallCounter(7);
    const sent = await Promise.all(Array.from({ length: 40 }, async () => c.acquire().ok));
    expect(sent.filter(Boolean)).toHaveLength(7);
    expect(c.used).toBe(7);
  });
  it('supports zero-call checks and rejects invalid caps', () => {
    expect(new CallCounter(0).acquire().ok).toBe(false);
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => new CallCounter(value)).toThrow();
  });
});

describe('What to fix', () => {
  it('groups by task, mode and kind, frequent first, retaining exact problems', () => {
    const widget = 'segments.2.widget.params.sliders.0: min must be below max';
    const rubric = 'exercises.0.rubric: criterion missing';
    const groups = whatToFix([
      call({ status: 'invalid_output', problems: [widget, rubric] }),
      call({ id: 'c2', order: 2, status: 'invalid_output', attempt: 2, problems: [widget], repairCauses: [widget, rubric] }),
      call({ id: 'c3', order: 3, taskId: 'content.verify', mode: 'review', status: 'invalid_output', problems: ['patches: unknown reference'] }),
      call({ id: 'c4', order: 4, repairCauses: [widget] }),
      call({ id: 'c5', order: 5, status: 'adapter_error', problems: ['process failed'] }),
    ]);
    expect(groups[0]).toEqual({ task: 'lesson.build', kind: 'widget', count: 2, problems: [{ message: widget, count: 2 }] });
    expect(groups.map((g) => [g.task, g.kind, g.count])).toEqual([
      ['lesson.build', 'widget', 2], ['content.verify (review)', 'reference', 1], ['lesson.build', 'rubric', 1],
    ]);
  });
  it('includes sandbox and verifier refusals alongside call validation', () => {
    const findings = [
      { taskId: 'lesson.build', mode: 'sandbox', problems: ['The reference solution fails a sandbox test.'] },
      { taskId: 'content.verify', mode: 'review', problems: ['The reviewer asked to regenerate.'] },
    ];
    expect(whatToFix([], findings).map((g) => [g.task, g.kind])).toEqual([
      ['content.verify (review)', 'verification'], ['lesson.build (sandbox)', 'code'],
    ]);
    const r = run(journey({ findings }));
    expect(renderRealCheck(r)).toContain('lesson.build (sandbox) / code: 1');
    expect(JSON.parse(serializeRealCheck(r)).whatToFix).toHaveLength(2);
  });
  it('keeps solve and review separate, and does not invent failures', () => {
    const groups = whatToFix(['solve', 'review'].map((mode) => call({ taskId: 'content.verify', mode, status: 'invalid_output', problems: ['Invalid input'] })));
    expect(groups).toHaveLength(2);
    expect(whatToFix([call()])).toEqual([]);
  });
});

describe('real-check report', () => {
  it('puts the no-AI declaration on the first line of Markdown and valid JSON', () => {
    const r = run();
    expect(renderRealCheck(r).split('\n')[0]).toContain('no AI was called');
    const encoded = serializeRealCheck(r);
    expect(encoded.split('\n')[0]).toContain('no AI was called');
    expect(JSON.parse(encoded)).toEqual({ ...r, whatToFix: [] });
  });
  it('renders attempts, exact repair causes, timings, tokens, publication and refusal evidence', () => {
    const problem = 'params.sliders.0: min must be below max';
    const r = run(journey({ calls: [
      call({ status: 'invalid_output', problems: [problem], problemSource: 'repair input' }),
      call({ id: 'c2', order: 2, attempt: 2, repairCauses: [problem], durationMs: null, usage: null }),
    ], refused: [{ version: 'bad', reason: problem }] }));
    const md = renderRealCheck(r);
    for (const text of ['What to fix', problem, 'Repair requested because', '0.250', '30', '40', 'Published', 'Refused and why', 'State at exit']) expect(md).toContain(text);
    expect(md).toContain('| 2 | lesson.build / - | 2 | ok | - | - | - |');
  });
  it('shows honest paused and not-run endings', () => {
    const md = renderRealCheck(run(journey({ status: 'failed', reached: 'outline', error: 'Rate-limit pause', published: [], state: { status: 'paused' } })));
    expect(md).toContain('widgets: failed');
    expect(md).toContain('Reached: outline');
    expect(md).toContain('Rate-limit pause');
    expect(md).toContain('Finished journeys: 0/1');
    expect(renderRealCheck(run(journey({ status: 'not_run', reached: 'setup' })))).toContain('widgets: not_run');
  });
  it('redacts tokens wherever they occur in either report, including nested errors', () => {
    const secret = '0123456789abcdef-session-secret';
    const r = run(journey({ error: secret, features: { nested: [secret] }, calls: [call({ problems: [secret] })] }));
    expect(renderRealCheck(r, [secret])).not.toContain(secret);
    expect(serializeRealCheck(r, [secret])).not.toContain(secret);
    expect(JSON.parse(serializeRealCheck(r, [secret])).journeys[0].features.nested).toEqual(['[REDACTED]']);
    expect(redact(secret + secret, ['', secret])).toBe('[REDACTED][REDACTED]');
  });
});


describe('scripted answers', () => {
  // Keys deliberately differ from the Demo lesson, so the harness cannot rely on Demo wording.
  const item = (type: string, answer: unknown, extra: object = {}) => ({ id: 'question', type, answer, accept: [], ...extra }) as unknown as LessonExercise;
  it("uses each open question's own model or final answer", () => {
    for (const type of ['free_recall', 'free_response']) {
      expect(answerFromKey(item(type, { model_answer_md: 'A Python dictionary maps each key to a value.' })))
        .toEqual({ type, text: 'A Python dictionary maps each key to a value.' });
    }
    expect(answerFromKey(item('worked_problem', { final_answer_md: '42', check_md: 'Multiply to check.' })))
      .toEqual({ type: 'worked_problem', text: '42', final: '42' });
  });
  it('uses closed keys without assuming option order or Demo answers', () => {
    expect(answerFromKey(item('mcq', { option_ids: ['last'] }))).toEqual({ type: 'mcq', option_ids: ['last'] });
    expect(answerFromKey(item('multi_select', { option_ids: ['b', 'd'] }))).toEqual({ type: 'multi_select', option_ids: ['b', 'd'] });
    expect(answerFromKey(item('short_answer', { canonical: 'dictionary' }))).toEqual({ type: 'short_answer', text: 'dictionary' });
    expect(answerFromKey(item('cloze', { blanks: [{ id: 'gap', accept: ['mapping', 'map'] }] })))
      .toEqual({ type: 'cloze', blanks: [{ id: 'gap', text: 'mapping' }] });
    expect(answerFromKey(item('ordering', { order: ['c', 'a', 'b'] }))).toEqual({ type: 'ordering', order: ['c', 'a', 'b'] });
    expect(answerFromKey(item('matching', { pairs: [{ left: 'a', right: 'c' }] })))
      .toEqual({ type: 'matching', pairs: [{ left: 'a', right: 'c' }] });
    expect(answerFromKey(item('code', {}))).toBeNull();
  });
  it('makes first misses that code rejects, including accepted spelling and punctuation variants', () => {
    const mcq = item('mcq', { option_ids: ['b'] }, { options: [{ id: 'b' }, { id: 'other' }], distractor_feedback: [] });
    expect(wrongProbeAnswer(mcq)).toEqual({ type: 'mcq', option_ids: ['other'] });
    const short = item('short_answer', { canonical: 'I do not know this yet!' }, { accept: ['I do not know this yet xxxxxxxx', 'i do not know this yet xxxxxxxxxxxxxxxx'] });
    const wrong = wrongProbeAnswer(short);
    expect(wrong.type).toBe('short_answer');
    expect(gradeDeterministic(short as Extract<LessonExercise, { type: 'short_answer' }>, wrong as { type: 'short_answer'; text: string }).correct).toBe(false);
    expect(() => wrongProbeAnswer(item('free_recall', { model_answer_md: 'A model answer.' }))).toThrow('kind of problem');
  });
  it('registers the answers journey and retains all evidence in both report formats', () => {
    expect(JOURNEYS).toContain('answers');
    const evidence = { lesson: { answersGiven: 2, graded: [{ kind: 'encode', grade: 'partial', graderIdentity: 'mock:model', fullGrade: false }] }, probe: { outcomes: { a: 1, b: 1 }, counted: true } };
    const r = run(journey({ journey: 'answers', features: { answers: evidence }, notes: ['The clock moved four days.'] }));
    expect(JSON.parse(serializeRealCheck(r)).journeys[0].features.answers).toEqual(evidence);
    expect(renderRealCheck(r)).toContain('"fullGrade": false');
    expect(renderRealCheck(r)).toContain('The clock moved four days.');
  });
  it('records receipts, full grades, practice feedback and exact grading failures separately', () => {
    const evidence = answerEvidence([
      { itemId: 'practice', attemptId: 'p', fromKey: false, needsReceipt: false },
      { itemId: 'closed', attemptId: 'c', fromKey: true, needsReceipt: true },
      { itemId: 'open', attemptId: 'o', fromKey: true, needsReceipt: true },
      { itemId: 'project', attemptId: 'e', fromKey: false, needsReceipt: true },
      { itemId: 'failed', attemptId: 'f', fromKey: true, needsReceipt: true, error: 'Grading did not finish. Your answer is saved.' },
      { itemId: 'unreadable', attemptId: 'u', fromKey: true, needsReceipt: true },
      { itemId: 'missing', attemptId: 'm', fromKey: true, needsReceipt: true },
    ], [
      { id: 'r1', attemptId: 'c', kind: 'pretest', grade: 'recalled', graderIdentity: 'code', ungradableReason: null },
      { id: 'r2', attemptId: 'o', kind: 'encode', grade: 'partial', graderIdentity: 'mock:model', ungradableReason: null },
      { id: 'r3', attemptId: 'e', kind: 'exam', grade: 'lapsed', graderIdentity: 'mock:model', ungradableReason: null },
      { id: 'r4', attemptId: 'u', kind: 'probe', grade: 'ungradable', graderIdentity: 'mock:model', ungradableReason: 'The answer could not be read.' },
    ]);
    expect(evidence).toMatchObject({ answersGiven: 7, fromKeyAnswers: 5, practiceAnswers: 1, ungradedCount: 3 });
    // A step that expects one kind of receipt takes a receipt of another kind as no evidence.
    const mixed = answerEvidence([
      { itemId: 'first', attemptId: 'a', fromKey: true, needsReceipt: true },
      { itemId: 'second', attemptId: 'b', fromKey: true, needsReceipt: true },
    ], [
      { id: 'r1', attemptId: 'a', kind: 'encode', grade: 'recalled', graderIdentity: 'code', ungradableReason: null },
      { id: 'r2', attemptId: 'b', kind: 'review', grade: 'recalled', graderIdentity: 'code', ungradableReason: null },
    ], ['encode']);
    expect(mixed.ungradedCount).toBe(1);
    expect(mixed.ungraded[0]).toMatchObject({ itemId: 'second', reason: 'The receipt for this answer is of kind review, and this step expects encode.' });
    expect(answerEvidence([{ itemId: 'first', attemptId: 'a', fromKey: true, needsReceipt: true }], [{ id: 'r1', attemptId: 'a', kind: 'encode', grade: 'recalled', graderIdentity: 'code', ungradableReason: null }], ['encode', 'relearn']).ungradedCount).toBe(0);
    expect(evidence.graded.map((x) => [x.kind, x.gradedBy, x.fullGrade])).toEqual([
      ['pretest', 'code', true], ['encode', 'model', false], ['exam', 'model', null], ['probe', 'model', false],
    ]);
    expect(evidence.ungraded.map((x) => x.reason)).toEqual([
      'Grading did not finish. Your answer is saved.', 'The answer could not be read.', 'The app wrote no receipt for this answer.',
    ]);
  });
});
