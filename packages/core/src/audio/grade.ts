// Grading a sound-input answer from what the browser measured (spec/09 §9.7: code first).
//
// Code decides the grade; no model is asked. The rule that matters most is spec/10 §10.9: when the
// evidence can't be trusted (noise, nothing heard, a device whose delay was never measured, timing
// that is steady but shifted, a recognizer the learner says misheard them), the answer is
// `ungradable`, with a reason and a fix. That is never a pass and never a miss: it lowers nothing
// and schedules nothing. Only evidence that can be trusted is ever marked wrong.
//
// The server takes the browser's word for what was sensed. That is the spec's own position on
// self-study (spec/10 §10.5): the learner controls their browser.
import type { Grade } from '@pace/db';
import { matchText } from '../grading/normalize';
import { dynamicsOk, midiFraction, scoreMidiFree, scoreMidiStrict, type ExpectedChord } from './midi';
import { centsOff, gateFrames, HOLD_MS, matchPitches, median, medianFilter, readPitch, type PitchFrame, type VoicedFrame } from './pitch';
import { correctTimes, rhythmFraction, scoreRhythm } from './rhythm';
import {
  beatMs,
  beatsOf,
  isOneLine,
  midiOf,
  patternMs,
  rhythmOnsets,
  type AudioExercise,
  type AudioResponse,
  type AudioResponseOfType,
  type DictationExercise,
  type PlayAlongMicExercise,
  type PlayAlongMidiExercise,
  type RhythmTapExercise,
  type SingPitchExercise,
  type SpeakPhraseExercise,
} from './schema';
import { bestDiff, possibleIssues, wholePhraseHeard } from './speech';

export interface AudioJudgement {
  grade: Grade;
  /** From 0 to 1. */
  score: number;
  /** One short sentence for the learner. It never states the key, so it can be shown before the answer is. */
  feedbackLine: string;
  /** Why nothing could be measured, with what to do about it; null when something was. */
  ungradableReason: string | null;
  /** More to read: for speech, the "possible issues to listen for". Never a score. It can quote the key, so it waits for the reveal unless the phrase was on the page. */
  detail: string[];
  /** What the check was, for the receipt. */
  notes: string;
  /** True when the learner did not attempt it (a missing requirement, or their own choice). */
  postponed: boolean;
}

/** Why a measurement was not trusted, and what the learner can do. Each is one reason and one fix. */
export const UNGRADABLE_AUDIO = {
  nothing_recorded: ['Nothing was recorded.', 'Press Start, then sing or play, and press Stop when you are done.'],
  no_clear_note: ['No clear single note could be heard.', 'Sing or play one steady note at a time, closer to the microphone, somewhere quieter.'],
  too_little: ['Too little of the line could be heard to judge it.', 'Play or sing every note, closer to the microphone, then try again.'],
  no_claps: ['No claps or taps were heard.', 'Clap closer to the microphone, or tap the button instead.'],
  too_noisy: ['There was too much other sound to pick out your claps.', 'Try somewhere quieter, or tap the button instead.'],
  not_calibrated: ['The sound delay of this device has not been measured, so timing can’t be judged fairly.', 'Run the short sound check in Settings, then try again.'],
  no_midi_notes: ['No notes arrived from the keyboard.', 'Check that it is plugged in and switched on, then try again.'],
  needs_one_note: ['This piece has chords, and a microphone can only follow one note at a time.', 'Use a MIDI keyboard, or do the other question instead.'],
  no_speech: ['No speech was recognized.', 'Speak a little louder and closer to the microphone, then try again.'],
  misheard: ['You said the recognizer misheard you, so this was not measured.', 'Try again, or answer the other question instead.'],
  read_aloud: ['The recognizer heard different words. That can be the recognizer, not you.', 'Listen for the points below and try again if you like.'],
  unreadable: ['What arrived could not be read.', 'Try again.'],
} as const satisfies Record<string, readonly [string, string]>;
export type UngradableAudio = keyof typeof UNGRADABLE_AUDIO;

