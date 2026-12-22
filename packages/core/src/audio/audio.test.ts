import { describe, expect, it } from 'vitest';
import { missingRequirement, missingRequirements, NO_CALIBRATION, NO_CONSENTS, requirementsOf, summarizeDevice, type DeviceRecord } from './capabilities';
import { checkAudioExercise, checkPromptKeepsItsAnswer, linkAudioAlternatives, publicAudio, audioAnswerText } from './exercise';
import { fakeAudioResponse, heldFrames, noiseFrames } from './fake';
import { judgeAudio } from './grade';
import { groupChords, scoreMidiFree, scoreMidiStrict } from './midi';
import { gateFrames, hzToMidi, matchPitches, medianFilter, midiToHz, readPitch, segmentNotes } from './pitch';
import { correctTimes, scoreRhythm } from './rhythm';
import { lessonExerciseSchema, lessonResponseSchema } from '../code/schema';
import { midiName, midiOf, patternMs, rhythmOnsets, type AudioExercise, type AudioResponseOfType } from './schema';
import { bestDiff, chooseSttEngine, diffWords, pickVoice, possibleIssues, speechWords, voicesByLanguage, wholePhraseHeard } from './speech';

const shared = {
  node_id: 'n1',
  difficulty: 3,
  prompt_md: 'Do it.',
  assets: [],
  accept: [],
  rubric: [],
  hints: [],
  explanation_md: '',
  distractor_feedback: [],
  misconception_tags: [],
  solicit_explanation: false,
  sources: [],
  est_minutes: 1,
  alternative_id: null,
};
const sing: Extract<AudioExercise, { type: 'sing_pitch' }> = { ...shared, id: 'e1', type: 'sing_pitch', reference: true, answer: { notes: ['A3'], tolerance_cents: 50, any_octave: true } };
const rhythm: Extract<AudioExercise, { type: 'rhythm_tap' }> = { ...shared, id: 'e2', type: 'rhythm_tap', answer: { pattern: ['q', 'q', 'e', 'e', 'q'], tempo: 100, tolerance_ms: 80, count_in_beats: 4 } };
const micLine: Extract<AudioExercise, { type: 'play_along_mic' }> = {
  ...shared,
  id: 'e3',
  type: 'play_along_mic',
  answer: { notes: [{ pitch: 'C4', duration: 'q' }, { pitch: 'D4', duration: 'q' }, { pitch: 'E4', duration: 'q' }, { pitch: 'C4', duration: 'q' }], tempo: 80, tolerance_ms: 100, tolerance_cents: 50, any_octave: false, count_in_beats: 4 },
};
const midi: Extract<AudioExercise, { type: 'play_along_midi' }> = {
  ...shared,
  id: 'e4',
  type: 'play_along_midi',
  answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }, { notes: ['G4'], duration: 'q' }, { notes: ['C4', 'E4', 'G4'], duration: 'h' }], tempo: 90, timing: 'strict', tolerance_ms: 90, dynamics: 'any', count_in_beats: 4 },
};
const speak: Extract<AudioExercise, { type: 'speak_phrase' }> = { ...shared, id: 'e5', type: 'speak_phrase', prompt_md: 'Say “good morning” in Spanish.', answer: { phrase: 'Buenos días', language: 'es-ES', shown: false } };
const dictation: Extract<AudioExercise, { type: 'dictation' }> = { ...shared, id: 'e6', type: 'dictation', prompt_md: 'Type what you hear.', answer: { text: '¿Dónde está la estación?', language: 'es-ES' } };

describe('the schemas', () => {
  it('takes every sound-input type as a lesson exercise and its evidence as a lesson response', () => {
    for (const e of [sing, rhythm, micLine, midi, speak, dictation]) {
      expect(lessonExerciseSchema.safeParse(e).success, e.type).toBe(true);
      expect(lessonResponseSchema.safeParse(fakeAudioResponse(e)).success, e.type).toBe(true);
    }
  });

  it('refuses a rhythm step that is not a note length and a pitch that is not a pitch', () => {
    expect(lessonExerciseSchema.safeParse({ ...rhythm, answer: { ...rhythm.answer, pattern: ['q', 'x'] } }).success).toBe(false);
    expect(lessonExerciseSchema.safeParse({ ...sing, answer: { ...sing.answer, notes: ['H2'] } }).success).toBe(false);
    expect(lessonExerciseSchema.safeParse({ ...speak, answer: { ...speak.answer, language: 'not a tag!' } }).success).toBe(false);
  });

  it('works out time and pitch names', () => {
    expect(rhythmOnsets(['q', 'rq', 'e', 'e', 'h'], 120)).toEqual([0, 1000, 1250, 1500]);
    expect(patternMs(['q', 'rq', 'e', 'e', 'h'], 120)).toBe(2500);
    expect(midiOf('C4')).toBe(60);
    expect(midiOf('A4')).toBe(69);
    expect(midiOf('Bb3')).toBe(58);
    expect(midiName(69)).toBe('A4');
    expect(hzToMidi(midiToHz(57))).toBeCloseTo(57, 6);
  });
});

