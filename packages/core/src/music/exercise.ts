// The three music exercise types (`music_theory`, `notation_read`, `ear_training`): working out
// the key, checking a lesson's stated key against it, grading an answer, and what the browser may
// be sent. The key is always computed here from the exercise's call; the `key` text a lesson
// states is only ever compared with it, never used to grade.
import type { Asset, ExerciseOfType } from '../content/exercise';
import { createRng } from '../random';
import { checkNotation, describeNotation, notationScope, notationView, rhythmSpec, soundView, type NotationView, type SoundView } from './notation';
import { isMusicType, notationSchema, type Duration, type MusicAnswerKind, type NotationSpec } from './schema';
import {
  callRefs,
  callReturns,
  checkMusicAnswer,
  EAR_INTERVALS,
  evaluateCall,
  formatValue,
  INPUT_HINTS,
  intervalWords,
  keyAgrees,
  MusicError,
  parseCall,
  parseInterval,
  parseQuality,
  QUALITIES,
  writtenNotes,
  type AnswerMode,
  type MusicValue,
} from './theory';

export type MusicExercise = ExerciseOfType<'music_theory'> | ExerciseOfType<'notation_read'> | ExerciseOfType<'ear_training'>;
/** Takes anything with a type, so it also narrows the wider set of exercises a lesson may hold (code and SQL among them). */
export const isMusicExercise = (e: { type: string }): e is MusicExercise => isMusicType(e.type);

/** Written answers are compared by spelling; heard ones by sound (`theory.ts`). */
export const musicMode = (e: MusicExercise): AnswerMode => (e.type === 'ear_training' ? 'heard' : 'written');
const specOf = (e: MusicExercise): NotationSpec | null => (e.type === 'notation_read' ? e.notation : e.type === 'ear_training' ? e.sound : null);

/** The key, worked out now from the exercise's call. Throws `MusicError` when it can't be. */
export function computeMusicKey(e: MusicExercise): MusicValue {
  const spec = specOf(e);
  return evaluateCall(parseCall(e.answer.call), spec ? notationScope(spec) : {});
}

const DURATION_WORD: Record<string, string> = { w: 'whole', 'h.': 'dotted half', h: 'half', 'q.': 'dotted quarter', q: 'quarter', 'e.': 'dotted eighth', e: 'eighth', s: 'sixteenth' };
/** "q q e e h" as "quarter, quarter, eighth, eighth, half". */
export const rhythmWords = (pattern: readonly string[]): string => pattern.map((d) => (d.startsWith('r') ? `${DURATION_WORD[d.slice(1)] ?? d} rest` : (DURATION_WORD[d] ?? d))).join(', ');

/** One thing a learner may pick, as it is stored (`value`) and as it is shown. */
export interface MusicChoice {
  value: string;
  label: string;
  /** A rhythm is offered as notation; other choices are words. */
  notation: NotationView | null;
}

function choiceFor(kind: MusicAnswerKind, text: string): MusicChoice {
  if (kind === 'interval') {
    const i = parseInterval(text);
    const label = !i ? text : 'tritone' in i ? 'tritone' : intervalWords(i.name);
    return { value: label, label, notation: null };
  }
  if (kind === 'quality') {
    const label = parseQuality(text)?.name ?? text;
    return { value: label, label, notation: null };
  }
  if (kind === 'rhythm') {
    const pattern = text.trim().toLowerCase().split(/\s+/);
    return { value: pattern.join(' '), label: rhythmWords(pattern), notation: notationView(rhythmSpec(pattern as Duration[])) };
  }
  return { value: text.trim(), label: text.trim(), notation: null };
}

/** The list a heard question is answered from. A question's own list, or every name of that kind. */
export function musicChoices(kind: MusicAnswerKind, own: readonly string[], seed: string): MusicChoice[] {
  const texts = own.length > 0 ? [...own] : kind === 'interval' ? [...EAR_INTERVALS] : kind === 'quality' ? QUALITIES.map((q) => q.name) : [];
  const choices = texts.map((t) => choiceFor(kind, t));
  // Names keep a fixed order (by size, or as the table lists them), so a place on the list says
  // nothing; anything else is shuffled by the seed, so a reload shows the same order.
  if (kind === 'interval') {
    const order: readonly string[] = EAR_INTERVALS;
    return choices.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value) || a.value.localeCompare(b.value, 'en'));
  }
  if (kind === 'quality') return choices.sort((a, b) => QUALITIES.findIndex((q) => q.name === a.value) - QUALITIES.findIndex((q) => q.name === b.value));
  const rng = createRng(seed);
  for (let i = choices.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [choices[i], choices[j]] = [choices[j]!, choices[i]!];
  }
  return choices;
}