const NOT_COUNTED = 'This could not be measured, so it is not counted.';
const none = { detail: [] as string[], postponed: false };

const ungradable = (why: UngradableAudio, extra: Partial<AudioJudgement> = {}): AudioJudgement => ({
  ...none,
  grade: 'ungradable',
  score: 0,
  feedbackLine: NOT_COUNTED,
  ungradableReason: `${UNGRADABLE_AUDIO[why][0]} ${UNGRADABLE_AUDIO[why][1]}`,
  notes: `Not measured: ${why}.`,
  ...extra,
});

/** A steady shift is a device problem (spec/10 §10.9): say how big it was and where to fix it. */
const shifted = (ms: number): AudioJudgement => ({
  ...none,
  grade: 'ungradable',
  score: 0,
  feedbackLine: NOT_COUNTED,
  ungradableReason: `Your timing was steady, but every note landed about ${Math.abs(ms)} ms ${ms > 0 ? 'late' : 'early'}. That usually means the sound delay of this device has changed. Run the short sound check in Settings again, then try again.`,
  notes: `Not measured: steady shift of ${ms} ms.`,
});

const decided = (score: number, lines: { right: string; partial: string; missed: string }, notes: string, opts: { cap?: 'partial'; detail?: string[] } = {}): AudioJudgement => {
  const grade: Grade = score >= 1 && !opts.cap ? 'recalled' : score >= 0.6 ? 'partial' : 'lapsed';
  return { ...none, grade, score: grade === 'recalled' ? 1 : Math.min(score, 0.9), feedbackLine: grade === 'recalled' ? lines.right : grade === 'partial' ? lines.partial : lines.missed, ungradableReason: null, detail: opts.detail ?? [], notes };
};

const blankAnswer = (notes: string): AudioJudgement => ({ ...none, grade: 'lapsed', score: 0, feedbackLine: 'No answer this time.', ungradableReason: null, notes });

const toFrames = (frames: readonly (readonly [number, number, number])[]): PitchFrame[] => frames.map(([t, hz, clarity]) => ({ t, hz, clarity }));
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- sing_pitch ----

function judgeSing(e: SingPitchExercise, r: AudioResponseOfType<'sing_pitch'>): AudioJudgement {
  if (r.frames.length === 0 || r.duration_ms < 300) return ungradable('nothing_recorded');
  const reading = readPitch(toFrames(r.frames));
  const targets = e.answer.notes.map(midiOf);
  const hold = targets.length === 1 ? HOLD_MS.single : HOLD_MS.inLine;
  // Noise, a room, breath: no note held long enough to mean anything.
  if (!reading.notes.some((n) => n.end - n.start >= hold)) return ungradable('no_clear_note');
  const matches = matchPitches(reading.notes, targets, { toleranceCents: e.answer.tolerance_cents, anyOctave: e.answer.any_octave });
  const hits = matches.filter((m) => m.hit).length;
  const notes = `Pitch by code from ${reading.frames} readings (${Math.round(reading.voicedShare * 100)}% clear): ${hits} of ${targets.length} within ${e.answer.tolerance_cents} cents.`;
  const off = (cents: number): string => `${Math.abs(Math.round(cents))} cents ${cents > 0 ? 'above' : 'below'}`;
  if (targets.length === 1) {
    const m = matches[0]!;
    return decided(hits, { right: `That matched, as far as the microphone can tell (${off(m.cents!)} the note at most).`, partial: '', missed: `The note you held was about ${off(m.cents ?? 0)} the one asked for.` }, notes);
  }
  const firstMiss = matches.findIndex((m) => !m.hit);
  const where = firstMiss === -1 ? '' : ` The first one that did not match was note ${firstMiss + 1}.`;
  return decided(hits / targets.length, { right: `All ${targets.length} notes matched, as far as the microphone can tell.`, partial: `${hits} of ${targets.length} notes matched.${where}`, missed: `${hits} of ${targets.length} notes matched.${where}` }, notes);
}