describe('pitch readings', () => {
  it('drops unclear readings and readings outside a singable range', () => {
    const frames = [
      { t: 0, hz: 220, clarity: 0.98 },
      { t: 20, hz: 220, clarity: 0.5 },
      { t: 40, hz: 30, clarity: 0.99 },
      { t: 60, hz: 5000, clarity: 0.99 },
      { t: 80, hz: 221, clarity: 0.95 },
    ];
    expect(gateFrames(frames).map((f) => f.t)).toEqual([0, 80]);
  });

  it('outvotes a single octave jump', () => {
    const frames = heldFrames(57, 0, 400).map(([t, hz, clarity], i) => ({ t, hz: i === 7 ? hz * 2 : hz, clarity }));
    const smoothed = medianFilter(gateFrames(frames));
    expect(smoothed.every((f) => Math.abs(f.midi - 57) < 0.01)).toBe(true);
    expect(segmentNotes(smoothed)).toHaveLength(1);
  });

  it('groups readings into held notes and splits on a gap or a new pitch', () => {
    const frames = [...heldFrames(60, 0, 400), ...heldFrames(64, 400, 400), ...heldFrames(64, 1200, 300)].map(([t, hz, clarity]) => ({ t, hz, clarity }));
    const notes = readPitch(frames).notes;
    expect(notes.map((n) => Math.round(n.midi))).toEqual([60, 64, 64]);
    expect(notes[0]!.end - notes[0]!.start).toBeGreaterThanOrEqual(300);
  });

  it('matches sung notes to targets in order, in any octave when asked', () => {
    const notes = readPitch([...heldFrames(48, 0, 500), ...heldFrames(52, 600, 500)].map(([t, hz, clarity]) => ({ t, hz, clarity }))).notes;
    expect(matchPitches(notes, [60, 64], { toleranceCents: 50, anyOctave: true }).map((m) => m.hit)).toEqual([true, true]);
    expect(matchPitches(notes, [60, 64], { toleranceCents: 50, anyOctave: false }).map((m) => m.hit)).toEqual([false, false]);
    // The order matters: the second target can't be met by a note sung before the first.
    expect(matchPitches(notes, [64, 60], { toleranceCents: 50, anyOctave: true }).map((m) => m.hit)).toEqual([true, false]);
  });
});

describe('grading singing', () => {
  it('passes a held note within tolerance and says it is the microphone’s view', () => {
    const j = judgeAudio(sing, fakeAudioResponse(sing));
    expect(j).toMatchObject({ grade: 'recalled', score: 1, ungradableReason: null });
    expect(j.feedbackLine).toContain('as far as the microphone can tell');
  });

  it('accepts 30 cents off and refuses 80 cents off', () => {
    const at = (cents: number): AudioResponseOfType<'sing_pitch'> => ({ type: 'sing_pitch', frames: heldFrames(57 + cents / 100, 0, 700), duration_ms: 700 });
    expect(judgeAudio(sing, at(30)).grade).toBe('recalled');
    expect(judgeAudio(sing, at(-30)).grade).toBe('recalled');
    const miss = judgeAudio(sing, at(80));
    expect(miss.grade).toBe('lapsed');
    expect(miss.feedbackLine).toContain('80 cents above the one asked for');
    expect(miss.feedbackLine).not.toContain('A3');
  });

  it('marks a clearly wrong note as a miss: that evidence can be trusted', () => {
    expect(judgeAudio(sing, fakeAudioResponse(sing, { wrong: true })).grade).toBe('lapsed');
  });

  it('returns ungradable, with a reason and a fix, for noise', () => {
    const j = judgeAudio(sing, { type: 'sing_pitch', frames: noiseFrames(2000), duration_ms: 2000 });
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toContain('No clear single note could be heard.');
    expect(j.ungradableReason).toContain('closer to the microphone');
  });

  it('returns ungradable for nothing recorded and for a note too short to mean anything', () => {
    expect(judgeAudio(sing, { type: 'sing_pitch', frames: [], duration_ms: 0 }).grade).toBe('ungradable');
    expect(judgeAudio(sing, { type: 'sing_pitch', frames: heldFrames(57, 0, 120), duration_ms: 900 }).grade).toBe('ungradable');
  });

  it('grades a line of notes by how many matched', () => {
    const line = { ...sing, answer: { ...sing.answer, notes: ['C4', 'E4', 'G4'] } };
    expect(judgeAudio(line, fakeAudioResponse(line)).grade).toBe('recalled');
    const two = judgeAudio(line, { type: 'sing_pitch', frames: [...heldFrames(60, 0, 700), ...heldFrames(64, 900, 700), ...heldFrames(70, 1800, 700)], duration_ms: 2700 });
    expect(two).toMatchObject({ grade: 'partial' });
    expect(two.feedbackLine).toContain('2 of 3');
  });
});

describe('scoring a rhythm', () => {
  const expected = rhythmOnsets(rhythm.answer.pattern, rhythm.answer.tempo);
  const window = patternMs(rhythm.answer.pattern, rhythm.answer.tempo);

  it('hits every beat played in time', () => {
    const s = scoreRhythm(expected, expected.map((t, i) => t + (i % 2 ? 25 : -30)), { toleranceMs: 80, windowMs: window });
    expect(s).toMatchObject({ hits: 5, expected: 5, extras: 0, steadyShift: null });
  });

  it('takes the device’s delay off before scoring', () => {
    const late = expected.map((t) => t + 180);
    expect(scoreRhythm(expected, late, { toleranceMs: 80, windowMs: window }).hits).toBe(0);
    expect(scoreRhythm(expected, correctTimes(late, 180), { toleranceMs: 80, windowMs: window }).hits).toBe(5);
  });

  it('sees a steady shift for what it is', () => {
    expect(scoreRhythm(expected, expected.map((t) => t + 150), { toleranceMs: 80, windowMs: window }).steadyShift).toBe(150);
    // Uneven playing is not a steady shift.
    expect(scoreRhythm(expected, expected.map((t, i) => t + (i % 2 ? 150 : -120)), { toleranceMs: 80, windowMs: window }).steadyShift).toBeNull();
  });

  it('sees a steady shift even when it is more than half the gap between beats', () => {
    // Every onset 300 ms early, beats 500 ms apart: pairing each beat with its nearest onset would pair it with its neighbor's.
    const s = scoreRhythm([0, 500, 1000], [-300, 200, 700], { toleranceMs: 60, windowMs: 1500 });
    expect(s.steadyShift).toBe(-300);
    expect(scoreRhythm([0, 500, 1000], [280, 780, 1280], { toleranceMs: 60, windowMs: 1500 }).steadyShift).toBe(280);
    // Not when an onset is missing, and not past the widest shift looked for.
    expect(scoreRhythm([0, 500, 1000], [-300, 200], { toleranceMs: 60, windowMs: 1500 }).steadyShift).toBeNull();
    expect(scoreRhythm([0, 500, 1000], [450, 950, 1450], { toleranceMs: 60, windowMs: 1500 }).steadyShift).toBeNull();
  });

  it('counts extras and misses', () => {
    const s = scoreRhythm(expected, [expected[0]!, expected[1]!, expected[1]! + 200, expected[4]!], { toleranceMs: 80, windowMs: window });
    expect(s).toMatchObject({ hits: 3, extras: 1 });
  });
});

