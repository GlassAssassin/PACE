// The sound-input exercises in a lesson: what the browser may be sent, the code checks a lesson
// must pass, the answer in words, and the receipt. The grade itself is in `grade.ts`.
import { attempts, contentVersions, eq, type Db, type ReceiptKind } from '@pace/db';
import { storedExercise } from '../content/stored';
import { writeDecidedReceipt, type GradeAttemptResult, type GradeKind } from '../grading/receipts';
import type { Judged } from '../grading/grade';
import { checkNotation, notationView, rhythmSpec, soundView, type NotationView, type SoundView } from '../music/notation';
import { DURATIONS, type Duration, type NotationSpec } from '../music/schema';
import { micCanStandIn, requirementsOf } from './capabilities';
import { judgeAudio, type AudioJudgement } from './grade';
import { AUDIO_TYPES, audioResponseSchemas, isAudioExercise, isAudioType, midiOf, patternMs, repeatsANote, RHYTHM_STEP, type AudioExercise, type AudioResponse, type AudioType } from './schema';
import { speechWords } from './speech';
import { z } from 'zod';

const row = (events: NotationSpec['events'], tempo: number): NotationSpec => ({ clef: events.flatMap((e) => e.notes).every((n) => midiOf(n) < 58) && events.some((e) => e.notes.length > 0) ? 'bass' : 'treble', key: 'C', meter: null, tempo, events });

/** The notes of a sound-input exercise as a notation spec, so they can be drawn, described and played like any other music. */
export function audioNotation(e: AudioExercise): NotationSpec | null {
  switch (e.type) {
    case 'sing_pitch':
      return row(e.answer.notes.map((n) => ({ notes: [n], duration: 'h' as Duration })), 72);
    case 'rhythm_tap':
      return rhythmSpec(e.answer.pattern, e.answer.tempo);
    case 'play_along_mic':
      return row(e.answer.notes.map((n) => ({ notes: n.pitch ? [n.pitch] : [], duration: n.duration })), e.answer.tempo);
    case 'play_along_midi':
      return row(e.answer.events.map((event) => ({ notes: [...event.notes], duration: event.duration })), e.answer.tempo);
    default:
      return null;
  }
}

/** Everything about a sound-input question the browser needs before it is answered. */
export interface AudioPublic {
  kind: AudioType;
  /** What the activity needs from the device, checked again when it starts (spec/10 §10.0). */
  requires: string[];
  /** True when another question can stand in for this one. Otherwise it can only be left for later. */
  has_alternative: boolean;
  /** For a keyboard piece: true when it may be played to the microphone where there is no MIDI. */
  mic_fallback: boolean;
  /** Music to read: the rhythm or the notes to play. Null for singing, speaking and dictation. */
  notation: NotationView | null;
  /** Music to hear first: the note to sing back, or the piece. Null when there is none. */
  sound: SoundView | null;
  /** How the timed kinds are counted in and scored. */
  timing: { tempo: number; count_in_beats: number; length_ms: number; strict: boolean } | null;
  dynamics: 'any' | 'soft' | 'loud';
  language: string | null;
  /** The phrase to read aloud, when it is meant to be on the page. Never the phrase of a from-memory item. */
  phrase: string | null;
  /**
   * Dictation: the words the voice says. The browser must be given them to speak them; the page
   * never shows them before the answer is graded. This protects against a glance, not against
   * someone who opens the browser's own tools (the same limit as spec/10 §10.5 accepts).
   */
  speak: string | null;
}

export function publicAudio(e: AudioExercise): AudioPublic {
  const spec = audioNotation(e);
  const base: AudioPublic = { kind: e.type, requires: requirementsOf(e), has_alternative: e.alternative_id !== null, mic_fallback: micCanStandIn(e), notation: null, sound: null, timing: null, dynamics: 'any', language: null, phrase: null, speak: null };
  switch (e.type) {
    case 'sing_pitch':
      return { ...base, sound: e.reference && spec ? soundView(spec) : null };
    case 'rhythm_tap':
      return { ...base, notation: notationView(spec!), sound: soundView(spec!), timing: { tempo: e.answer.tempo, count_in_beats: e.answer.count_in_beats, length_ms: patternMs(e.answer.pattern, e.answer.tempo), strict: true } };
    case 'play_along_mic':
      return { ...base, notation: notationView(spec!), sound: soundView(spec!), timing: { tempo: e.answer.tempo, count_in_beats: e.answer.count_in_beats, length_ms: patternMs(e.answer.notes.map((n) => n.duration), e.answer.tempo), strict: true } };
    case 'play_along_midi':
      return {
        ...base,
        notation: notationView(spec!),
        sound: soundView(spec!),
        timing: { tempo: e.answer.tempo, count_in_beats: e.answer.count_in_beats, length_ms: patternMs(e.answer.events.map((x) => x.duration), e.answer.tempo), strict: e.answer.timing === 'strict' },
        dynamics: e.answer.dynamics,
      };
    case 'speak_phrase':
      return { ...base, language: e.answer.language, phrase: e.answer.shown ? e.answer.phrase : null };
    case 'dictation':
      return { ...base, language: e.answer.language, speak: e.answer.text };
  }
}

