// Shared helpers for tests. Not exported from the package index.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, profiles, skills, stamp, type Db } from '@pace/db';
import { fakeRun } from './code/fake';
import type { LessonOutput } from './lessons/schema';
import type { LessonAction, StepView } from './lessons/session';
import { fakeAudioResponse } from './audio/fake';
import { isAudioExercise } from './audio/schema';
import { fakeStrokeResponse } from './handwriting/fake';
import { isStrokeExercise } from './handwriting/schema';
import { isMediaExercise, type MarkShape, type MediaExercise, type MediaResponse } from './media/schema';
import type { Stroke } from './media/strokes';
import { isMusicExercise, musicAnswerText, type MusicPublic } from './music/exercise';
import { EAR_INTERVALS, evaluateCall, formatValue } from './music/theory';
import { isErroneous } from './procedures/erroneous';

export const REPO_PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));

export interface TestEnv {
  db: Db;
  home: string;
  callLogsDir: string;
  profileId: string;
  close(): void;
}

export function makeTestEnv(): TestEnv {
  const home = mkdtempSync(join(tmpdir(), 'pace-test-'));
  const opened = openDb(':memory:');
  const meta = stamp();
  opened.db
    .insert(profiles)
    .values({
      ...meta,
      displayName: 'Test',
      ageRange: '18_29',
      instructionLanguage: 'English',
      timezone: 'UTC',
      dailyMinutesDefault: 30,
      settings: {},
    })
    .run();
  return { db: opened.db, home, callLogsDir: join(home, 'media', 'logs'), profileId: meta.id, close: opened.close };
}

/**
 * A scripted learner for tests: given the step on screen, it returns the action a learner who knows
 * the demo lesson would take. It only reads what the view shows, plus the lesson's keys for the
 * closed questions (a real learner would know those from the lesson).
 */