// ---- rhythm_tap ----

/** How long before the first beat a sound can still be the learner's: half a beat, and never more than the widest steady shift looked for. */
const earliestMs = (tempo: number): number => Math.min(400, beatMs(tempo) / 2);

function judgeRhythm(e: RhythmTapExercise, r: AudioResponseOfType<'rhythm_tap'>): AudioJudgement {
  const expected = rhythmOnsets(e.answer.pattern, e.answer.tempo);
  if (r.input === 'mic' && r.onsets_ms.length === 0) return ungradable('no_claps');
  // Timing is only ever scored with this device's measured delay taken off (spec/10 §10.2).
  if (r.latency_ms === null) return ungradable('not_calibrated');
  if (r.input === 'mic' && r.onsets_ms.length > expected.length * 3 + 4) return ungradable('too_noisy');
  // The count-in's own clicks reach the microphone too. Anything it heard more than half a beat before the first beat is the count, not the learner.
  const corrected = correctTimes(r.onsets_ms, r.latency_ms).filter((t) => r.input !== 'mic' || t >= -earliestMs(e.answer.tempo));
  const score = scoreRhythm(expected, corrected, { toleranceMs: e.answer.tolerance_ms, windowMs: patternMs(e.answer.pattern, e.answer.tempo) });
  if (score.steadyShift !== null) return shifted(score.steadyShift);
  const extra = score.extras > 0 ? ` There ${score.extras === 1 ? 'was' : 'were'} also ${plural(score.extras, 'extra one')}.` : '';
  const line = `${score.hits} of ${score.expected} beats were in time.${extra}`;
  return decided(
    rhythmFraction(score),
    { right: `All ${score.expected} beats were in time (within ${e.answer.tolerance_ms} ms).`, partial: line, missed: line },
    `Rhythm by code (${r.input}), delay ${Math.round(r.latency_ms)} ms taken off: ${score.hits} of ${score.expected} within ${e.answer.tolerance_ms} ms, ${score.extras} extra.`,
  );
}

// ---- play_along_mic ----

interface TimedNote {
  midi: number;
  start: number;
  end: number;
}

function timedNotes(notes: readonly { pitch: string | null; duration: string }[], tempo: number): TimedNote[] {
  const out: TimedNote[] = [];
  let at = 0;
  for (const n of notes) {
    const length = beatsOf(n.duration) * beatMs(tempo);
    if (n.pitch) out.push({ midi: midiOf(n.pitch), start: at, end: at + length });
    at += length;
  }
  return out;
}