/** The key in words, for showing once the rules allow it. */
export function audioAnswerText(e: AudioExercise): string {
  switch (e.type) {
    case 'sing_pitch':
      return e.answer.notes.join(', ');
    case 'rhythm_tap':
    case 'play_along_mic':
    case 'play_along_midi':
      return notationView(audioNotation(e)!).description;
    case 'speak_phrase':
      return e.answer.phrase;
    case 'dictation':
      return e.answer.text;
  }
}

/** True when an answer's detail lines give nothing away: the phrase they quote was on the page all along. */
export const audioDetailOpen = (e: AudioExercise): boolean => e.type === 'speak_phrase' && e.answer.shown;

/** Types that may be a verify item: each is produced from memory or by ear, and code grades it. */
export const AUDIO_VERIFY_TYPES: readonly AudioType[] = AUDIO_TYPES;

/**
 * What may stand in for a sound-input question: something answered in plain text or from a menu. Not a
 * drawing or an upload (they have their own stand-in and their own way of being graded), and not an erroneous
 * example (it is taken inside a ladder, never as a step of its own).
 */
const NOT_A_STAND_IN: readonly string[] = ['ear_training', 'code', 'sql', 'draw_canvas', 'upload_critique', 'handwriting_stroke', 'erroneous_example'];
const SENSOR_FREE = (type: string): boolean => !isAudioType(type) && !NOT_A_STAND_IN.includes(type);

/**
 * The code checks for one sound-input exercise. `all` is every exercise of the lesson, for the
 * alternative. `verify` is true when the exercise is a protected check.
 */
/** Latin letters without their accents, as the graders read them: "día" typed as "dia" is given full credit, so it must be found too. */
const unaccented = (text: string): string => text.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');

/** True when a prompt holds this wording as a run of whole words, whatever its case, accents, punctuation or spacing. */
function promptHolds(prompt: string, wording: string): boolean {
  const need = speechWords(unaccented(wording));
  const have = speechWords(unaccented(prompt));
  if (need.length === 0) return false;
  // One or two plain letters or digits ("a", "do", "3") are in any sentence; finding them shows nothing.
  if (need.length === 1 && /^[a-z0-9]{1,2}$/.test(need[0]!)) return false;
  for (let i = 0; i + need.length <= have.length; i++) if (need.every((word, j) => have[i + j] === word)) return true;
  return false;
}

/**
 * A lesson's question that is said or typed from memory must not have what is to be said readable off
 * the page: not the answer with other punctuation or spacing, and not another wording that is accepted
 * for it. (`checkAudioExercise` reports the plain case, the answer letter for letter; placement has had
 * this fuller check since it could ask such questions.)
 */
export function checkPromptKeepsItsAnswer(at: string, e: AudioExercise, issues: string[]): void {
  if (e.type !== 'speak_phrase' && e.type !== 'dictation') return;
  if (e.type === 'speak_phrase' && e.answer.shown) return;
  const answer = e.type === 'speak_phrase' ? e.answer.phrase : e.answer.text;
  const reported = e.prompt_md.toLowerCase().includes(answer.toLowerCase());
  for (const wording of new Set([answer, ...e.accept])) {
    if (wording === answer && reported) continue;
    if (promptHolds(e.prompt_md, wording)) issues.push(`${at}.prompt_md: the prompt contains "${wording.slice(0, 60)}", which is ${wording === answer ? 'the answer' : 'one of the accepted answers'}; a learner could read it off the page`);
  }
}

