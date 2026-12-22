// Sound-input and picture questions in a level exam: what an exam may hold, what the code checks
// refuse, the ways through without a sensor, and what the pass rule makes of each of them.
import { describe, expect, it } from 'vitest';
import type { ExamPolicyJson } from '@pace/db';
import { fakeAudioResponse } from '../audio/fake';
import { judgeAudio } from '../audio/grade';
import type { DeviceSummary } from '../audio/capabilities';
import type { AudioExercise } from '../audio/schema';
import { PARABOLA_SVG } from '../media/catalog';
import type { DrawExercise, UploadExercise } from '../media/schema';
import { checkExamBuild, examToolResults, type ExamCheckContext } from './checks';
import {
  askedItem,
  blankExamResponse,
  coursePerformance,
  draftHoldsAnswer,
  EXAM_CAPABILITY,
  examAnswerForm,
  examAnswerRefusal,
  examGraderCalls,
  examItemSchema,
  examStandIns,
  offeredPerformance,
  soundNotMeasured,
  standInOf,
  type ExamItem,
} from './performance';
import { examPolicy, scoreExam, type ScoredItem } from './policy';
import { examBodyOf, examBuildOutput, levelExamSchema, type ExamBuildOutput } from './schema';
import { examTimeAllowed } from './timing';