/** One line of single notes against pitch readings whose times are already corrected for the device's delay. */
function judgeLine(expected: readonly TimedNote[], voiced: readonly VoicedFrame[], opts: { toleranceMs: number; toleranceCents: number; anyOctave: boolean }): AudioJudgement {
  // A note is "on pitch" a little more loosely when looking for where it began than when judging it.
  const near = (f: VoicedFrame, midi: number, cents: number) => Math.abs(centsOff(f.midi, midi, opts.anyOctave)) <= cents;
  const errors: number[] = [];
  let hits = 0;
  let pitchRight = 0;
  let heard = 0;
  for (const note of expected) {
    const inside = voiced.filter((f) => f.t >= note.start + (note.end - note.start) * 0.25 && f.t < note.end);
    if (inside.length >= 2) heard++;
    const pitchOk = inside.length >= 2 && Math.abs(centsOff(median(inside.map((f) => f.midi)), note.midi, opts.anyOctave)) <= opts.toleranceCents;
    if (pitchOk) pitchRight++;
    // Where the note began: the first reading on this pitch that is a new sound, not the sound just before it carrying on.
    // (The reading before it is looked up in everything that was heard, so a note still sounding from before the window is not taken for a new one.)
    const first = voiced.find(
      (f, at) =>
        f.t >= note.start - opts.toleranceMs * 3 &&
        f.t < note.end &&
        near(f, note.midi, Math.max(opts.toleranceCents, 60)) &&
        !(at > 0 && f.t - voiced[at - 1]!.t < 80 && Math.abs(voiced[at - 1]!.midi - f.midi) < 0.8),
    );
    const error = first ? first.t - note.start : null;
    if (pitchOk && error !== null) errors.push(error);
    // A note counts only when its beginning was heard and was in time. A pitch that was simply there, with no beginning to measure, is not a hit.
    if (pitchOk && error !== null && Math.abs(error) <= opts.toleranceMs) hits++;
  }
  // Sound for fewer than half the notes: a microphone that lost the player can't be told from a player who stopped, so nothing is judged.
  if (heard * 2 < expected.length) return ungradable('too_little');
  // Every pitch right, every note late or early by about the same amount: the device, not the player.
  if (pitchRight === expected.length && errors.length >= 3 && hits < expected.length) {
    const shift = median(errors);
    if (Math.abs(shift) > opts.toleranceMs * 0.75 && Math.max(...errors) - Math.min(...errors) <= opts.toleranceMs) return shifted(Math.round(shift));
  }
  const line = `${hits} of ${expected.length} notes were right and in time${pitchRight > hits ? ` (${pitchRight - hits} had the right pitch at the wrong moment)` : ''}.`;
  return decided(
    expected.length === 0 ? 0 : hits / expected.length,
    { right: `All ${expected.length} notes were right and in time, as far as the microphone can tell.`, partial: line, missed: line },
    `Play-along by code from the microphone: ${hits} of ${expected.length} notes within ${opts.toleranceCents} cents and ${opts.toleranceMs} ms.`,
  );
}

function judgeMicLine(notes: readonly { pitch: string | null; duration: string }[], answer: { tempo: number; tolerance_ms: number; tolerance_cents: number; any_octave: boolean }, frames: readonly (readonly [number, number, number])[], latencyMs: number | null): AudioJudgement {
  if (frames.length === 0) return ungradable('nothing_recorded');
  if (latencyMs === null) return ungradable('not_calibrated');
  // What was heard more than half a beat before the first beat is the count-in reaching the microphone, not the player.
  const voiced = medianFilter(gateFrames(toFrames(frames)))
    .map((f) => ({ ...f, t: f.t - latencyMs }))
    .filter((f) => f.t >= -earliestMs(answer.tempo));
  if (voiced.length < 3) return ungradable('no_clear_note');
  return judgeLine(timedNotes(notes, answer.tempo), voiced, { toleranceMs: answer.tolerance_ms, toleranceCents: answer.tolerance_cents, anyOctave: answer.any_octave });
}

const judgePlayMic = (e: PlayAlongMicExercise, r: AudioResponseOfType<'play_along_mic'>): AudioJudgement => judgeMicLine(e.answer.notes, e.answer, r.frames, r.latency_ms);

// ---- play_along_midi ----

export function expectedChords(events: readonly { notes: readonly string[]; duration: string }[], tempo: number): ExpectedChord[] {
  const out: ExpectedChord[] = [];
  let at = 0;
  for (const event of events) {
    if (event.notes.length > 0) out.push({ at, notes: event.notes.map(midiOf) });
    at += beatsOf(event.duration) * beatMs(tempo);
  }
  return out;
}