/** Everything about a music question the browser needs before it is answered. No key, and for a heard question no names. */
export interface MusicPublic {
  answer_kind: MusicAnswerKind;
  /** How to write the answer. */
  input_hint: string;
  /** The staff, for a question about written music. */
  notation: NotationView | null;
  /** What to play, for a question about hearing: times and pitches only. */
  sound: SoundView | null;
  /** When not empty, the learner picks one of these instead of typing. */
  choices: MusicChoice[];
  /** True when the question is about hearing itself. It can then be skipped, and a skip is not a miss. */
  hearing: boolean;
}

export function buildMusicPublic(kind: MusicAnswerKind, present: { notation: NotationSpec | null; sound: NotationSpec | null; choices: readonly string[] }, seed: string): MusicPublic {
  const hearing = present.sound !== null;
  return {
    answer_kind: kind,
    input_hint: INPUT_HINTS[kind],
    notation: present.notation ? notationView(present.notation) : null,
    sound: present.sound ? soundView(present.sound) : null,
    choices: hearing ? musicChoices(kind, present.choices, seed) : [],
    hearing,
  };
}

export function publicMusic(e: MusicExercise, seed: string): MusicPublic {
  const kind = callReturns(parseCall(e.answer.call));
  return buildMusicPublic(
    kind,
    { notation: e.type === 'notation_read' ? e.notation : null, sound: e.type === 'ear_training' ? e.sound : null, choices: e.type === 'ear_training' ? e.choices : [] },
    `${seed}:${e.id}`,
  );
}

/** What is shown once a heard question has been graded or skipped: the notes that were played, drawn and in words. */
export const musicReveal = (e: MusicExercise): NotationView | null => (e.type === 'ear_training' ? notationView(e.sound) : null);

/** The key in words, for showing once the rules allow it. */
export function musicAnswerText(e: MusicExercise): string {
  try {
    return formatValue(computeMusicKey(e));
  } catch (error) {
    if (error instanceof MusicError) return e.answer.key;
    throw error;
  }
}

export interface MusicGrade {
  correct: boolean;
  /** The text is not an answer of the right kind; the learner is asked to write it again and nothing is stored. */
  unreadable: boolean;
  /** The learner chose not to use sound: not measured. */
  skipped: boolean;
  blank: boolean;
  /** A line that is safe before the answer is revealed. */
  note: string | null;
  /** The computed key, in words. Never sent before the reveal. */
  key: string;
}

/** Grades one answer against the key computed now. */
export function gradeMusic(e: MusicExercise, response: { text: string; skipped?: boolean }): MusicGrade {
  const key = computeMusicKey(e);
  const base = { key: formatValue(key), blank: !response.text.trim() };
  if (e.type === 'ear_training' && response.skipped) return { ...base, correct: false, unreadable: false, skipped: true, note: null };
  const check = checkMusicAnswer(key, response.text, musicMode(e));
  return { ...base, correct: check.status === 'right', unreadable: check.status === 'unreadable', skipped: false, note: check.note };
}

/** The code checks for one music exercise: its notation, its call, and its stated key against the computed one. */
export function checkMusicExercise(at: string, e: MusicExercise, issues: string[]): void {
  const spec = specOf(e);
  const field = e.type === 'notation_read' ? 'notation' : 'sound';
  if (spec) for (const problem of checkNotation(spec)) issues.push(`${at}.${field}.${problem}`);
  let key: MusicValue;
  try {
    key = computeMusicKey(e);
  } catch (error) {
    if (!(error instanceof MusicError)) throw error;
    issues.push(`${at}.answer.call: ${error.message}`);
    return;
  }
  const mode = musicMode(e);
  // A lesson may not state a key that code disagrees with, exactly as it may not state wrong arithmetic.
  if (!keyAgrees(key, e.answer.key, mode)) {
    issues.push(`${at}.answer.key: "${e.answer.key.slice(0, 60)}" disagrees with what code computes for ${e.answer.call}, which is "${formatValue(key)}"`);
  }
  if (e.type !== 'ear_training') return;
  // The key of a listening question must be about what is heard: its call reads every entry that
  // sounds, and names no note of its own (the tonic of a scale or key apart).
  const call = parseCall(e.answer.call);
  const refs = new Set(callRefs(call));
  const sounding = e.sound.events.flatMap((event, i) => (event.notes.length > 0 ? [`e${i + 1}`] : []));
  if (!refs.has('notes') && !refs.has('rhythm') && !sounding.every((name) => refs.has(name))) {
    issues.push(`${at}.answer.call: a listening question's call must read everything that is played (${sounding.join(', ')}, or "notes", or "rhythm"), so its key is about what is heard`);
  }
  const written = writtenNotes(call);
  if (written.length > 0) issues.push(`${at}.answer.call: "${written[0]!.slice(0, 20)}" is a note that is not played; a listening question's call reads its notes from the sound`);
  // Nothing on the page may show what is heard.
  if (e.assets.some((a) => a.kind === 'notation')) issues.push(`${at}.assets: a listening question can't carry notation; it would show what is to be heard`);
  // With no choices of its own, the learner picks from every name of that kind: one of them must be right.
  if (e.choices.length === 0 && (key.type === 'interval' || key.type === 'quality')) {
    const right = musicChoices(key.type, [], at).filter((c) => checkMusicAnswer(key, c.value, mode).status === 'right').length;
    if (right !== 1) issues.push(`${at}.choices: none of the names offered by default is this key ("${formatValue(key)}"); give the question its own choices`);
  }
  if (key.type === 'rhythm' && e.choices.length < 2) issues.push(`${at}.choices: a rhythm question needs at least two rhythms to pick from`);
  if (e.choices.length === 1) issues.push(`${at}.choices: give at least two choices, or none (the learner then picks from every name, or types)`);
  if (e.choices.length > 1) {
    const checks = e.choices.map((c) => checkMusicAnswer(key, c, mode).status);
    const unreadable = e.choices.filter((_, i) => checks[i] === 'unreadable');
    if (unreadable.length > 0) issues.push(`${at}.choices: "${unreadable[0]!.slice(0, 40)}" can't be read as ${key.type === 'interval' ? 'an interval' : `a ${key.type}`}`);
    const right = checks.filter((s) => s === 'right').length;
    if (unreadable.length === 0 && right !== 1) issues.push(`${at}.choices: exactly one choice must be the computed key ("${formatValue(key)}"), found ${right}`);
  }
}