describe('grading a rhythm', () => {
  it('passes a rhythm tapped in time on a calibrated device, with and without delay', () => {
    expect(judgeAudio(rhythm, fakeAudioResponse(rhythm)).grade).toBe('recalled');
    expect(judgeAudio(rhythm, fakeAudioResponse(rhythm, { delayMs: 140 })).grade).toBe('recalled');
  });

  it('is ungradable when the delay was never measured: timing is not judged without it', () => {
    const j = judgeAudio(rhythm, fakeAudioResponse(rhythm, { latencyMs: null }));
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toContain('has not been measured');
    expect(j.ungradableReason).toContain('sound check');
  });

  it('is ungradable, not a miss, when everything is steadily late: the stored delay is wrong', () => {
    const j = judgeAudio(rhythm, fakeAudioResponse(rhythm, { delayMs: 140, latencyMs: 0 }));
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toContain('140 ms late');
  });

  it('marks missing beats as a miss and most beats as partly right', () => {
    expect(judgeAudio(rhythm, fakeAudioResponse(rhythm, { wrong: true })).grade).toBe('lapsed');
    const onsets = rhythmOnsets(rhythm.answer.pattern, rhythm.answer.tempo);
    const most = judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: [onsets[0]!, onsets[1]!, onsets[2]! + 300, onsets[3]!, onsets[4]!], input: 'tap', latency_ms: 0 });
    // Four in time and one stray: three fifths, which is partly right.
    expect(most.grade).toBe('partial');
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: onsets.slice(0, 2), input: 'tap', latency_ms: 0 }).grade).toBe('lapsed');
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: onsets.slice(0, 4), input: 'tap', latency_ms: 0 }).grade).toBe('partial');
  });

  it('does not take the count-in reaching the microphone for the learner’s claps', () => {
    const beats = rhythmOnsets(rhythm.answer.pattern, rhythm.answer.tempo);
    // The four count-in clicks, heard 40 ms late like everything else, then the rhythm itself.
    const countIn = [-2400, -1800, -1200, -600].map((t) => t + 40);
    const heard = [...countIn, ...beats.map((t) => t + 40)];
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: heard, input: 'mic', latency_ms: 40 })).toMatchObject({ grade: 'recalled' });
    // With only the count-in heard and no claps, nothing is in time: a miss is not invented, and neither is a pass.
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: countIn, input: 'mic', latency_ms: 40 }).grade).toBe('lapsed');
  });

  it('is ungradable when the microphone heard nothing, or far too much', () => {
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: [], input: 'mic', latency_ms: 40 }).ungradableReason).toContain('No claps or taps were heard.');
    const noise = Array.from({ length: 40 }, (_, i) => i * 70);
    expect(judgeAudio(rhythm, { type: 'rhythm_tap', onsets_ms: noise, input: 'mic', latency_ms: 40 }).ungradableReason).toContain('too much other sound');
  });
});

describe('grading play-along on a microphone', () => {
  it('passes the right notes in time, with the delay taken off', () => {
    expect(judgeAudio(micLine, fakeAudioResponse(micLine)).grade).toBe('recalled');
    expect(judgeAudio(micLine, fakeAudioResponse(micLine, { delayMs: 120 })).grade).toBe('recalled');
  });

  it('marks wrong notes as a miss and a steady shift as not measured', () => {
    expect(judgeAudio(micLine, fakeAudioResponse(micLine, { wrong: true })).grade).toBe('lapsed');
    expect(judgeAudio(micLine, fakeAudioResponse(micLine, { delayMs: 160, latencyMs: 0 })).grade).toBe('ungradable');
  });

  it('is ungradable, not a miss, when only a scrap of the line was heard', () => {
    // Three clear readings, 42 ms of sound, in a line that lasts three seconds.
    const scrap = judgeAudio(micLine, { type: 'play_along_mic', frames: heldFrames(60, 125, 60), latency_ms: 0 });
    expect(scrap.grade).toBe('ungradable');
    expect(scrap.ungradableReason).toContain('Too little of the line could be heard to judge it.');
    // One note of four is still too little; two of four is enough to judge, and is judged.
    expect(judgeAudio(micLine, { type: 'play_along_mic', frames: heldFrames(60, 0, 690), latency_ms: 0 }).grade).toBe('ungradable');
    expect(judgeAudio(micLine, { type: 'play_along_mic', frames: [...heldFrames(60, 0, 690), ...heldFrames(62, 750, 690)], latency_ms: 0 }).grade).toBe('lapsed');
  });

  it('gives no credit for a note whose beginning was not heard: one held note is not two', () => {
    // C4 then the C above, any octave accepted. Holding the first C through both is one note, not two.
    const octaves = { ...micLine, answer: { ...micLine.answer, any_octave: true, notes: [{ pitch: 'C4', duration: 'q' as const }, { pitch: 'C5', duration: 'q' as const }, { pitch: 'E4', duration: 'q' as const }] } };
    const held = judgeAudio(octaves, { type: 'play_along_mic', frames: [...heldFrames(60, 0, 1440), ...heldFrames(64, 1500, 690)], latency_ms: 0 });
    expect(held.grade).not.toBe('recalled');
    expect(held.feedbackLine).toContain('2 of 3 notes');
    // Played as two notes, it is two.
    expect(judgeAudio(octaves, { type: 'play_along_mic', frames: [...heldFrames(60, 0, 690), ...heldFrames(72, 750, 690), ...heldFrames(64, 1500, 690)], latency_ms: 0 }).grade).toBe('recalled');
  });

  it('ignores what the microphone heard of the count-in before a line', () => {
    const live = fakeAudioResponse(micLine) as AudioResponseOfType<'play_along_mic'>;
    // A count-in click is a short high tone; here it even has the pitch of the first note.
    const echo = heldFrames(60, -750, 60);
    expect(judgeAudio(micLine, { ...live, frames: [...echo, ...live.frames] }).grade).toBe('recalled');
  });

  it('is ungradable for noise and for a device that was never calibrated', () => {
    expect(judgeAudio(micLine, { type: 'play_along_mic', frames: noiseFrames(3000), latency_ms: 40 }).ungradableReason).toContain('No clear single note');
    expect(judgeAudio(micLine, fakeAudioResponse(micLine, { latencyMs: null })).ungradableReason).toContain('has not been measured');
  });
});