function judgePlayMidi(e: PlayAlongMidiExercise, r: AudioResponseOfType<'play_along_midi'>): AudioJudgement {
  if (r.source === 'mic') {
    // The fallback where the browser has no Web MIDI (spec/10 §10.3). One note at a time only.
    if (!isOneLine(e)) return ungradable('needs_one_note');
    const line = e.answer.events.map((event) => ({ pitch: event.notes[0] ?? null, duration: event.duration }));
    return judgeMicLine(line, { tempo: e.answer.tempo, tolerance_ms: e.answer.tolerance_ms, tolerance_cents: 50, any_octave: true }, r.frames ?? [], r.latency_ms);
  }
  if (r.events.length === 0) return ungradable('no_midi_notes');
  const expected = expectedChords(e.answer.events, e.answer.tempo);
  const strict = e.answer.timing === 'strict';
  let played = [...r.events].sort((a, b) => a.t_ms - b.t_ms);
  if (strict && r.source === 'device') {
    if (r.latency_ms === null) return ungradable('not_calibrated');
    played = played.map((n) => ({ ...n, t_ms: n.t_ms - r.latency_ms! }));
  } else if (strict) {
    // A file has no shared clock with the count: its first note is lined up with the first note asked for.
    const shift = played[0]!.t_ms - (expected[0]?.at ?? 0);
    played = played.map((n) => ({ ...n, t_ms: n.t_ms - shift }));
  }
  const score = strict ? scoreMidiStrict(expected, played, e.answer.tolerance_ms) : scoreMidiFree(expected, played);
  if (strict && r.source === 'device' && score.hits < score.expected && score.extras === 0 && played.length === score.expected && expected.length >= 3) {
    // Every right note there, all late or early together: the device's delay, not the player.
    const pool = [...played];
    const offsets: number[] = [];
    for (const want of expected.flatMap((chord) => chord.notes.map((midi) => ({ midi, at: chord.at })))) {
      const nearest = pool.filter((n) => n.midi === want.midi).sort((a, b) => Math.abs(a.t_ms - want.at) - Math.abs(b.t_ms - want.at))[0];
      if (!nearest) break;
      pool.splice(pool.indexOf(nearest), 1);
      offsets.push(nearest.t_ms - want.at);
    }
    if (offsets.length === score.expected) {
      const shift = median(offsets);
      if (Math.abs(shift) > e.answer.tolerance_ms * 0.75 && Math.abs(shift) <= 400 && offsets.every((o) => Math.abs(o - shift) <= e.answer.tolerance_ms / 2)) return shifted(Math.round(shift));
    }
  }
  const dynamics = dynamicsOk(score, e.answer.dynamics);
  const allRight = score.hits === score.expected && score.extras === 0 && score.mistimed === 0;
  const parts = [`${score.hits} of ${plural(score.expected, 'note')} ${strict ? 'were right and in time' : 'were right'}`];
  if (score.mistimed > 0) parts.push(`${plural(score.mistimed, 'right note')} came at the wrong moment`);
  if (score.extras > 0) parts.push(`${plural(score.extras, 'extra note')}`);
  const line = `${parts.join('; ')}.`;
  const touch = dynamics === null ? ' This keyboard does not report how hard the keys are pressed, so loudness was not checked.' : '';
  const notes = `MIDI by code (${r.source}, ${e.answer.timing}): ${score.hits} of ${score.expected} notes, ${score.mistimed} mistimed, ${score.extras} extra, mean key speed ${score.meanVelocity ?? 'n/a'}.`;
  if (allRight && dynamics === false) {
    return decided(0.8, { right: '', partial: `Every note was right${strict ? ' and in time' : ''}, but it was meant to be played ${e.answer.dynamics === 'soft' ? 'softly' : 'firmly'} (your keys averaged ${score.meanVelocity} of 127).`, missed: '' }, notes, { cap: 'partial' });
  }
  return decided(allRight ? 1 : Math.min(midiFraction(score), 0.9), { right: `Every note was right${strict ? ' and in time' : ''}.${touch}`, partial: line, missed: line }, notes);
}

// ---- speak_phrase ----