/** A music question as the blind solver gets it: what a learner would see, with what is heard put into words. */
export function musicSolveNote(e: MusicExercise): { shown: string | null; answer_format: string } {
  const kind = callReturns(parseCall(e.answer.call));
  const spec = specOf(e);
  const lead = e.type === 'ear_training' ? 'What the learner hears, in words: ' : 'What the learner sees on the staff, in words: ';
  const options = e.type === 'ear_training' && e.choices.length > 0 ? ` Answer with one of: ${e.choices.join(' | ')}.` : '';
  return {
    shown: spec ? `${lead}${describeNotation(spec)}` : null,
    answer_format: `Reply with the answer alone on the first line. ${INPUT_HINTS[kind]}${options}`,
  };
}

/** Compares the blind solver's answer with the computed key. */
export function compareMusicKey(e: MusicExercise, answer: string): 'match' | 'mismatch' | 'needs_judgment' {
  const first = (answer.split('\n').find((l) => l.trim()) ?? '').replace(/[*_`]/g, '').replace(/^\s*answer\s*[:=]\s*/i, '').replace(/[.!]+\s*$/, '');
  try {
    const status = checkMusicAnswer(computeMusicKey(e), first, musicMode(e)).status;
    return status === 'right' ? 'match' : status === 'wrong' ? 'mismatch' : 'needs_judgment';
  } catch (error) {
    if (error instanceof MusicError) return 'needs_judgment';
    throw error;
  }
}

// ---- Notation in an explanation or a question (the asset kind `notation`) ----

/** The notation spec an asset holds, or the reason it can't be drawn. */
export function readNotationAsset(content: string): { spec: NotationSpec; problem: null } | { spec: null; problem: string } {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    return { spec: null, problem: 'content must be a notation spec written as JSON' };
  }
  const parsed = notationSchema.safeParse(json);
  if (!parsed.success) return { spec: null, problem: parsed.error.issues.slice(0, 2).map((i) => `${i.path.join('.') || 'content'}: ${i.message}`).join('; ') };
  const problems = checkNotation(parsed.data);
  return problems.length > 0 ? { spec: null, problem: problems[0]! } : { spec: parsed.data, problem: null };
}

/**
 * Assets as the browser gets them. A `notation` asset leaves as what code made of it: the ABC text
 * to draw, the notes to play, and a description in words as its `alt_text`. Every other asset is
 * passed through untouched.
 */
export function publicAssets(assets: readonly Asset[]): Asset[] {
  return assets.map((a) => {
    if (a.kind !== 'notation') return a;
    const { spec } = readNotationAsset(a.content);
    return spec ? { ...a, content: JSON.stringify(notationView(spec)), alt_text: describeNotation(spec) } : { ...a, content: '{}', alt_text: 'This notation could not be drawn.' };
  });
}

/**
 * What a learner is told, and what the receipt records, when they choose not to hear a listening
 * question. Nothing was measured, so nothing counts (spec/10 §10.9).
 */
export const SKIPPED_LISTENING = 'You skipped this listening question, so it was not measured. It does not count against you.';