describe('scoring MIDI', () => {
  const chords = [
    { at: 0, notes: [60] },
    { at: 500, notes: [64] },
    { at: 1000, notes: [60, 64, 67] },
  ];
  const note = (t_ms: number, m: number, velocity = 70) => ({ t_ms, midi: m, velocity });

  it('scores notes and timing with the count', () => {
    const played = [note(10, 60), note(520, 64), note(990, 60), note(1005, 64), note(1012, 67)];
    expect(scoreMidiStrict(chords, played, 80)).toMatchObject({ expected: 5, hits: 5, extras: 0, mistimed: 0 });
  });

  it('tells a right note at the wrong moment from a wrong note', () => {
    const played = [note(0, 60), note(800, 64), note(1000, 60), note(1000, 64), note(1000, 66)];
    expect(scoreMidiStrict(chords, played, 80)).toMatchObject({ hits: 3, mistimed: 1, extras: 1 });
  });

  it('groups notes that begin together into chords', () => {
    expect(groupChords([note(0, 60), note(30, 64), note(400, 67)]).map((g) => g.length)).toEqual([2, 1]);
  });

  it('scores the right notes in the right order at any speed', () => {
    const slow = [note(0, 60), note(2000, 64), note(5000, 60), note(5020, 64), note(5040, 67)];
    expect(scoreMidiFree(chords, slow)).toMatchObject({ hits: 5, extras: 0 });
    const swapped = [note(0, 64), note(2000, 60), note(5000, 60), note(5020, 64), note(5040, 67)];
    expect(scoreMidiFree(chords, swapped).hits).toBe(4);
  });

  it('reports the mean key speed and whether the keyboard senses touch', () => {
    expect(scoreMidiStrict(chords, [note(0, 60, 30), note(500, 64, 50), note(1000, 60, 40), note(1000, 64, 40), note(1000, 67, 40)], 80)).toMatchObject({ meanVelocity: 40, velocitySensitive: true });
    expect(scoreMidiStrict(chords, [note(0, 60, 100), note(500, 64, 100), note(1000, 60, 100)], 80).velocitySensitive).toBe(false);
  });
});

describe('grading MIDI play-along', () => {
  it('passes the piece played in time, and takes the delay off', () => {
    expect(judgeAudio(midi, fakeAudioResponse(midi)).grade).toBe('recalled');
    expect(judgeAudio(midi, fakeAudioResponse(midi, { delayMs: 110 })).grade).toBe('recalled');
  });

  it('marks wrong notes as a miss', () => {
    const j = judgeAudio(midi, fakeAudioResponse(midi, { wrong: true }));
    expect(j.grade).toBe('lapsed');
    expect(j.feedbackLine).toContain('of 6 notes');
  });

  it('is ungradable when nothing arrived, when the delay was never measured, and when everything is steadily late', () => {
    expect(judgeAudio(midi, { type: 'play_along_midi', events: [], source: 'device', latency_ms: 0 }).ungradableReason).toContain('No notes arrived from the keyboard.');
    expect(judgeAudio(midi, fakeAudioResponse(midi, { latencyMs: null })).ungradableReason).toContain('has not been measured');
    expect(judgeAudio(midi, fakeAudioResponse(midi, { delayMs: 150, latencyMs: 0 })).ungradableReason).toContain('150 ms late');
  });

  it('lines a MIDI file up by its first note, since a file has no shared clock', () => {
    const live = fakeAudioResponse(midi) as AudioResponseOfType<'play_along_midi'>;
    const file: AudioResponseOfType<'play_along_midi'> = { ...live, source: 'file', latency_ms: null, events: live.events.map((n) => ({ ...n, t_ms: n.t_ms + 4321 })) };
    expect(judgeAudio(midi, file).grade).toBe('recalled');
  });

  it('checks loudness where the keyboard reports it, and says so where it does not', () => {
    const soft = { ...midi, answer: { ...midi.answer, dynamics: 'soft' as const } };
    expect(judgeAudio(soft, fakeAudioResponse(soft)).grade).toBe('recalled');
    const live = fakeAudioResponse(soft) as AudioResponseOfType<'play_along_midi'>;
    const hard = judgeAudio(soft, { ...live, events: live.events.map((n, i) => ({ ...n, velocity: 110 + (i % 3) })) });
    expect(hard.grade).toBe('partial');
    expect(hard.feedbackLine).toContain('meant to be played softly');
    const flat = judgeAudio(soft, { ...live, events: live.events.map((n) => ({ ...n, velocity: 100 })) });
    expect(flat.grade).toBe('recalled');
    expect(flat.feedbackLine).toContain('does not report how hard');
  });

  it('accepts free timing at any speed', () => {
    const free = { ...midi, answer: { ...midi.answer, timing: 'free' as const } };
    const live = fakeAudioResponse(free) as AudioResponseOfType<'play_along_midi'>;
    expect(judgeAudio(free, { ...live, latency_ms: null, events: live.events.map((n) => ({ ...n, t_ms: n.t_ms * 3 })) }).grade).toBe('recalled');
  });

  it('lets the microphone stand in for one note at a time, and never for chords', () => {
    const line = { ...midi, answer: { ...midi.answer, events: midi.answer.events.slice(0, 3) } };
    const frames = heldFrames(60, 0, 600).concat(heldFrames(64, 667, 600), heldFrames(67, 1333, 600));
    expect(judgeAudio(line, { type: 'play_along_midi', events: [], source: 'mic', frames, latency_ms: 0 }).grade).toBe('recalled');
    expect(judgeAudio(midi, { type: 'play_along_midi', events: [], source: 'mic', frames, latency_ms: 0 }).ungradableReason).toContain('one note at a time');
  });
});