export function checkAudioExercise(at: string, e: AudioExercise, all: ReadonlyMap<string, { id: string; type: string; node_id: string | null }>, verify: boolean, issues: string[]): void {
  const spec = audioNotation(e);
  if (spec) for (const problem of checkNotation(spec)) issues.push(`${at}.answer.${problem}`);
  if (e.type === 'rhythm_tap') {
    if (e.answer.pattern.every((s) => s.startsWith('r'))) issues.push(`${at}.answer.pattern: a rhythm needs at least one sounded step`);
    for (const s of e.answer.pattern) if (!RHYTHM_STEP.test(s) || !(DURATIONS as readonly string[]).includes(s.replace(/^r/, ''))) issues.push(`${at}.answer.pattern: "${s.slice(0, 8)}" is not a note length`);
  }
  if (e.type === 'play_along_mic' && e.answer.notes.every((n) => n.pitch === null)) issues.push(`${at}.answer.notes: a piece needs at least one note`);
  // A microphone hears pitch, not attacks: the same note twice in a row sounds like one held note.
  if (e.type === 'play_along_mic' && repeatsANote(e.answer.notes.map((n) => n.pitch))) issues.push(`${at}.answer.notes: the same note can't come twice in a row (a microphone can't tell that from one held note); put a rest or another note between`);
  if (e.type === 'play_along_midi') {
    if (e.answer.events.every((x) => x.notes.length === 0)) issues.push(`${at}.answer.events: a piece needs at least one note`);
    for (const [i, x] of e.answer.events.entries()) if (new Set(x.notes.map(midiOf)).size !== x.notes.length) issues.push(`${at}.answer.events.${i}: a chord can't hold the same key twice`);
  }
  if (e.type === 'speak_phrase') {
    if (speechWords(e.answer.phrase).length === 0) issues.push(`${at}.answer.phrase: the phrase has no words to compare`);
    for (const a of e.accept) if (speechWords(a).length === 0) issues.push(`${at}.accept: "${a.slice(0, 30)}" has no words to compare`);
    // Reading a phrase off the page is not recall, and a recognizer's mishearing must never become a mark.
    if (verify && e.answer.shown) issues.push(`${at}.answer.shown: a verify item can't be read aloud from the page; set shown to false so the phrase is said from memory`);
    if (!e.answer.shown && e.prompt_md.toLowerCase().includes(e.answer.phrase.toLowerCase())) issues.push(`${at}.prompt_md: the prompt contains the phrase to be said from memory`);
  }
  if (e.type === 'dictation') {
    if (speechWords(e.answer.text).length === 0) issues.push(`${at}.answer.text: there is nothing to say`);
    if (e.prompt_md.toLowerCase().includes(e.answer.text.toLowerCase())) issues.push(`${at}.prompt_md: the prompt contains the words to be typed`);
  }
  if (e.rubric.length > 0) issues.push(`${at}.rubric: a ${e.type} item is graded by code and has no rubric`);
  // A sensor can be missing or wrong, so a check that gates a concept always names another way through.
  if (verify && e.alternative_id === null) issues.push(`${at}.alternative_id: a verify item that needs a microphone, a keyboard or a voice must name an alternative exercise`);
  if (e.alternative_id !== null) {
    const alt = all.get(e.alternative_id);
    if (!alt) issues.push(`${at}.alternative_id: there is no exercise "${e.alternative_id}"`);
    else {
      if (alt.id === e.id) issues.push(`${at}.alternative_id: an exercise can't be its own alternative`);
      if (alt.node_id !== e.node_id) issues.push(`${at}.alternative_id: "${alt.id}" is about another concept; the alternative must cover the same one`);
      if (!SENSOR_FREE(alt.type)) issues.push(`${at}.alternative_id: "${alt.id}" is a ${alt.type} item; the alternative must be a question answered in text: no microphone, keyboard, voice, sound, code runner, drawing or upload`);
    }
  }
}

/**
 * Lets an alternative count as "used": it stands in for its owner, in the owner's segment, and is
 * then checked by that segment's rules like any other exercise. Each may stand in for one exercise only.
 */
export function linkAudioAlternatives<S>(exercises: readonly { id: string; type: string }[], usedIn: Map<string, S>, issues: string[]): void {
  for (const e of exercises) {
    if (!isAudioExercise(e) || e.alternative_id === null) continue;
    const segment = usedIn.get(e.id);
    if (usedIn.has(e.alternative_id)) issues.push(`exercises.${e.id}.alternative_id: "${e.alternative_id}" is already used elsewhere in the lesson; an alternative belongs to one exercise only`);
    else if (segment !== undefined) usedIn.set(e.alternative_id, segment);
  }
}

