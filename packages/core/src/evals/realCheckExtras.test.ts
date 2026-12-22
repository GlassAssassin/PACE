import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { NoteReplyDto } from '../api';
import type { ExamBody } from '../exams/schema';
import type { ExamItem } from '../exams/performance';
import type { AnswerReceipt, GivenAnswer } from './realCheck';
import { chartPng, gapMapEvidence, imageBlockCount, noteReplyEvidence, noteWordingFinding, sittingAnswer, sittingAnswerEvidence, sittingGradingEvidence, sittingQuestions, sittingScoreNumbers } from './realCheckExtras';

describe('pictures made by the real check', () => {
  it('makes two distinct, readable RGB PNG charts with white paper and colored bars', () => {
    const pictures = [chartPng(0), chartPng(1)];
    expect(pictures[0]!.equals(pictures[1]!)).toBe(false);
    for (const png of pictures) {
      expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      expect(width).toBeGreaterThanOrEqual(300);
      expect(height).toBeGreaterThanOrEqual(220);
      expect([...png.subarray(24, 29)]).toEqual([8, 2, 0, 0, 0]);
      const chunks: string[] = [];
      const data: Buffer[] = [];
      for (let at = 8; at < png.length;) {
        const length = png.readUInt32BE(at);
        const kind = png.toString('ascii', at + 4, at + 8);
        chunks.push(kind);
        expect(png.readUInt32BE(at + length + 8)).toBe(crc32(png.subarray(at + 4, at + length + 8)));
        if (kind === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
        at += length + 12;
        expect(at).toBeLessThanOrEqual(png.length);
      }
      expect(chunks).toEqual(['IHDR', 'IDAT', 'IEND']);
      const pixels = inflateSync(Buffer.concat(data));
      const rowSize = width * 3 + 1;
      expect(pixels.length).toBe(height * rowSize);
      for (let row = 0; row < height; row++) expect(pixels[row * rowSize]).toBe(0);
      expect([...pixels.subarray(1, 4)]).toEqual([255, 255, 255]);
      const bar = 250 * rowSize + 1 + 100 * 3;
      expect([...pixels.subarray(bar, bar + 3)]).toEqual([55, 110, 180]);
    }
  });

  it('counts the saved image blocks without retaining any of their data', () => {
    expect(imageBlockCount({ images: [{ data: 'private bytes' }, { media_id: 'two' }] })).toBe(2);
    for (const request of [null, 'text', {}, { images: 'bad' }, { input: { images: [1, 2] } }]) expect(imageBlockCount(request)).toBe(0);
  });
});

describe('page and gap evidence', () => {
  it('separates refused wording from a call that never returned words', () => {
    const refused = { status: 'invalid_output' };
    expect(noteWordingFinding(false, [refused, refused, refused])).toContain('refused');
    expect(noteWordingFinding(false, [refused, refused, { status: 'timeout' }])).toContain('could not be reached');
    expect(noteWordingFinding(false, [])).toContain('give no reason');
    expect(noteWordingFinding(true, [{ status: 'ok' }])).toBeNull();
  });
  it('keeps the page reply when engine words were refused or never arrived', () => {
    const reply: NoteReplyDto = { at: 1, lines: ['Saved.', 'Measured.', 'Kept.', 'Your choice.', 'What settles it.'], engine: null };
    const page = { traits: [{ id: 'session_shape', title: 'Session length', note: { text: 'Short sessions.', at: 1, reply } }] };
    expect(noteReplyEvidence(page, 'session_shape')).toEqual({ trait: { id: 'session_shape', title: 'Session length' }, reply });
    expect(noteReplyEvidence(page, 'missing')).toEqual({ trait: null, reply: null });
    reply.engine = { read: 'Read.', yourSay: 'Your choice.' };
    expect(noteReplyEvidence(page, 'session_shape').reply?.engine).toEqual({ read: 'Read.', yourSay: 'Your choice.' });
  });

  it('distinguishes named gap concepts, their prerequisites and the concepts left aside', () => {
    const rows = [
      { nodeKey: 'a', title: 'Base', state: 'untouched', retired: null },
      { nodeKey: 'b', title: 'Method', state: 'untouched', retired: null },
      { nodeKey: 'c', title: 'Later', state: 'retired', retired: { reason: 'below_start' } },
      { nodeKey: 'd', title: 'Proved', state: 'retired', retired: { reason: 'skipped_with_proof' } },
    ];
    expect(gapMapEvidence(rows, ['a', 'b'], ['b'])).toEqual({ concepts: 4, setAside: 1, coversAssumed: ['b'], kept: [
      { key: 'a', title: 'Base', namedInCoversAssumed: false }, { key: 'b', title: 'Method', namedInCoversAssumed: true },
    ] });
    expect(gapMapEvidence([], [], [])).toEqual({ concepts: 0, setAside: 0, coversAssumed: [], kept: [] });
  });
});


describe('a level exam sitting in the real check', () => {
  const item = (id: string, type: string, answer: unknown, extra: object = {}) => ({ id, type, answer, ...extra }) as unknown as ExamItem;
  const solved = [{ item_id: 'own', my_answer_md: 'The solver answered this question.' }, { item_id: 'other', my_answer_md: 'An unrelated answer.' }];

  it('uses a typed key or a final key, but records a model answer separately from a key', () => {
    const short = item('typed', 'short_answer', { canonical: 'intercept' });
    expect(sittingAnswer(short, [short], [])).toMatchObject({ source: 'key', form: 'original', response: { type: 'short_answer', text: 'intercept' }, gradingCalls: 0 });
    const worked = item('calculation', 'worked_problem', { final_answer_md: '42' });
    // A worked problem's key is its final answer only. With the blind solver's working it is a fair answer; without, it says so.
    expect(sittingAnswer(worked, [worked], [])).toMatchObject({ source: 'final_answer_only', response: { type: 'worked_problem', text: '42', final: '42' }, gradingCalls: 2 });
    expect(sittingAnswer(worked, [worked], [{ item_id: worked.id, my_answer_md: 'Six times seven.' }])).toMatchObject({ source: 'key_with_working', response: { text: 'Six times seven.\n\nFinal answer: 42', final: '42' } });
    // A final answer too long for its box stays in the text, so the app does not refuse the answer.
    const long = { ...worked, answer: { final_answer_md: 'x'.repeat(201), check_md: 'Check it.' } } as unknown as typeof worked;
    expect(sittingAnswer(long, [long], []).response).toEqual({ type: 'worked_problem', text: 'x'.repeat(201) });
    for (const type of ['free_recall', 'free_response']) {
      const open = item('own', type, { model_answer_md: 'Its own model answer.' });
      expect(sittingAnswer(open, [open], solved)).toMatchObject({ source: 'model_answer', response: { type, text: 'Its own model answer.' }, gradingCalls: 2 });
      const empty = item('own', type, { model_answer_md: ' ' });
      expect(sittingAnswer(empty, [empty], solved)).toMatchObject({ source: 'blind_solver', response: { text: solved[0]!.my_answer_md } });
      expect(sittingAnswer(item('missing', type, {}), [], solved)).toMatchObject({ source: 'idk', response: null, gradingCalls: 0 });
    }
  });

  it('answers a sound question through its typed stand-in without counting an extra question', () => {
    const sound = item('sound', 'rhythm_tap', {}, { alternative_id: 'own' });
    const typed = item('own', 'free_recall', { model_answer_md: 'Two eighth notes fill one beat.' });
    const body = { components: [{ item_ids: ['sound'] }], exercises: [sound, typed] } as ExamBody;
    expect(sittingQuestions(body)).toEqual({ items: [sound], byType: { rhythm_tap: 1 } });
    expect(sittingAnswer(sound, body.exercises, solved)).toMatchObject({ slotId: 'sound', itemId: 'own', type: 'rhythm_tap', answerType: 'free_recall', chooseStandIn: true,
      form: 'typed_stand_in', source: 'model_answer', response: { type: 'free_recall', text: 'Two eighth notes fill one beat.' }, gradingCalls: 2 });
    expect(sittingAnswer(sound, [sound], solved)).toMatchObject({ source: 'idk', chooseStandIn: false, response: null, gradingCalls: 0 });
  });

  it('uses picture alternatives in words and never makes up sound, picture or stroke readings', () => {
    for (const type of ['draw_canvas', 'upload_critique']) {
      const picture = item('own', type, { model_answer_md: 'Three bars with labels.' }, { alternative: { prompt_md: 'Describe the chart.' } });
      const plan = sittingAnswer(picture, [picture], solved);
      expect(plan).toMatchObject({ source: 'model_answer', form: 'typed_stand_in', chooseStandIn: false, response: { type, text: 'Three bars with labels.' }, gradingCalls: 2 });
      expect(plan.response).toMatchObject(type === 'draw_canvas' ? { strokes: [] } : { image_id: null });
      const noAlternative = { ...picture, alternative: null } as ExamItem;
      expect(sittingAnswer(noAlternative, [noAlternative], solved)).toMatchObject({ source: 'idk', form: 'idk', response: null, gradingCalls: 0 });
      const noModel = { ...picture, answer: {} } as ExamItem;
      expect(sittingAnswer(noModel, [noModel], solved)).toMatchObject({ source: 'blind_solver', response: { text: solved[0]!.my_answer_md } });
    }
    for (const type of ['sing_pitch', 'rhythm_tap', 'play_along_mic', 'play_along_midi', 'speak_phrase', 'handwriting_stroke']) {
      const sensor = item('sensor', type, {}, { alternative_id: null });
      expect(sittingAnswer(sensor, [sensor], solved)).toMatchObject({ source: 'idk', response: null, gradingCalls: 0 });
    }
  });

  it('requires an exam receipt for each saved answer, with full grades for keys and models only', () => {
    const given: GivenAnswer[] = ['key', 'model_answer', 'blind_solver', 'idk'].map((source) => ({ itemId: source, attemptId: source, fromKey: source === 'key', needsReceipt: true }));
    const choices = given.map((a) => ({ ...sittingAnswer(item(a.itemId, 'short_answer', { canonical: 'yes' }), [], []), source: a.itemId as 'key' | 'model_answer' | 'blind_solver' | 'idk' }));
    const receipts: AnswerReceipt[] = given.map((a, i) => ({ id: 'receipt' + i, attemptId: a.attemptId!, kind: 'exam', grade: i === 1 ? 'partial' : 'recalled', graderIdentity: i ? 'model-id' : 'code:typed', ungradableReason: null }));
    const evidence = sittingAnswerEvidence(given, receipts, choices);
    expect(evidence).toMatchObject({ answersGiven: 4, fromKeyAnswers: 1, modelAnswerAnswers: 1, allHaveExamReceipts: true, ungradedCount: 0 });
    expect(evidence.graded.map((r) => [r.kind, r.gradedBy, r.fromKey, r.fullGrade])).toEqual([
      ['exam', 'code', true, true], ['exam', 'model', false, false], ['exam', 'model', false, null], ['exam', 'model', false, null],
    ]);
    receipts[1]!.grade = 'recalled';
    expect(sittingAnswerEvidence(given, receipts, choices).graded[1]!.fullGrade).toBe(true);
    receipts[1]!.grade = 'ungradable';
    receipts[1]!.ungradableReason = 'Could not be read.';
    expect(sittingAnswerEvidence(given, receipts, choices)).toMatchObject({ allHaveExamReceipts: true, ungradedCount: 1 });
    receipts[0]!.kind = 'review';
    expect(sittingAnswerEvidence(given, receipts, choices).allHaveExamReceipts).toBe(false);
    expect(sittingAnswerEvidence(given, receipts.slice(1), choices).allHaveExamReceipts).toBe(false);
    expect(sittingAnswerEvidence([{ ...given[0]!, attemptId: null }], [], choices).allHaveExamReceipts).toBe(false);
    expect(sittingAnswerEvidence([], [], []).allHaveExamReceipts).toBe(false);
    expect(sittingAnswerEvidence([{ ...given[1]!, error: 'Route failed after saving.' }], receipts, choices).allHaveExamReceipts).toBe(false);
  });

  it('counts dispatches by job, including repeats, rather than trusting the job counter', () => {
    const job = { id: 'grade', status: 'succeeded', error: null, reservedCalls: 2, usedCalls: 2 };
    const tasks = [{ id: 'answer', jobId: 'grade' }, { id: 'writer', jobId: 'write' }];
    const calls = [{ taskInstanceId: 'answer' }, { taskInstanceId: 'answer' }, { taskInstanceId: 'writer' }, { taskInstanceId: null }];
    expect(sittingGradingEvidence([job], tasks, calls)).toMatchObject({ gradingCalls: 2, withinReservation: true, gradingJobs: [{ actualCalls: 2, reservedCalls: 2, usedCalls: 2 }] });
    expect(sittingGradingEvidence([job], tasks, [...calls, { taskInstanceId: 'answer' }])).toMatchObject({ gradingCalls: 3, withinReservation: false });
    // A repair of a reply is one more call the app allows: it is counted and reported, and does not break the reservation.
    expect(sittingGradingEvidence([job], tasks, [...calls, { taskInstanceId: 'answer', attempt: 2 }])).toMatchObject({ gradingCalls: 3, repairCalls: 1, withinReservation: true, gradingJobs: [{ firstCalls: 2, repairCalls: 1 }] });
    expect(sittingGradingEvidence([{ ...job, reservedCalls: 0, usedCalls: 0 }], [], [])).toMatchObject({ gradingCalls: 0, withinReservation: true });
    expect(sittingGradingEvidence([], [], []).withinReservation).toBe(false);
  });

  it('records numeric scores in the serialized browser view, including zero, policy and nested parts', () => {
    const view = { policy: { minOverall: 0.8, minComponent: 0.65 }, result: { overall: 0, components: [{ score: 0.5, weight: 1, questions: 4, recalled: 2 }] } };
    expect(sittingScoreNumbers(view)).toEqual({ found: true, fields: [
      { path: '$.policy.minOverall', value: 0.8 }, { path: '$.policy.minComponent', value: 0.65 }, { path: '$.result.overall', value: 0 },
      { path: '$.result.components[0].score', value: 0.5 }, { path: '$.result.components[0].weight', value: 1 },
    ], text: [] });
    expect(sittingScoreNumbers({ result: { overall: null }, total: 4, answered: 4, clock: { allowedMinutes: 15 }, question: 'Question 2 of 4.' })).toEqual({ found: false, fields: [], text: [] });
    expect(sittingScoreNumbers({ line: '80% or 80 percent; 8 out of 10; score: 8; 4 of 8 points.' }).text.map((m) => m.value))
      .toEqual(['80%', '80 percent', '8 out of 10', 'score: 8', '4 of 8 points']);
    expect(sittingScoreNumbers(undefined).found).toBe(false);
    // What a question or an answer says is content, not a result.
    expect(sittingScoreNumbers({ result: { items: [{ prompt_md: 'What is 15% of 200?', yourAnswer: '30 out of 200', feedback: 'That is 4 of 8 points.' }] } }).text.map((m) => m.value)).toEqual(['4 of 8 points']);
  });
});