describe('speech', () => {
  const none = { webSpeechLocal: false, whisperLocal: false, sherpaLocal: false, webSpeechCloud: false, cloudConsent: false };

  it('chooses a recognizer local-first, in the spec’s order', () => {
    expect(chooseSttEngine({ ...none, webSpeechLocal: true, whisperLocal: true, webSpeechCloud: true, cloudConsent: true }, 'en-US').engine).toBe('web_speech_local');
    expect(chooseSttEngine({ ...none, whisperLocal: true, webSpeechCloud: true, cloudConsent: true }, 'en-US')).toEqual({ engine: 'whisper_local', online: false, canOfferOnline: false });
    expect(chooseSttEngine({ ...none, whisperLocal: true, sherpaLocal: true }, 'ja-JP').engine).toBe('sherpa_local');
    expect(chooseSttEngine({ ...none, whisperLocal: true, sherpaLocal: true }, 'fr-FR').engine).toBe('whisper_local');
  });

  it('never uses online recognition without consent, and offers it only as an opt-in', () => {
    expect(chooseSttEngine({ ...none, webSpeechCloud: true }, 'en-US')).toEqual({ engine: null, online: false, canOfferOnline: true });
    expect(chooseSttEngine({ ...none, webSpeechCloud: true, cloudConsent: true }, 'en-US')).toEqual({ engine: 'web_speech_cloud', online: true, canOfferOnline: false });
    expect(chooseSttEngine(none, 'en-US')).toEqual({ engine: null, online: false, canOfferOnline: false });
  });

  const voices = [
    { name: 'Online Elvira', lang: 'es-ES', localService: false },
    { name: 'Local Helena', lang: 'es_ES', localService: true },
    { name: 'Local Sabina', lang: 'es-MX', localService: true },
    { name: 'Online Denise', lang: 'fr-FR', localService: false },
  ];

  it('picks a local voice by default and an online one only with consent', () => {
    expect(pickVoice(voices, 'es-ES', false).voice?.name).toBe('Local Helena');
    expect(pickVoice(voices, 'es-AR', false).voice?.name).toBe('Local Helena');
    expect(pickVoice(voices, 'fr-FR', false)).toMatchObject({ voice: null, remote: [{ name: 'Online Denise' }] });
    expect(pickVoice(voices, 'fr-FR', true).voice?.name).toBe('Online Denise');
    expect(pickVoice(voices, 'de-DE', true).voice).toBeNull();
    expect(voicesByLanguage(voices)).toEqual({ local: { 'es-ES': 1, 'es-MX': 1 }, remote: { 'es-ES': 1, 'fr-FR': 1 } });
  });

  it('splits phrases into words, ignoring case and punctuation, and by character where there are no spaces', () => {
    expect(speechWords('¿Dónde está la estación?')).toEqual(['dónde', 'está', 'la', 'estación']);
    expect(speechWords("Don't  stop, now!")).toEqual(["don't", 'stop', 'now']);
    expect(speechWords('你好吗')).toEqual(['你', '好', '吗']);
  });

  it('lines a transcript up against the target', () => {
    expect(wholePhraseHeard(diffWords('Buenos días', 'buenos dias'))).toBe(true);
    const d = diffWords('the sheep is on the hill', 'the ship is on hill today');
    expect(d).toMatchObject({ matched: 4, total: 6, swapped: [{ expected: 'sheep', heard: 'ship' }], missing: ['the'], extra: ['today'] });
    expect(bestDiff(['good morning', 'morning'], 'morning').target).toBe('morning');
  });

  it('words what it found as things to listen for, with pauses and pace', () => {
    const d = diffWords('the sheep is on the hill', 'the ship is on the hill');
    const issues = possibleIssues(d, { duration_ms: 9000, speech_ms: 7500, pauses: [{ at_ms: 2000, ms: 1300 }] });
    expect(issues[0]).toBe('The recognizer heard “ship” where the phrase has “sheep”.');
    expect(issues).toContain('There was a pause of about 1.3 s partway through.');
    expect(issues.some((i) => i.includes('slower than everyday speech'))).toBe(true);
    expect(possibleIssues(diffWords('good morning', 'good morning'), { duration_ms: 900, speech_ms: 800, pauses: [] })).toEqual([]);
    // Pace is judged over the whole phrase, the time the sentence names: three words in three seconds is slow, not fast, however little of it was sound.
    const sparse = possibleIssues(diffWords('one two three', 'one two three'), { duration_ms: 3000, speech_ms: 600, pauses: [] });
    expect(sparse).toEqual(['It took 3.0 s, which is slower than everyday speech.']);
  });
});