export const AUDIO_CHECKS_SUMMARY =
  'every sing_pitch, rhythm_tap, play_along_mic, play_along_midi, speak_phrase and dictation item can be drawn, played or spoken as written; a from-memory phrase and a dictation are not in their own prompts; every such verify item names an alternative that needs no sensor; none is read aloud from the page as a check';

// ---- Stored answers and receipts ----

const anyResponse = z.discriminatedUnion('type', [...audioResponseSchemas]);
/** A stored response read back as evidence; null when it is not one. */
export function readAudioResponse(value: unknown): AudioResponse | null {
  const parsed = anyResponse.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** What a sound-input answer comes to as the learner's "words" on a receipt: a short description, never raw readings. */
export function audioProduction(response: AudioResponse): string {
  if (response.postponed) return '[left for later]';
  if (response.blank) return '';
  switch (response.type) {
    case 'sing_pitch':
      return `[sung: ${response.frames.length} pitch readings over ${Math.round(response.duration_ms)} ms]`;
    case 'rhythm_tap':
      return `[${response.input === 'mic' ? 'clapped' : 'tapped'}: ${response.onsets_ms.length} onsets]`;
    case 'play_along_mic':
      return `[played to the microphone: ${response.frames.length} pitch readings]`;
    case 'play_along_midi':
      return response.source === 'mic' ? `[played to the microphone: ${response.frames?.length ?? 0} pitch readings]` : `[played (${response.source}): ${response.events.length} notes]`;
    case 'speak_phrase':
      return response.transcript;
    case 'dictation':
      return response.text;
  }
}

/**
 * An answer as the lesson keeps it in its own state and shows it again: without the pitch readings,
 * which can run to thousands. The full evidence is in the stored answer (`attempts`), where the
 * grader reads it; the lesson only needs to say what was given.
 */
export function slimAudioResponse(response: AudioResponse): AudioResponse {
  return 'frames' in response && response.frames ? { ...response, frames: [] } : response;
}

/** The sound-input exercise a stored answer was for; null when the answer is not one. */
export function audioAttemptOf(db: Db, attemptId: string): { exercise: AudioExercise; response: AudioResponse } | null {
  const attempt = db.select().from(attempts).where(eq(attempts.id, attemptId)).get();
  if (!attempt) return null;
  const version = db.select().from(contentVersions).where(eq(contentVersions.id, attempt.contentVersionId)).get();
  // A lesson's exercise, or a placement question answered by sound (`content/stored.ts`).
  const exercise = storedExercise(version?.body, attempt.itemId);
  const response = readAudioResponse(attempt.response);
  return exercise && isAudioExercise(exercise) && response && response.type === exercise.type ? { exercise, response } : null;
}

/**
 * Grades one stored sound-input answer from its evidence. `practice` is graded for feedback only;
 * any other kind gets its receipt, written exactly once. An `ungradable` receipt has no rating, so
 * it never lowers mastery and never moves a schedule (spec/10 §10.9).
 */
export function gradeAudioAttempt(deps: { db: Db; now?: () => number }, attemptId: string, kind: GradeKind, opts: { attemptNo?: number } = {}): GradeAttemptResult {
  const found = audioAttemptOf(deps.db, attemptId);
  if (!found) return { status: 'failed', reason: 'failed', errors: ['That answer is not a sound-input answer, or no longer exists.'] };
  const j: AudioJudgement = judgeAudio(found.exercise, found.response);
  const judged: Judged = { grade: j.grade, modelGrade: j.grade, score: j.score, criteria: [], flags: [] };
  if (kind === 'practice') return { status: 'graded', judged, feedbackLine: j.feedbackLine, ungradableReason: j.ungradableReason, receiptId: null };
  return writeDecidedReceipt(
    deps.db,
    attemptId,
    kind as ReceiptKind,
    { grade: j.grade, score: j.score, feedbackLine: j.feedbackLine, notes: j.notes, ungradableReason: j.ungradableReason, production: audioProduction(found.response) },
    { now: deps.now?.(), attemptNo: opts.attemptNo },
  );
}