function judgeSpeak(e: SpeakPhraseExercise, r: AudioResponseOfType<'speak_phrase'>): AudioJudgement {
  if (r.misheard) return ungradable('misheard');
  if (!r.transcript.trim()) return ungradable('no_speech');
  const { diff } = bestDiff([e.answer.phrase, ...e.accept], r.transcript);
  const detail = possibleIssues(diff, r.timing);
  const notes = `Speech by code: the transcript (${r.engine}) against the phrase, ${diff.matched} of ${diff.total} words.`;
  if (wholePhraseHeard(diff)) return { ...decided(1, { right: 'The recognizer heard the whole phrase.', partial: '', missed: '' }, notes), detail };
  // Read aloud from the page: nothing was recalled, and a recognizer's mishearing is not a mark (spec/10 §10.4).
  if (e.answer.shown) return ungradable('read_aloud', { detail, notes });
  const line = `The recognizer heard ${diff.matched} of the ${plural(diff.total, 'word')}.`;
  return decided(diff.total === 0 ? 0 : diff.matched / diff.total, { right: '', partial: line, missed: line }, notes, { cap: 'partial', detail });
}

// ---- dictation ----

function judgeDictation(e: DictationExercise, r: AudioResponseOfType<'dictation'>): AudioJudgement {
  const match = matchText(r.text, [e.answer.text, ...e.accept]);
  const notes = `Dictation by code: the typed text against what was spoken (${match}).`;
  if (match === 'exact') return decided(1, { right: 'That is what was said.', partial: '', missed: '' }, notes);
  // An accent or a slip of the keys: the sentence was heard right.
  if (match === 'accent' || match === 'typo') return decided(1, { right: 'That is what was said. Check the spelling against the answer below.', partial: '', missed: '' }, notes);
  const diff = bestDiff([e.answer.text, ...e.accept], r.text).diff;
  // Every word there, give or take accents and punctuation: the sentence was heard right.
  if (wholePhraseHeard(diff)) return decided(1, { right: 'That is what was said. Check the accents and punctuation against the answer below.', partial: '', missed: '' }, notes);
  const line = `${diff.matched} of the ${plural(diff.total, 'word')} matched what was said.`;
  return decided(diff.total === 0 ? 0 : diff.matched / diff.total, { right: '', partial: line, missed: line }, notes, { cap: 'partial' });
}

/** What a learner is told when they leave a sound-input question for later. */
export const POSTPONED_LINE = 'Left for later, so it was not measured. It does not count against you.';

/**
 * Turns one answer into a grade. Evidence that can be trusted is right, partly right or a miss;
 * anything else is `ungradable` with a reason and a fix.
 */
export function judgeAudio(e: AudioExercise, response: AudioResponse): AudioJudgement {
  if (response.type !== e.type) return ungradable('unreadable');
  if (response.postponed) {
    const reason = response.postponed.reason.trim() || POSTPONED_LINE;
    return { ...none, grade: 'ungradable', score: 0, feedbackLine: POSTPONED_LINE, ungradableReason: reason, notes: `Not measured: ${response.postponed.need ? `missing ${response.postponed.need}` : 'left for later'}.`, postponed: true };
  }
  if (response.blank) return blankAnswer('No answer given.');
  switch (e.type) {
    case 'sing_pitch':
      return judgeSing(e, response as AudioResponseOfType<'sing_pitch'>);
    case 'rhythm_tap':
      return judgeRhythm(e, response as AudioResponseOfType<'rhythm_tap'>);
    case 'play_along_mic':
      return judgePlayMic(e, response as AudioResponseOfType<'play_along_mic'>);
    case 'play_along_midi':
      return judgePlayMidi(e, response as AudioResponseOfType<'play_along_midi'>);
    case 'speak_phrase':
      return judgeSpeak(e, response as AudioResponseOfType<'speak_phrase'>);
    case 'dictation':
      return judgeDictation(e, response as AudioResponseOfType<'dictation'>);
  }
}