describe('grading speech and dictation', () => {
  it('passes a phrase the recognizer heard whole, accents or not', () => {
    expect(judgeAudio(speak, fakeAudioResponse(speak)).grade).toBe('recalled');
    expect(judgeAudio(speak, { type: 'speak_phrase', transcript: 'buenos dias', engine: 'fake', misheard: false, timing: null }).grade).toBe('recalled');
  });

  it('accepts another wording from the accept list', () => {
    const e = { ...speak, accept: ['Buen día'] };
    expect(judgeAudio(e, { type: 'speak_phrase', transcript: 'buen día', engine: 'fake', misheard: false, timing: null }).grade).toBe('recalled');
  });

  it('marks other words said from memory as a miss or partly right, never as a full pass', () => {
    expect(judgeAudio(speak, fakeAudioResponse(speak, { wrong: true })).grade).toBe('lapsed');
    const half = judgeAudio({ ...speak, answer: { ...speak.answer, phrase: 'buenos días a todos' } }, { type: 'speak_phrase', transcript: 'buenos días a ustedes', engine: 'fake', misheard: false, timing: null });
    expect(half.grade).toBe('partial');
    expect(half.detail[0]).toContain('“ustedes” where the phrase has “todos”');
  });

  it('is ungradable when the learner says the recognizer misheard, and when nothing was recognized', () => {
    expect(judgeAudio(speak, { type: 'speak_phrase', transcript: 'when a stereo', engine: 'web_speech_local', misheard: true, timing: null }).ungradableReason).toContain('misheard');
    expect(judgeAudio(speak, { type: 'speak_phrase', transcript: '  ', engine: 'web_speech_local', misheard: false, timing: null }).ungradableReason).toContain('No speech was recognized.');
  });

  it('never turns reading aloud into a mark: a mismatch is not counted, with things to listen for', () => {
    const read = { ...speak, prompt_md: 'Read this aloud.', answer: { ...speak.answer, shown: true } };
    const j = judgeAudio(read, { type: 'speak_phrase', transcript: 'buenos tías', engine: 'fake', misheard: false, timing: null });
    expect(j.grade).toBe('ungradable');
    expect(j.ungradableReason).toContain('That can be the recognizer, not you.');
    expect(j.detail).toEqual(['The recognizer heard “tías” where the phrase has “días”.']);
    expect(judgeAudio(read, fakeAudioResponse(read)).grade).toBe('recalled');
  });

  it('grades dictation by what was typed, forgiving case, punctuation, an accent or a slip', () => {
    expect(judgeAudio(dictation, fakeAudioResponse(dictation)).grade).toBe('recalled');
    expect(judgeAudio(dictation, { type: 'dictation', text: 'donde esta la estacion', plays: 2 })).toMatchObject({ grade: 'recalled' });
    expect(judgeAudio(dictation, { type: 'dictation', text: 'donde esta la playa', plays: 2 }).grade).toBe('partial');
    expect(judgeAudio(dictation, fakeAudioResponse(dictation, { wrong: true })).grade).toBe('lapsed');
  });
});

describe('not attempted', () => {
  it('records a postponed activity as not measured, with the reason it was given', () => {
    const j = judgeAudio(sing, { type: 'sing_pitch', frames: [], duration_ms: 0, postponed: { need: 'mic', reason: 'No microphone was found.' } });
    expect(j).toMatchObject({ grade: 'ungradable', postponed: true, ungradableReason: 'No microphone was found.' });
  });

  it('treats "I don’t know" as an answer, and a miss', () => {
    expect(judgeAudio(speak, { type: 'speak_phrase', transcript: '', engine: 'fake', misheard: false, timing: null, blank: true }).grade).toBe('lapsed');
  });

  it('is ungradable when the evidence is for another kind of question', () => {
    expect(judgeAudio(sing, fakeAudioResponse(rhythm)).grade).toBe('ungradable');
  });
});

describe('what the browser is sent', () => {
  it('never sends a phrase that is to be said from memory', () => {
    expect(publicAudio(speak)).toMatchObject({ kind: 'speak_phrase', phrase: null, language: 'es-ES', requires: ['mic', 'stt:es-ES'] });
    expect(JSON.stringify(publicAudio(speak))).not.toContain('Buenos');
    expect(publicAudio({ ...speak, answer: { ...speak.answer, shown: true } }).phrase).toBe('Buenos días');
  });

  it('sends the rhythm and the piece as notation, a sound to hear first and how it is counted in', () => {
    const r = publicAudio(rhythm);
    expect(r.notation?.abc).toContain('B');
    expect(r.timing).toEqual({ tempo: 100, count_in_beats: 4, length_ms: 2400, strict: true });
    expect(publicAudio(midi)).toMatchObject({ requires: ['midi', 'timing:tap'], mic_fallback: false, dynamics: 'any' });
    expect(publicAudio({ ...midi, answer: { ...midi.answer, events: midi.answer.events.slice(0, 3), timing: 'free' } })).toMatchObject({ requires: ['midi'], mic_fallback: true });
    expect(publicAudio(sing).sound?.events).toHaveLength(1);
    expect(publicAudio({ ...sing, reference: false }).sound).toBeNull();
    expect(publicAudio(dictation)).toMatchObject({ speak: '¿Dónde está la estación?', requires: ['tts:es-ES'] });
  });

  it('puts the answer into words for the reveal', () => {
    expect(audioAnswerText(sing)).toBe('A3');
    expect(audioAnswerText(speak)).toBe('Buenos días');
    expect(audioAnswerText(rhythm)).toContain('quarter');
  });
});