/** What a learner who knows the music would answer to a generated music problem: by counting, or by ear. */
export function musicBotAnswer(stem: string, music: MusicPublic): string {
  if (music.sound) {
    const [first, second] = music.sound.events;
    // One chord: a major triad has four semitones at the bottom, a minor one three.
    if (!second) {
      const [a = 0, b = 0, c = 0] = first?.midi ?? [];
      return b - a === 4 ? (c - b === 4 ? 'augmented' : 'major') : c - b === 3 ? 'diminished' : 'minor';
    }
    return EAR_INTERVALS[(second.midi[0] ?? 0) - (first?.midi[0] ?? 0)] ?? 'octave';
  }
  const named = /from ([A-G][#b]?) up to ([A-G][#b]?)/.exec(stem);
  return named ? formatValue(evaluateCall(`interval_between('${named[1]}', '${named[2]}')`)) : '';
}

/** A tap in the middle of a region, as a stroke. */
export const tapOn = (shape: MarkShape, at = 0): Stroke => ({ device: 'mouse', points: [shape.kind === 'circle' ? [shape.cx, shape.cy, at, 0.5] : [shape.x + shape.w / 2, shape.y + shape.h / 2, at, 0.5]] });

/**
 * What a learner who knows the answer gives a picture exercise: a mark on every region, a drawing of
 * two strokes, or, for an upload (a test has no file to hand), the answer in words or a skip.
 */
export function mediaBotAnswer(e: MediaExercise, wrong = false): MediaResponse {
  if (e.type === 'upload_critique') return e.alternative ? { type: 'upload_critique', image_id: null, text: wrong ? 'unsure' : 'three labeled bars with the tallest for the largest count' } : { type: 'upload_critique', image_id: null, skipped: true };
  if (e.answer.kind === 'mark') return { type: 'draw_canvas', strokes: wrong ? [{ device: 'mouse', points: [[3, 3, 0, 0.5]] }] : e.answer.targets.map((t, i) => tapOn(t.shape, i * 400)) };
  const line = (y: number, t: number): Stroke => ({ device: 'mouse', points: [[100, y, t, 0.5], [500, y + 40, t + 200, 0.5], [900, y, t + 400, 0.5]] });
  return { type: 'draw_canvas', strokes: wrong ? [line(100, 0)] : [line(100, 0), line(300, 900)] };
}

export function botAction(view: StepView, lesson: LessonOutput, opts: { wrongFirst?: boolean; words?: string } = {}): LessonAction {
  const full = opts.words ?? 'the idea holds because of the reason';
  const percent = (stem: string): string => {
    // The demo's second method: "What percentage of 20 is 7?"
    const share = /What percentage of (\d+(?:\.\d+)?) is (\d+(?:\.\d+)?)/.exec(stem);
    if (share) return String((Number(share[2]) / Number(share[1])) * 100);
    const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(stem);
    return m ? String((Number(m[1]) * Number(m[2])) / 100) : '0';
  };
  switch (view.type) {
    case 'read':
    case 'explain':
      return { type: 'continue' };
    case 'predict':
      return view.attempts.length === 0 ? { type: 'commit', text: 'my first guess' } : { type: 'continue' };
    case 'self_explain':
    case 'analogy':
      return view.text === null ? { type: 'commit', text: 'because it follows from the idea before' } : { type: 'continue' };
    case 'widget': {
      if (view.prediction === null) return { type: 'commit', text: 'my guess before seeing it' };
      if (view.canContinue) return { type: 'continue' };
      if (view.ready) return { type: 'commit', text: 'what I noticed when I tried it' };
      // Do what the widget asks: guess the next step, set every missing point, or have an order checked.
      const w = view.view!;
      if (w.widget === 'predict_reveal_plot') return { type: 'widget_input', input: { kind: 'values', values: w.params.points.filter((p) => !p.given).map(() => w.params.y.min) } };
      if (w.widget === 'drag_to_order') return { type: 'widget_input', input: { kind: 'order', order: w.params.items.map((i) => i.id) } };
      return { type: 'widget_input', input: { kind: 'guess', text: 'my guess at the next step' } };
    }
    case 'ladder':
      if (view.canContinue) return { type: 'continue' };
      if (view.erroneous && view.erroneous.phase !== 'done') {
        // The erroneous example: find the wrong step (after one wrong pick, when asked to miss first), then put it right.
        const spot = view.erroneous;
        const e = lesson.exercises.find((x) => x.id === spot.id);
        if (!e || !isErroneous(e)) return { type: 'tell' };
        if (spot.phase === 'find') {
          const miss = !!opts.wrongFirst && spot.picks.length === 0;
          return { type: 'erroneous_pick', stepId: e.steps.find((s) => s.wrong !== miss && !spot.picks.some((p) => p.stepId === s.id))!.id };
        }
        return { type: 'erroneous_fix', text: e.answer.fix_value === null ? full : String(e.answer.fix_value) };
      }
      if (view.mixed?.problem) {
        // "Which method fits?": the demo's two methods are told apart by how the question is worded.
        const { stem, picked } = view.mixed.problem;
        if (picked) return { type: 'method_answer', text: percent(stem) };
        const share = /^What percentage of/.test(stem);
        const fits = view.mixed.methods.find((m) => /what percentage one number is of another/.test(m.title) === share) ?? view.mixed.methods[0]!;
        const other = view.mixed.methods.find((m) => m.key !== fits.key) ?? fits;
        return { type: 'method_pick', key: opts.wrongFirst && view.mixed.results.length === 0 ? other.key : fits.key };
      }
      if (view.problem?.music) return { type: 'ladder_answer', text: musicBotAnswer(view.problem.stem, view.problem.music) };
      return view.problem ? { type: 'ladder_answer', text: percent(view.problem.stem) } : { type: 'ladder_step', text: 'my guess at the next step' };
    case 'exercise': {
      if (view.canContinue && (view.attempts.some((a) => a.correct) || view.told)) return { type: 'continue' };
      const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
      const wrong = opts.wrongFirst && view.attempts.length === 0;
      if (isMediaExercise(e)) return { type: 'answer', response: mediaBotAnswer(e, wrong) };
      // Stroke order: every stroke along its center line, as the stroke data has it (one drawn backwards for a first miss).
      if (isStrokeExercise(e)) return { type: 'answer', response: fakeStrokeResponse(e, { wrong }) };
      // A music question is answered with what code computes for it; a first miss is a readable wrong answer.
      if (isMusicExercise(e)) return { type: 'answer', response: { type: e.type, text: wrong ? wrongMusicAnswer(view.exercise.music!) : musicAnswerText(e) } };
      // An erroneous example is never an exercise step; it is taken inside the ladder (above).
      if (isErroneous(e)) return { type: 'tell' };
      // A sound-input question is answered with what a device would report for a learner who performs it as written.
      if (isAudioExercise(e)) return { type: 'answer', response: fakeAudioResponse(e, { wrong }) };
      switch (e.type) {
        case 'mcq':
          return { type: 'answer', response: { type: 'mcq', option_ids: [wrong ? e.options.find((o) => !e.answer.option_ids.includes(o.id))!.id : e.answer.option_ids[0]!] } };
        case 'multi_select':
          return { type: 'answer', response: { type: 'multi_select', option_ids: e.answer.option_ids } };
        case 'short_answer':
          return { type: 'answer', response: { type: 'short_answer', text: wrong ? 'something else' : e.answer.canonical } };
        case 'cloze':
          return { type: 'answer', response: { type: 'cloze', blanks: e.answer.blanks.map((b) => ({ id: b.id, text: b.accept[0]! })) } };
        case 'ordering':
          return { type: 'answer', response: { type: 'ordering', order: e.answer.order } };
        case 'matching':
          return { type: 'answer', response: { type: 'matching', pairs: e.answer.pairs } };
        case 'worked_problem':
          return { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up', final: wrong ? '1' : percent(view.exercise.prompt_md) } };
        case 'code':
        case 'sql': {
          // The scripted learner types the reference solution (or a broken one first), and a stand-in for the sandbox says how it ran.
          const code = wrong ? e.answer.mutants[0]!.code : e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code;
          return { type: 'answer', response: { type: e.type, code, run: fakeRun(e, code) } };
        }
        default:
          return { type: 'answer', response: { type: e.type, text: full } };
      }
    }
    case 'verify':
      if (view.phase === 'graded') return { type: 'continue' };
      if (view.phase === 'confidence') return { type: 'confidence', value: 70 };
      if (view.phase === 'grading') return { type: 'regrade' };
      if (view.exercise.code) {
        const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
        if (e.type === 'code' || e.type === 'sql') {
          const code = e.type === 'sql' ? e.answer.solution_sql : e.answer.solution_code;
          return { type: 'answer', response: { type: e.type, code, run: fakeRun(e, code) } };
        }
      }
      if (view.exercise.audio) {
        const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
        if (isAudioExercise(e)) return { type: 'answer', response: fakeAudioResponse(e) };
      }
      if (view.exercise.media) {
        const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
        if (isMediaExercise(e)) return { type: 'answer', response: mediaBotAnswer(e) };
      }
      if (view.exercise.stroke) {
        const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
        if (isStrokeExercise(e)) return { type: 'answer', response: fakeStrokeResponse(e) };
      }
      if (view.exercise.music) {
        const e = lesson.exercises.find((x) => x.id === view.exercise.id)!;
        return { type: 'answer', response: { type: view.exercise.type as 'music_theory', text: isMusicExercise(e) ? musicAnswerText(e) : '' } };
      }
      return view.exercise.type === 'worked_problem'
        ? { type: 'answer', response: { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percent(view.exercise.prompt_md) } }
        : { type: 'answer', response: { type: 'free_recall', text: full } };
  }
}

/** An answer of the right kind that is not the key of any demo question. */
function wrongMusicAnswer(music: MusicPublic): string {
  const byKind: Record<MusicPublic['answer_kind'], string> = { note: 'Cb', notes: 'Cb Fb', interval: 'minor second', number: '11', quality: 'diminished seventh', accidentals: '7 flats', degrees: '7 7 7', rhythm: 'w' };
  return byKind[music.answer_kind];
}

/** Adds a skill the way the New Skill form would, and returns its ID. */
export function makeSkill(env: TestEnv, overrides: Partial<typeof skills.$inferInsert> = {}): string {
  const meta = stamp();
  env.db
    .insert(skills)
    .values({
      ...meta,
      profileId: env.profileId,
      title: 'Percentages',
      requestText: 'Percentages and ratios',
      goal: 'Check discounts quickly when shopping',
      targetLevel: null,
      deadline: null,
      dailyMinutes: 30,
      daysPerWeek: 5,
      equipmentReported: '',
      priorExperience: '',
      status: 'intake',
      ...overrides,
    })
    .run();
  return meta.id;
}