const shared = (id: string, nodeId: string, minutes = 2) => ({
  id,
  node_id: nodeId,
  difficulty: 6,
  assets: [],
  accept: [],
  hints: [],
  explanation_md: `Explained ${id}.`,
  distractor_feedback: [],
  misconception_tags: [],
  solicit_explanation: false,
  sources: [],
  est_minutes: minutes,
});
const RUBRIC = [
  { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
  { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
];
const rhythm: AudioExercise = { ...shared('x1', 'n1'), type: 'rhythm_tap', prompt_md: 'Tap this rhythm with the count.', rubric: [], alternative_id: 'x1w', answer: { pattern: ['q', 'e', 'e', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } };
const standIn: ExamItem = { ...shared('x1w', 'n1', 3), type: 'free_recall', prompt_md: 'In writing: how do two eighth notes fit against one beat?', answer: { model_answer_md: 'Two eighth notes fill one beat.' }, rubric: RUBRIC };
const typed: ExamItem = { ...shared('x2', 'n2', 1), type: 'short_answer', prompt_md: 'Type the missing word.', answer: { canonical: 'Personalized' }, rubric: [] };
const mark: DrawExercise = {
  ...shared('x3', 'n3'),
  type: 'draw_canvas',
  prompt_md: 'Mark the lowest point of the curve.',
  canvas: { height: 600, background_svg: PARABOLA_SVG, background_alt: 'A U-shaped curve on a pair of axes.' },
  answer: { kind: 'mark', targets: [{ id: 't1', label: 'the lowest point', shape: { kind: 'circle', cx: 500, cy: 450, r: 45 } }], model_answer_md: 'The bottom of the U.' },
  rubric: [{ id: 'c1', criterion: 'Names the turning point as the lowest point', points: 1, core: true }],
  alternative: { prompt_md: 'In words: where is the lowest point, and how can you tell?' },
};
const upload: UploadExercise = {
  ...shared('x4', 'n4', 5),
  type: 'upload_critique',
  prompt_md: 'Draw a bar chart of three counts on paper and upload a photo of it.',
  deliverable: 'A photo of your bar chart',
  answer: { model_answer_md: 'Three labeled bars.' },
  rubric: RUBRIC,
  alternative: { prompt_md: 'In words: describe the bar chart you would draw.' },
};

const policy: ExamPolicyJson = { id: 'level_exam_v1', min_overall: 0.8, min_component: 0.65, required_components: ['x1', 'x2'], min_items_per_component: 1, max_total_minutes: 45, on_fail: 'review_then_retake', retake: 'new_items', capstone_min_score: 0.8 };
const taught = [
  { nodeKey: 'n1', exerciseTypes: ['rhythm_tap', 'free_recall'] },
  { nodeKey: 'n2', exerciseTypes: ['short_answer'] },
  { nodeKey: 'n3', exerciseTypes: ['draw_canvas', 'free_recall'] },
  { nodeKey: 'n4', exerciseTypes: ['upload_critique'] },
];
const performance = coursePerformance(taught);
const context = (over: Partial<ExamCheckContext> = {}): ExamCheckContext => ({
  mode: 'level_exam',
  levelKey: 'L1',
  nodeKeys: ['n1', 'n2', 'n3', 'n4'],
  canDoIds: ['cd1'],
  components: [
    { id: 'x1', strand: 'performance', node_ids: ['n1', 'n3', 'n4'] },
    { id: 'x2', strand: 'ideas', node_ids: ['n2'] },
  ],
  policy,
  seenPrompts: [],
  capabilities: [...new Set(performance.map((o) => o.requires_capability))],
  performance,
  ...over,
});
function exam(change: (out: ExamBuildOutput & { level_exam: NonNullable<ExamBuildOutput['level_exam']> }) => void = () => undefined): ExamBuildOutput {
  const out = {
    mode: 'level_exam' as const,
    level_id: 'L1',
    level_exam: {
      learner_intro_md: 'A short check.',
      components: [
        { id: 'x1', strand: 'performance', item_ids: ['x1', 'x3', 'x4'], requires_capability: 'audio_playback' as string | null },
        { id: 'x2', strand: 'ideas', item_ids: ['x2'], requires_capability: null as string | null },
      ],
      items: structuredClone([rhythm, standIn, typed, mark, upload]) as ExamItem[],
      coverage: [{ can_do_id: 'cd1', item_ids: ['x1', 'x2', 'x3', 'x4'] }],
    },
    capstone: null,
    uncertain_items: [],
    warnings: [],
  };
  change(out);
  return out;
}
const item = <T extends ExamItem>(out: ExamBuildOutput, id: string): T => out.level_exam!.items.find((e) => e.id === id) as T;
const problems = (out: ExamBuildOutput, over: Partial<ExamCheckContext> = {}): string => checkExamBuild(out, context(over)).join('\n');

describe('what an exam may hold', () => {
  it('lists a sound or picture type only for the ideas the course map teaches that way', () => {
    expect(performance).toEqual([
      { type: 'rhythm_tap', requires_capability: 'audio_playback', node_ids: ['n1'] },
      { type: 'draw_canvas', requires_capability: 'drawing_canvas', node_ids: ['n3'] },
      { type: 'upload_critique', requires_capability: 'upload_critique', node_ids: ['n4'] },
    ]);
    // A course with no such exercises has nothing to offer, whatever the device.
    expect(coursePerformance([{ nodeKey: 'n1', exerciseTypes: ['free_recall', 'short_answer', 'mcq'] }, { nodeKey: 'n2', exerciseTypes: null }])).toEqual([]);
    // Every sound-input and picture type but one: a dictation's words would have to be sent to the browser before the exam is graded.
    // And a character to write from memory, checked by code against stroke data.
    expect(Object.keys(EXAM_CAPABILITY).sort()).toEqual(['draw_canvas', 'handwriting_stroke', 'play_along_mic', 'play_along_midi', 'rhythm_tap', 'sing_pitch', 'speak_phrase', 'upload_critique']);
    expect(coursePerformance([{ nodeKey: 'n1', exerciseTypes: ['dictation', 'free_recall'] }])).toEqual([]);
  });

  it('offers the builder a sound question only when the device seen last could answer it; a picture needs no sensor', () => {
    const everything = coursePerformance([{ nodeKey: 'n1', exerciseTypes: ['sing_pitch', 'rhythm_tap', 'play_along_mic', 'play_along_midi', 'speak_phrase', 'dictation', 'draw_canvas', 'upload_critique'] }]);
    const types = (device: DeviceSummary | null) => offeredPerformance(everything, device).map((o) => o.type);
    const none: DeviceSummary = { microphone: false, midi_keyboard: false, speech_to_text_languages: [], online_speech_to_text_allowed: false, local_voices: {}, pronunciation_tier: 1, latency_measured: false };
    // No device has reported: no sound question is written. An exam is passable anywhere either way.
    expect(types(null)).toEqual(['draw_canvas', 'upload_critique']);
    expect(types(none)).toEqual(['rhythm_tap', 'draw_canvas', 'upload_critique']);
    expect(types({ ...none, microphone: true })).toEqual(['sing_pitch', 'rhythm_tap', 'play_along_mic', 'draw_canvas', 'upload_critique']);
    // A dictation is never on offer, whatever the device.
    expect(types({ ...none, microphone: true, speech_to_text_languages: ['en-US'], local_voices: { 'en-US': 2 }, midi_keyboard: true })).toEqual(['sing_pitch', 'rhythm_tap', 'play_along_mic', 'play_along_midi', 'speak_phrase', 'draw_canvas', 'upload_critique']);
  });

  it('accepts an exam with a sound question and its stand-in, a marked picture and an upload', () => {
    expect(problems(exam())).toBe('');
    // The schema takes them, and the stored body keeps the stand-in among its exercises.
    const parsed = examBuildOutput.parse(exam());
    expect((examBodyOf(parsed) as { exercises: ExamItem[] }).exercises.map((e) => e.id)).toEqual(['x1', 'x1w', 'x2', 'x3', 'x4']);
    // The reviewer is told what code checked about them.
    expect(examToolResults(context())).toMatchObject({ performance_items: expect.stringContaining('written stand-in'), sound_input: expect.any(String), picture_exercises: expect.any(String) });
  });

  it('leaves an exam of written questions exactly as it was', () => {
    const plain = exam((out) => {
      out.level_exam.items = [typed, { ...standIn, id: 'x5', node_id: 'n1' }];
      out.level_exam.components = [
        { id: 'x1', strand: 'performance', item_ids: ['x5'], requires_capability: null },
        { id: 'x2', strand: 'ideas', item_ids: ['x2'], requires_capability: null },
      ];
      out.level_exam.coverage = [{ can_do_id: 'cd1', item_ids: ['x2', 'x5'] }];
    });
    // With nothing on offer the context is the old one, and so are the reviewer's notes.
    const old = context({ capabilities: [], performance: undefined });
    expect(checkExamBuild(plain, old)).toEqual([]);
    expect(Object.keys(examToolResults(old))).toEqual(['schema', 'components', 'references', 'coverage', 'answer_keys', 'protected_items', 'not_seen_before', 'minutes', 'link_allowlist', 'not_checked_by_code']);
    // An exam stored before this change still parses, item for item.
    expect(levelExamSchema.parse(plain.level_exam).items).toEqual(plain.level_exam!.items);
    // And a sound question is refused where the course has none.
    expect(checkExamBuild(exam(), old).join('\n')).toContain('"rhythm_tap" can\'t be asked in this exam');
  });

  it('refuses a performance question for an idea that is not taught that way', () => {
    expect(problems(exam((out) => (item(out, 'x3').node_id = 'n1')))).toContain('n1 is not taught by draw_canvas (only n3); use a written item');
    expect(problems(exam((out) => Object.assign(item(out, 'x1'), { type: 'sing_pitch', reference: true, answer: { notes: ['C4'], tolerance_cents: 50, any_octave: true } })))).toContain('"sing_pitch" can\'t be asked in this exam');
  });

  it('refuses a sound question with no written way through, or with one that is not an ordinary exam question of its own', () => {
    expect(problems(exam((out) => (item<AudioExercise>(out, 'x1').alternative_id = null)))).toContain('must name an alternative exercise');
    expect(problems(exam((out) => (item<AudioExercise>(out, 'x1').alternative_id = 'nope')))).toContain('there is no exercise "nope"');
    // The stand-in tests the same idea.
    expect(problems(exam((out) => (item(out, 'x1w').node_id = 'n2')))).toContain('is about another concept');
    // A picture question can't stand in for a sound question: it has its own way through.
    expect(problems(exam((out) => (item<AudioExercise>(out, 'x1').alternative_id = 'x3')))).toContain('the alternative must be a question answered in text');
    // It is asked only in place of its question, so it sits in no component, and it stands in for one question only.
    expect(problems(exam((out) => out.level_exam.components[0]!.item_ids.push('x1w')))).toContain('"x1w" is the written stand-in of "x1"');
    const two = exam((out) => {
      out.level_exam.items.push({ ...structuredClone(rhythm), id: 'x6', prompt_md: 'Tap this other rhythm with the count.' });
      out.level_exam.components[0]!.item_ids.push('x6');
    });
    expect(problems(two)).toContain('"x1w" already stands in for "x1"; a stand-in belongs to one item only');
    // A written question nobody uses is still refused, as before.
    expect(problems(exam((out) => out.level_exam.items.push({ ...standIn, id: 'x9', prompt_md: 'Another written question.' })))).toContain('level_exam.items.x9: no component uses this item');
  });

  it('refuses a phrase read from the page, hints, and a picture question with no question in words', () => {
    const spoken = exam((out) => {
      Object.assign(item(out, 'x1'), { type: 'speak_phrase', prompt_md: 'Say the motto.', answer: { phrase: 'Practice makes progress', language: 'en-US', shown: true } });
    });
    expect(problems(spoken, { performance: coursePerformance([{ nodeKey: 'n1', exerciseTypes: ['speak_phrase'] }, ...taught.slice(2)]), capabilities: ['speech_recognition', 'drawing_canvas', 'upload_critique'] })).toContain("can't be read aloud from the page");
    expect(problems(exam((out) => (item(out, 'x1').hints = [{ rung: 'H1', text_md: 'Count it out.' }])))).toContain('an exam has no hints');
    // A dictation is refused even for an idea taught by one: the browser would be sent the words to speak them.
    const dictated = exam((out) => {
      Object.assign(item(out, 'x1'), { type: 'dictation', prompt_md: 'Listen, then type what you hear.', answer: { text: 'The train leaves at seven.', language: 'en-US' } });
    });
    expect(problems(dictated, { performance: coursePerformance([{ nodeKey: 'n1', exerciseTypes: ['dictation', 'speak_phrase'] }, ...taught.slice(2)]) })).toContain("a dictation can't be asked in an exam");
    expect(problems(exam((out) => (item<UploadExercise>(out, 'x4').alternative = null)))).toContain("an exam's picture item must carry the same question in words");
    expect(problems(exam((out) => (item<UploadExercise>(out, 'x4').rubric = [])))).toContain('a picture judged by a grader needs a rubric');
  });

  it('holds a component to the capability its own questions need, and counts no minutes for a stand-in', () => {
    expect(problems(exam((out) => (out.level_exam.components[0]!.requires_capability = null)))).toContain('its performance items need audio_playback or drawing_canvas or upload_critique; name one of them');
    expect(problems(exam((out) => (out.level_exam.components[0]!.requires_capability = 'upload_critique')))).toBe('');
    expect(problems(exam((out) => (out.level_exam.components[1]!.requires_capability = 'drawing_canvas')))).toContain('this component has no sound-input or picture item, so it needs nothing; use null');
    expect(problems(exam((out) => (out.level_exam.components[0]!.requires_capability = 'telepathy')))).toContain('"telepathy" is not available on this device');
    // 2 + 1 + 2 + 5 minutes are asked; the stand-in's 3 are instead of the sound question's 2, never as well.
    const long = (minutes: number) => exam((out) => (item(out, 'x1w').est_minutes = minutes));
    expect(problems(long(60), { policy: { ...policy, max_total_minutes: 10 } })).toBe('');
    expect(problems(exam((out) => (item(out, 'x4').est_minutes = 9)), { policy: { ...policy, max_total_minutes: 10 } })).toContain('the items add up to 14 minutes');
    expect(examTimeAllowed([rhythm, typed, mark, upload], examPolicy({ format: '', components: [], pass_policy: { min_overall: 0.8, min_component: 0.65 } } as never))?.planned_minutes).toBe(10);
  });
});

describe('a sitting’s questions and answers', () => {
  const items = [rhythm, standIn, typed, mark, upload];

  it('asks the written stand-in in place of a sound question once that is chosen, and never otherwise', () => {
    expect(examStandIns(items)).toEqual(new Map([['x1w', 'x1']]));
    expect(standInOf(items, rhythm)?.id).toBe('x1w');
    expect(standInOf(items, mark)).toBeUndefined();
    expect(askedItem(items, rhythm, null).id).toBe('x1');
    expect(askedItem(items, rhythm, ['x1']).id).toBe('x1w');
    // A picture question has no stand-in: its way through is its own answer in words.
    expect(askedItem(items, mark, ['x3']).id).toBe('x3');
    // A stand-in that is missing or is itself a performance question changes nothing.
    expect(askedItem([rhythm], rhythm, ['x1']).id).toBe('x1');
  });

  it('takes "I don’t know" as an answer and a miss, in the shape of each question', () => {
    for (const e of items) expect(examItemSchema.safeParse(e).success, e.id).toBe(true);
    const blank = blankExamResponse(rhythm);
    expect(blank).toMatchObject({ type: 'rhythm_tap', blank: true });
    expect(judgeAudio(rhythm, blank as never)).toMatchObject({ grade: 'lapsed', score: 0 });
    expect(soundNotMeasured(rhythm, blank)).toBeNull();
    expect(blankExamResponse(mark)).toEqual({ type: 'draw_canvas', strokes: [] });
    expect(blankExamResponse(upload)).toEqual({ type: 'upload_critique', image_id: null });
    expect(blankExamResponse(typed)).toEqual({ type: 'short_answer', text: '' });
  });

  it('has no "later" and no skip: a question is answered, answered in writing, or answered "I don’t know"', () => {
    const good = fakeAudioResponse(rhythm);
    expect(examAnswerRefusal(rhythm, good)).toBeNull();
    expect(examAnswerRefusal(rhythm, { ...good, postponed: { need: 'mic', reason: 'No microphone was found.' } } as never)).toContain('no “later”');
    expect(examAnswerRefusal(mark, { type: 'draw_canvas', strokes: [], skipped: true })).toContain('can’t be skipped');
    expect(examAnswerRefusal(mark, { type: 'draw_canvas', strokes: [], text: 'At the bottom of the U.' })).toBeNull();
    expect(examAnswerRefusal(upload, { type: 'upload_critique', image_id: null, text: 'Three bars.' })).toBeNull();
    expect(examAnswerRefusal(rhythm, { type: 'free_recall', text: 'two eighths' })).toBe('That answer does not fit this question.');
    // A picture question with no question in words can't be answered in words (the checks refuse such an exam; this holds even so).
    expect(examAnswerRefusal({ ...upload, alternative: null }, { type: 'upload_critique', image_id: null, text: 'Three bars.' })).toContain('can’t be answered in words');
  });

  it('can tell a take that could not be measured, without saying whether it was right', () => {
    expect(soundNotMeasured(rhythm, fakeAudioResponse(rhythm))).toBeNull();
    // A wrong rhythm is a measured answer: nothing is said about it.
    expect(soundNotMeasured(rhythm, fakeAudioResponse(rhythm, { wrong: true }))).toBeNull();
    // A device whose delay was never measured can't be timed fairly.
    const reason = soundNotMeasured(rhythm, fakeAudioResponse(rhythm, { latencyMs: null }));
    expect(reason).toEqual(expect.any(String));
    expect(reason).not.toMatch(/right|wrong|correct/i);
    expect(soundNotMeasured(typed, { type: 'short_answer', text: 'x' })).toBeNull();
  });

  it('hands in at time-up only what holds an answer', () => {
    expect(draftHoldsAnswer(rhythm, fakeAudioResponse(rhythm))).toBe(true);
    expect(draftHoldsAnswer(rhythm, { type: 'rhythm_tap', onsets_ms: [], input: 'tap', latency_ms: 0 })).toBe(false);
    expect(draftHoldsAnswer(mark, { type: 'draw_canvas', strokes: [] })).toBe(false);
    expect(draftHoldsAnswer(mark, { type: 'draw_canvas', strokes: [{ device: 'mouse', points: [[500, 450, 0, 0.5]] }] })).toBe(true);
    expect(draftHoldsAnswer(mark, { type: 'draw_canvas', strokes: [], text: 'At the bottom.' })).toBe(true);
    expect(draftHoldsAnswer(upload, { type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' })).toBe(true);
    expect(draftHoldsAnswer(upload, { type: 'upload_critique', image_id: null })).toBe(false);
    expect(draftHoldsAnswer(typed, { type: 'short_answer', text: '  ' })).toBe(false);
    expect(draftHoldsAnswer(typed, { type: 'short_answer', text: 'Personalized' })).toBe(true);
    expect(draftHoldsAnswer(typed, { type: 'free_recall', text: 'words' })).toBe(false);
  });

  it('counts the AI calls grading will take: two for words or a picture to look at, none for what code decides', () => {
    const drawn = { type: 'draw_canvas', strokes: [{ device: 'mouse', points: [[500, 450, 0, 0.5]] }] };
    const sketch: DrawExercise = { ...mark, answer: { kind: 'sketch', model_answer_md: 'A triangle.' }, canvas: { height: 600, background_svg: null, background_alt: null } };
    expect(examGraderCalls(rhythm, fakeAudioResponse(rhythm), false)).toBe(0);
    expect(examGraderCalls(mark, drawn, false)).toBe(0);
    expect(examGraderCalls(sketch, drawn, false)).toBe(2);
    expect(examGraderCalls(sketch, { type: 'draw_canvas', strokes: [], text: 'A triangle with a square corner.' }, false)).toBe(2);
    expect(examGraderCalls(sketch, { type: 'draw_canvas', strokes: [] }, false)).toBe(0);
    expect(examGraderCalls(upload, { type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' }, false)).toBe(2);
    expect(examGraderCalls(standIn, { type: 'free_recall', text: 'Two eighths.' }, false)).toBe(2);
    expect(examGraderCalls(standIn, { type: 'free_recall', text: '' }, true)).toBe(0);
    expect(examGraderCalls(typed, { type: 'short_answer', text: 'Personalized' }, false)).toBe(0);
    expect(examAnswerForm(rhythm, fakeAudioResponse(rhythm))).toBe('sound');
    expect(examAnswerForm(mark, drawn)).toBe('picture');
    expect(examAnswerForm(mark, { type: 'draw_canvas', strokes: [], text: 'At the bottom.' })).toBe('written');
    expect(examAnswerForm(standIn, { type: 'free_recall', text: 'Two eighths.' })).toBe('written');
  });
});

describe('the pass rule with a performance component', () => {
  const components = [
    { id: 'x1', strand: 'performance', weight_points: 50 },
    { id: 'x2', strand: 'ideas', weight_points: 50 },
  ];
  const written: ScoredItem[] = [
    { itemId: 'a', nodeKey: 'n2', componentId: 'x2', grade: 'recalled', score: 1 },
    { itemId: 'b', nodeKey: 'n5', componentId: 'x2', grade: 'recalled', score: 1 },
  ];
  const sound = (grade: ScoredItem['grade'], score: number | null): ScoredItem => ({ itemId: 'x1', nodeKey: 'n1', componentId: 'x1', grade, score });
  const outcome = (items: ScoredItem[]) => scoreExam(policy, components, items, ['n1', 'n2', 'n5']);

  it('counts a performance question done in its own form like any other answer', () => {
    expect(outcome([sound('recalled', 1), ...written])).toMatchObject({ passed: true, result: { outcome: 'passed', overall: 1 } });
    // A measured miss is a miss: the performance part falls short, and so does the exam.
    const missed = outcome([sound('lapsed', 0), ...written]);
    expect(missed).toMatchObject({ passed: false, result: { outcome: 'failed', revisit: ['n1'] } });
    expect(missed.components[0]).toMatchObject({ id: 'x1', score: 0, met: false });
  });

  it('counts the written stand-in in the question’s place, at the same weight', () => {
    // The scored item is the same slot whichever way it was answered: the stand-in's grade is the question's grade.
    expect(outcome([sound('recalled', 1), ...written]).result.overall).toBe(outcome([{ ...sound('recalled', 1) }, ...written]).result.overall);
    // A weak stand-in answer counts against the learner exactly as a weak sound answer would: it is no easier way through.
    const weak = outcome([sound('partial', 0.5), ...written]);
    expect(weak).toMatchObject({ passed: false, result: { outcome: 'failed' } });
    expect(weak.components[0]).toMatchObject({ score: 0.5, met: false });
  });

  it('never counts a question that was not measured as wrong, and never passes a sitting that has one', () => {
    const left = outcome([sound('ungradable', 0), ...written]);
    expect(left).toMatchObject({ passed: null, result: { outcome: 'deferred', overall: 1, revisit: [] } });
    expect(left.result.deferredReason).toContain('1 of your 3 answers could not be graded');
    expect(left.components[0]).toMatchObject({ id: 'x1', score: null, met: null, graded: 0, items: 1 });
    // Leaving every performance question unmeasured is not an easier way to pass: with all of them left, nothing is passed.
    const both = [sound('ungradable', 0), { ...sound('ungradable', 0), itemId: 'x3', nodeKey: 'n3' }];
    expect(outcome([...both, ...written])).toMatchObject({ passed: null, result: { outcome: 'deferred' } });
    // It is not a way to hide a fail either: what was graded already falls short, even with the unmeasured answer counted as right.
    const failing = outcome([sound('ungradable', 0), { itemId: 'a', nodeKey: 'n2', componentId: 'x2', grade: 'lapsed', score: 0 }, { itemId: 'b', nodeKey: 'n5', componentId: 'x2', grade: 'lapsed', score: 0 }]);
    expect(failing).toMatchObject({ passed: false, result: { outcome: 'failed', revisit: ['n2', 'n5'] } });
  });
});