describe('the lesson checks', () => {
  const others = new Map([
    ['alt1', { id: 'alt1', type: 'free_recall', node_id: 'n1' }],
    ['alt2', { id: 'alt2', type: 'ear_training', node_id: 'n1' }],
    ['alt3', { id: 'alt3', type: 'free_recall', node_id: 'n2' }],
    ['alt4', { id: 'alt4', type: 'draw_canvas', node_id: 'n1' }],
    ['alt5', { id: 'alt5', type: 'upload_critique', node_id: 'n1' }],
    ['alt6', { id: 'alt6', type: 'erroneous_example', node_id: 'n1' }],
  ]);
  const check = (e: AudioExercise, verify: boolean): string[] => {
    const issues: string[] = [];
    checkAudioExercise(`exercises.${e.id}`, e, others, verify, issues);
    return issues;
  };

  it('passes a sound exercise as practice with no alternative, and as a check with one', () => {
    expect(check(sing, false)).toEqual([]);
    expect(check({ ...sing, alternative_id: 'alt1' }, true)).toEqual([]);
  });

  it('requires an alternative on a check, about the same concept, that needs no sensor', () => {
    expect(check(sing, true).join(' ')).toContain('must name an alternative exercise');
    expect(check({ ...sing, alternative_id: 'nope' }, true).join(' ')).toContain('there is no exercise "nope"');
    expect(check({ ...sing, alternative_id: 'alt2' }, true).join(' ')).toContain('answered in text');
    // Nor a picture question or an erroneous example: each has its own path, and none of them is a plain question.
    for (const id of ['alt4', 'alt5', 'alt6']) expect(check({ ...sing, alternative_id: id }, true).join(' ')).toContain('answered in text');
    expect(check({ ...sing, alternative_id: 'alt3' }, true).join(' ')).toContain('about another concept');
  });

  it('refuses reading aloud as a check, and a prompt that gives the phrase or the dictation away', () => {
    expect(check({ ...speak, alternative_id: 'alt1', answer: { ...speak.answer, shown: true } }, true).join(' ')).toContain('be read aloud from the page');
    expect(check({ ...speak, prompt_md: 'Say buenos días.' }, false).join(' ')).toContain('contains the phrase');
    expect(check({ ...dictation, prompt_md: 'Type: ¿Dónde está la estación?' }, false).join(' ')).toContain('contains the words to be typed');
  });

  it('refuses the same note twice in a row for a microphone, and offers no microphone for such a keyboard piece', () => {
    const twice = { ...micLine, answer: { ...micLine.answer, notes: [{ pitch: 'C4', duration: 'q' as const }, { pitch: 'C4', duration: 'q' as const }, { pitch: 'D4', duration: 'q' as const }] } };
    expect(check(twice, false).join(' ')).toContain("the same note can't come twice in a row");
    // With a rest between them they are two notes anyone can hear.
    expect(check({ ...micLine, answer: { ...micLine.answer, notes: [{ pitch: 'C4', duration: 'q' as const }, { pitch: null, duration: 'q' as const }, { pitch: 'C4', duration: 'q' as const }] } }, false)).toEqual([]);
    const keys = { ...midi, answer: { ...midi.answer, events: [{ notes: ['C4'], duration: 'q' as const }, { notes: ['C4'], duration: 'q' as const }] } };
    expect(publicAudio(keys).mic_fallback).toBe(false);
    expect(judgeAudio(keys, { type: 'play_along_midi', events: [], source: 'mic', frames: heldFrames(60, 0, 1200), latency_ms: 0 }).grade).toBe('ungradable');
  });

  it('refuses a rhythm of rests only, a chord with a key twice and a rubric', () => {
    expect(check({ ...rhythm, answer: { ...rhythm.answer, pattern: ['rq', 'rq'] } }, false).join(' ')).toContain('at least one sounded step');
    expect(check({ ...midi, answer: { ...midi.answer, events: [{ notes: ['C4', 'C4'], duration: 'q' }] } }, false).join(' ')).toContain('same key twice');
    expect(check({ ...sing, rubric: [{ id: 'c1', criterion: 'x', points: 1, core: true }] }, false).join(' ')).toContain('has no rubric');
  });

  it('counts an alternative as used by its owner’s segment, once', () => {
    const usedIn = new Map<string, string>([['e1', 'seg-verify']]);
    const issues: string[] = [];
    const owner = { ...sing, alternative_id: 'alt1' };
    linkAudioAlternatives([owner, { id: 'alt1', type: 'free_recall' }], usedIn, issues);
    expect(usedIn.get('alt1')).toBe('seg-verify');
    expect(issues).toEqual([]);
    linkAudioAlternatives([owner], usedIn, issues);
    expect(issues.join(' ')).toContain('already used elsewhere');
  });
});

describe('capabilities', () => {
  const device: DeviceRecord = {
    capabilities: {
      mic: 'granted',
      audio_out: true,
      audio_worklet: true,
      midi: 'ready',
      midi_inputs: ['Keystation'],
      browser: 'chromium',
      stt: { web_speech_local: ['en-US'], web_speech_cloud: true },
      tts: { local: { 'en-US': 2 }, remote: { 'es-ES': 1 } },
      pronunciation_tier: 1,
      webgpu: false,
      reported_output_ms: 12,
    },
    calibration: { mic_offset_ms: 85, tap_offset_ms: 40, measured_at: 1 },
    consents: NO_CONSENTS,
  };
  const ctx = { device, assets: [] as string[] };
  const withCaps = (over: Partial<DeviceRecord['capabilities']>): { device: DeviceRecord; assets: string[] } => ({ device: { ...device, capabilities: { ...device.capabilities, ...over } }, assets: [] });

  it('works out what each activity needs', () => {
    expect(requirementsOf(sing)).toEqual(['mic']);
    expect(requirementsOf(rhythm)).toEqual(['timing:tap']);
    expect(requirementsOf(micLine)).toEqual(['mic', 'timing:mic']);
    expect(requirementsOf(midi)).toEqual(['midi', 'timing:tap']);
    expect(requirementsOf(speak)).toEqual(['mic', 'stt:es-ES']);
    expect(requirementsOf(dictation)).toEqual(['tts:es-ES']);
  });

  it('finds nothing missing on a device that has it all', () => {
    expect(missingRequirements(['mic', 'midi', 'timing:mic', 'timing:tap', 'stt:en-GB', 'tts:en-US'], ctx)).toEqual([]);
  });

  it('says what is wrong and how to fix it when the microphone is blocked, missing or unsupported', () => {
    expect(missingRequirement('mic', withCaps({ mic: 'denied' }))).toMatchObject({ reason: 'The microphone is blocked for this app.' });
    expect(missingRequirement('mic', withCaps({ mic: 'absent' }))?.fix).toContain('Plug one in');
    expect(missingRequirement('mic', withCaps({ mic: 'prompt' }))).toBeNull();
    expect(missingRequirement('mic', withCaps({ audio_worklet: false }))).not.toBeNull();
  });

  it('explains MIDI on each browser: none on Safari, an add-on on Firefox, no keyboard', () => {
    expect(missingRequirement('midi', withCaps({ midi: 'unsupported' }))?.fix).toContain('Edge or Chrome');
    expect(missingRequirement('midi', withCaps({ midi: 'needs_addon' }))?.reason).toContain('Firefox');
    expect(missingRequirement('midi', withCaps({ midi: 'no_devices' }))?.reason).toBe('No MIDI keyboard is connected.');
  });

  it('asks for the sound check before any timing is scored', () => {
    const uncalibrated = { device: { ...device, calibration: NO_CALIBRATION }, assets: [] };
    expect(missingRequirement('timing:tap', uncalibrated)?.fix).toContain('sound check');
    expect(missingRequirement('timing:mic', { device: { ...device, calibration: { ...device.calibration, mic_offset_ms: null } }, assets: [] })).not.toBeNull();
    expect(missingRequirement('timing:tap', { device: { ...device, calibration: { ...device.calibration, mic_offset_ms: null } }, assets: [] })).toBeNull();
  });

  it('uses online speech and online voices only with consent, and says what they send', () => {
    const es = missingRequirement('stt:es-ES', ctx);
    expect(es?.fix).toContain('sends your voice');
    expect(missingRequirement('stt:es-ES', { device: { ...device, consents: { cloud_speech: true, remote_voices: false } }, assets: [] })).toBeNull();
    expect(missingRequirement('tts:es-ES', ctx)?.fix).toContain('Microsoft or Google');
    expect(missingRequirement('tts:es-ES', { device: { ...device, consents: { cloud_speech: false, remote_voices: true } }, assets: [] })).toBeNull();
    expect(missingRequirement('tts:de-DE', ctx)?.reason).toBe('This computer has no de-DE voice.');
    expect(missingRequirement('tts:de-DE', { ...ctx, languageName: () => 'German' })?.reason).toBe('This computer has no German voice.');
  });

  it('checks a model requirement against what is downloaded', () => {
    expect(missingRequirement('model:whisper-base', ctx)?.fix).toContain('Downloads');
    expect(missingRequirement('model:whisper-base', { device, assets: ['whisper-base'] })).toBeNull();
    expect(missingRequirement('camera', ctx)).not.toBeNull();
  });

  it('summarizes a device for a generation task', () => {
    expect(summarizeDevice(device)).toEqual({ microphone: true, midi_keyboard: true, speech_to_text_languages: ['en-US'], online_speech_to_text_allowed: false, local_voices: { 'en-US': 2 }, pronunciation_tier: 1, latency_measured: true });
  });
});

describe('what is to be said from memory must not be readable off the question', () => {
  const found = (e: AudioExercise): string[] => {
    const issues: string[] = [];
    checkPromptKeepsItsAnswer('exercises.e5', e, issues);
    return issues;
  };

  it('finds an accepted wording in the prompt, as whole words, whatever the case or punctuation', () => {
    expect(found(speak)).toEqual([]);
    // Without its accent too: the graders give "buen dia" full credit, so it can be read off the page.
    expect(found({ ...speak, accept: ['Buen día'], prompt_md: 'Say the greeting "buen dia" a different way.' })).toEqual([expect.stringMatching(/the prompt contains "Buen día", which is one of the accepted answers/)]);
    // One or two plain letters are in any sentence, and show nothing.
    expect(found({ ...speak, accept: ['do'], prompt_md: 'What do you call this greeting? Say it.' })).toEqual([]);
    expect(found({ ...speak, accept: ['sol'], prompt_md: 'Say the note after fa: not sol itself.' })).toHaveLength(1);
    expect(found({ ...speak, accept: ['Buen día'], prompt_md: 'Say the short greeting: Buen, día!' })).toEqual([expect.stringMatching(/prompt_md: the prompt contains "Buen día", which is one of the accepted answers/)]);
    // Part of a longer word is not the wording.
    expect(found({ ...speak, accept: ['día'], prompt_md: 'Say the greeting for the mediodía.' })).toEqual([]);
  });

  it('finds the answer itself when it is spelled with other spacing or punctuation, and leaves the plain case to the check that already reports it', () => {
    expect(found({ ...speak, prompt_md: 'Say aloud: buenos, días.' })).toEqual([expect.stringMatching(/the prompt contains "Buenos días", which is the answer/)]);
    // Letter for letter is reported by `checkAudioExercise`; it is not reported twice.
    expect(found({ ...speak, prompt_md: 'Say “buenos días”.' })).toEqual([]);
    const issues: string[] = [];
    checkAudioExercise('exercises.e5', { ...speak, prompt_md: 'Say “buenos días”.' }, new Map(), false, issues);
    expect(issues).toEqual([expect.stringMatching(/the prompt contains the phrase to be said from memory/)]);
  });

  it('covers a dictation, and leaves alone a phrase that is read from the page and every other kind of question', () => {
    expect(found({ ...dictation, accept: ['Dónde queda la estación'], prompt_md: 'Type the question "dónde queda la estación" as you hear it.' })).toEqual([expect.stringMatching(/one of the accepted answers/)]);
    expect(found({ ...speak, answer: { ...speak.answer, shown: true }, prompt_md: 'Read aloud: buenos, días.' })).toEqual([]);
    expect(found(sing)).toEqual([]);
  });
});
