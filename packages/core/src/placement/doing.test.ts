// Placement questions answered by doing: which forms a placement may use, the checks on what the
// model writes, the blind key check for a phrase and for marks, and the blank answer.
import { describe, expect, it } from 'vitest';
import type { DeviceRecord } from '../audio/capabilities';
import { judgeAudio } from '../audio/grade';
import { AUDIO_TYPES, type AudioExercise } from '../audio/schema';
import { EXERCISE_TYPES } from '../catalog';
import { storedExercise } from '../content/stored';
import { MARK_EXAMPLE, SKETCH_EXAMPLE, UPLOAD_EXAMPLE } from '../media/catalog';
import { blankDoingResponse, checkPlacementItems, doingOf, placementExercise, placementItemSchema, placementItemsOutput, type PlacementItem, type PlacementItemsOutput } from './items';
import { courseSoundTypes, NO_OFFER, offerAllowsLanguage, placementOffer, soundNeed, soundReadiness, type PlacementOffer } from './sound';
import { comparePlacementKeys, mismatchedDoing, mismatchedItems } from './tasks';

const shared = { node_id: null, difficulty: 3, assets: [], accept: [], rubric: [], hints: [], explanation_md: 'x', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1 };
const typed = (id: string) => ({ ...shared, id, type: 'short_answer' as const, prompt_md: 'Write the greeting used before noon.', answer: { canonical: 'Good morning' } });
const item = (n: number, doing?: unknown): unknown => ({ id: `p${n}`, target_id: `L1:s${n}`, allow_idk: true, est_seconds: 40, exercise: typed(`p${n}e`), ...(doing === undefined ? {} : { doing }) });
const batch = (...items: unknown[]): PlacementItemsOutput => placementItemsOutput.parse({ items, uncertain_items: [], warnings: [] });
const targets = (n: number) => Array.from({ length: n }, (_, i) => `L1:s${i + 1}`);

const speak = (n: number, more: Record<string, unknown> = {}) => ({ ...shared, id: `p${n}d`, type: 'speak_phrase', prompt_md: 'Say aloud the greeting used before noon.', alternative_id: `p${n}e`, answer: { phrase: 'Good morning', language: 'en-US', shown: false }, ...more });
const sing = (n: number, more: Record<string, unknown> = {}) => ({ ...shared, id: `p${n}d`, type: 'sing_pitch', prompt_md: 'Play the note, then sing it back.', alternative_id: `p${n}e`, reference: true, answer: { notes: ['A3'], tolerance_cents: 50, any_octave: true }, ...more });
const midi = (n: number, timing: 'strict' | 'free') => ({
  ...shared,
  id: `p${n}d`,
  type: 'play_along_midi',
  prompt_md: 'Play these three notes in order.',
  alternative_id: `p${n}e`,
  answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['D4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }], tempo: 80, timing, tolerance_ms: 120, dynamics: 'any', count_in_beats: 4 },
});
const mark = (n: number, more: Record<string, unknown> = {}) => ({ ...structuredClone(MARK_EXAMPLE), ...shared, id: `p${n}d`, prompt_md: 'Mark the lowest point of the curve.', alternative: null, ...more });

const ALL: PlacementOffer = { types: [...AUDIO_TYPES, 'draw_canvas'], speech_languages: ['en-US'], online_speech: false, voice_languages: ['en-US'] };

const device = (change: { capabilities?: Partial<DeviceRecord['capabilities']>; calibration?: Partial<DeviceRecord['calibration']>; consents?: Partial<DeviceRecord['consents']> } = {}): DeviceRecord => ({
  capabilities: {
    mic: 'granted',
    audio_out: true,
    audio_worklet: true,
    midi: 'ready',
    midi_inputs: ['Keys'],
    browser: 'chromium',
    stt: { web_speech_local: ['en-US'], web_speech_cloud: true },
    tts: { local: { 'en-US': 2 }, remote: { 'fr-FR': 1 } },
    pronunciation_tier: 1,
    webgpu: false,
    reported_output_ms: 10,
    ...change.capabilities,
  },
  calibration: { mic_offset_ms: 90, tap_offset_ms: 30, measured_at: 1, ...change.calibration },
  consents: { cloud_speech: false, remote_voices: false, ...change.consents },
});
const SOUND_ADDONS = ['mic_pitch', 'midi', 'speech_recognition', 'text_to_speech'];

describe('which forms a placement may use', () => {
  it('offers a sound form only when the course uses its add-on', () => {
    expect(courseSoundTypes(EXERCISE_TYPES, ['math_checker'])).toEqual([]);
    expect(courseSoundTypes(EXERCISE_TYPES, ['speech_recognition'])).toEqual(['speak_phrase']);
    expect(courseSoundTypes(EXERCISE_TYPES, ['mic_pitch'])).toEqual(['sing_pitch', 'rhythm_tap', 'play_along_mic']);
    expect(courseSoundTypes(EXERCISE_TYPES, SOUND_ADDONS)).toEqual([...AUDIO_TYPES]);
    // A build that cannot run a form never offers it, whatever the course says.
    expect(courseSoundTypes(['free_recall'], SOUND_ADDONS)).toEqual([]);
  });

  it('counts a device as ready only when nothing is left to ask or set up', () => {
    const ready = device();
    for (const type of AUDIO_TYPES) expect(soundNeed(type, ready), type).toBeNull();
    // The browser would ask for the microphone the first time: that is a stop in the middle of placement.
    const unasked = device({ capabilities: { mic: 'prompt' } });
    expect(soundNeed('sing_pitch', unasked)).toBe('mic_permission');
    expect(soundNeed('speak_phrase', unasked)).toBe('mic_permission');
    expect(soundNeed('play_along_mic', unasked)).toBe('mic_permission');
    expect(soundNeed('sing_pitch', device({ capabilities: { mic: 'denied' } }))).toBe('mic');
    expect(soundNeed('sing_pitch', device({ capabilities: { mic: 'absent' } }))).toBe('mic');
    // The sound check was never run: nothing timed can be judged.
    const unmeasured = device({ calibration: { mic_offset_ms: null, tap_offset_ms: null } });
    expect(soundNeed('rhythm_tap', unmeasured)).toBe('sound_check');
    expect(soundNeed('play_along_mic', unmeasured)).toBe('sound_check');
    expect(soundNeed('sing_pitch', unmeasured)).toBeNull();
    expect(soundNeed('play_along_midi', device({ capabilities: { midi: 'prompt' } }))).toBe('midi');
    expect(soundNeed('play_along_midi', device({ capabilities: { midi: 'no_devices' } }))).toBe('midi');
    expect(soundNeed('speak_phrase', device({ capabilities: { stt: { web_speech_local: [], web_speech_cloud: true } } }))).toBe('speech');
    expect(soundNeed('speak_phrase', device({ capabilities: { stt: { web_speech_local: [], web_speech_cloud: true } }, consents: { cloud_speech: true } }))).toBeNull();
    expect(soundNeed('dictation', device({ capabilities: { tts: { local: {}, remote: { 'en-US': 1 } } } }))).toBe('voice');
    expect(soundNeed('dictation', device({ capabilities: { tts: { local: {}, remote: { 'en-US': 1 } } }, consents: { remote_voices: true } }))).toBeNull();
  });

  it('lists each thing a device still needs once', () => {
    const fresh = device({ capabilities: { mic: 'prompt', midi: 'prompt' }, calibration: { mic_offset_ms: null, tap_offset_ms: null } });
    expect(soundReadiness([...AUDIO_TYPES], fresh)).toEqual({ ready: ['dictation'], needs: ['mic_permission', 'sound_check', 'midi'] });
    expect(soundReadiness([...AUDIO_TYPES], device())).toEqual({ ready: [...AUDIO_TYPES], needs: [] });
  });

  it('offers nothing by sound when the device is unknown, and a picture to mark whenever the build can show one', () => {
    expect(placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: SOUND_ADDONS, device: null })).toEqual({ ...NO_OFFER, types: ['draw_canvas'] });
    expect(placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: ['math_checker'], device: device() })).toEqual({ ...NO_OFFER, types: ['draw_canvas'] });
    expect(placementOffer({ buildTypes: ['free_recall'], addonsUsed: SOUND_ADDONS, device: null })).toEqual(NO_OFFER);
    const offer = placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: SOUND_ADDONS, device: device() });
    expect(offer).toEqual({ types: [...AUDIO_TYPES, 'draw_canvas'], speech_languages: ['en-US'], online_speech: false, voice_languages: ['en-US'] });
    // A first-time learner: the microphone was never allowed and the sound check never run. Only what needs neither is left.
    const first = placementOffer({ buildTypes: EXERCISE_TYPES, addonsUsed: SOUND_ADDONS, device: device({ capabilities: { mic: 'prompt', midi: 'prompt' }, calibration: { mic_offset_ms: null, tap_offset_ms: null } }) });
    expect(first.types).toEqual(['dictation', 'draw_canvas']);
  });

  it('matches languages by their base, and any language once online recognition is allowed', () => {
    expect(offerAllowsLanguage(ALL, 'speech', 'en-GB')).toBe(true);
    expect(offerAllowsLanguage(ALL, 'speech', 'es-ES')).toBe(false);
    expect(offerAllowsLanguage({ ...ALL, online_speech: true }, 'speech', 'es-ES')).toBe(true);
    expect(offerAllowsLanguage({ ...ALL, online_speech: true }, 'voice', 'es-ES')).toBe(false);
    expect(offerAllowsLanguage(ALL, 'voice', 'en')).toBe(true);
  });
});

describe('the checks on placement questions', () => {
  it('reads a question written before this existed exactly as before', () => {
    const old = { id: 'p1', target_id: 'L1:ideas', allow_idk: true, est_seconds: 45, exercise: typed('p1e') };
    const parsed = placementItemSchema.parse(old);
    expect(parsed).toEqual({ ...old, exercise: { ...old.exercise } });
    expect('doing' in parsed).toBe(false);
    expect(doingOf(parsed)).toBeNull();
    expect(checkPlacementItems(batch(old), ['L1:ideas'])).toEqual([]);
    // Whatever is on offer, a batch of typed questions passes as it always did.
    expect(checkPlacementItems(batch(item(1), item(2)), targets(2), ALL)).toEqual([]);
    expect(checkPlacementItems(batch(item(1), item(2)), targets(2), NO_OFFER)).toEqual([]);
  });

  it('accepts a sound question and a picture to mark beside their typed questions', () => {
    const out = batch(item(1, speak(1)), item(2, sing(2)), item(3, mark(3)), item(4, midi(4, 'free')), item(5, null), item(6));
    expect(checkPlacementItems(out, targets(6), ALL)).toEqual([]);
    expect(doingOf(out.items[0]!)?.type).toBe('speak_phrase');
    expect(doingOf(out.items[4]!)).toBeNull();
    expect(placementExercise(out.items[0]!, 'p1d')?.type).toBe('speak_phrase');
    expect(placementExercise(out.items[0]!, 'p1e')?.type).toBe('short_answer');
    expect(placementExercise(out.items[0]!, 'p2e')).toBeUndefined();
  });

  const refused = (doing: unknown, offer: PlacementOffer = ALL): string => checkPlacementItems(batch(item(1, doing)), targets(1), offer).join('\n');

  it('refuses a drawing or an upload judged as an image', () => {
    expect(refused({ ...structuredClone(SKETCH_EXAMPLE), ...shared, id: 'p1d', rubric: SKETCH_EXAMPLE.rubric })).toMatch(/items\.0\.doing\.answer\.kind: a drawing judged as an image takes an AI call/);
    expect(refused({ ...structuredClone(UPLOAD_EXAMPLE), ...shared, id: 'p1d', rubric: UPLOAD_EXAMPLE.rubric })).toMatch(/items\.0\.doing\.type: an upload is judged as an image/);
    // A marked picture that also wants an answer in words would need the grader, so that is refused too.
    expect(refused(mark(1, { alternative: { prompt_md: 'In words: where is it?' } }))).toMatch(/doing\.alternative: must be null/);
    expect(refused(mark(1, { rubric: MARK_EXAMPLE.rubric }))).toMatch(/doing\.rubric: marks are checked by code/);
  });

  it('refuses a form this placement was not offered', () => {
    expect(refused(speak(1), NO_OFFER)).toMatch(/doing\.type: "speak_phrase" is not offered for this placement/);
    expect(refused(mark(1), NO_OFFER)).toMatch(/doing\.type: "draw_canvas" is not offered/);
    expect(refused(sing(1), { ...NO_OFFER, types: ['draw_canvas'] })).toMatch(/"sing_pitch" is not offered/);
    expect(refused(speak(1, { answer: { phrase: 'Buenos días', language: 'es-ES', shown: false }, prompt_md: 'Say good morning in Spanish.' }))).toMatch(/can't recognize spoken "es-ES"/);
    expect(refused({ ...shared, id: 'p1d', type: 'dictation', prompt_md: 'Type what you hear.', alternative_id: 'p1e', answer: { text: 'Le train part', language: 'fr-FR' } })).toMatch(/has no voice for "fr-FR"/);
  });

  it('holds a sound question to what a lesson check is held to, and names the typed question as its stand-in', () => {
    expect(refused(speak(1, { alternative_id: null }))).toMatch(/doing\.alternative_id: must be "p1e"/);
    expect(refused(speak(1, { alternative_id: 'p9e' }))).toMatch(/doing\.alternative_id: must be "p1e"/);
    expect(refused(speak(1, { answer: { phrase: 'Good morning', language: 'en-US', shown: true } }))).toMatch(/can't be read aloud from the page/);
    expect(refused(speak(1, { prompt_md: 'Say "good morning" aloud.' }))).toMatch(/the prompt contains the phrase to be said from memory/);
    expect(refused(sing(1, { rubric: [{ id: 'c1', criterion: 'Sings it', points: 1, core: true }] }))).toMatch(/graded by code and has no rubric/);
    expect(refused(sing(1, { hints: [{ rung: 'H1', text_md: 'Listen first.' }] }))).toMatch(/doing\.hints: must be empty/);
    expect(refused(sing(1, { node_id: 'n1' }))).toMatch(/doing\.node_id: must be null/);
    expect(refused(midi(1, 'strict'))).toMatch(/doing\.answer\.timing: must be "free" in placement/);
    expect(refused(sing(1, { id: 'p1e' }))).toMatch(/the exercise id "p1e" is used twice/);
  });

  it('refuses a prompt that holds the answer, or any other wording accepted for it', () => {
    // The lesson's own check looks for the answer letter for letter. Placement also looks for every accepted wording, word by word.
    expect(refused(speak(1, { accept: ['Morning'], prompt_md: 'Say the English greeting Morning aloud.' }))).toMatch(/doing\.prompt_md: the prompt contains "Morning", which is one of the accepted answers/);
    expect(refused(speak(1, { accept: ['Top of the morning'], prompt_md: 'Say aloud: "Top of the MORNING!"' }))).toMatch(/one of the accepted answers/);
    expect(refused(speak(1, { prompt_md: 'Say aloud: good, morning.' }))).toMatch(/doing\.prompt_md: the prompt contains "Good morning", which is the answer/);
    const heard = { ...shared, id: 'p1d', type: 'dictation', prompt_md: 'Type what you hear. It may be "The train leaves at 7".', alternative_id: 'p1e', answer: { text: 'The train leaves at seven.', language: 'en-US' }, accept: ['The train leaves at 7.'] };
    expect(refused(heard)).toMatch(/the prompt contains "The train leaves at 7\.", which is one of the accepted answers/);
    // A word that is only part of another word gives nothing away, and the answer itself is reported once.
    expect(checkPlacementItems(batch(item(1, speak(1, { accept: ['Morn'], prompt_md: 'Say aloud the greeting used on mornings before noon.' }))), targets(1), ALL)).toEqual([]);
    expect(refused(speak(1, { prompt_md: 'Say "good morning" aloud.' })).match(/the prompt contains/g)).toHaveLength(1);
  });

  it('holds a picture to mark to the picture rules', () => {
    expect(refused(mark(1, { canvas: { ...MARK_EXAMPLE.canvas, background_svg: null } }))).toMatch(/a "mark" answer needs a picture to mark/);
    const twoClose = { kind: 'mark', model_answer_md: 'x', targets: [{ id: 't1', label: 'a', shape: { kind: 'circle', cx: 500, cy: 450, r: 45 } }, { id: 't2', label: 'b', shape: { kind: 'circle', cx: 560, cy: 450, r: 45 } }] };
    expect(refused(mark(1, { answer: twoClose }))).toMatch(/overlap or nearly touch/);
  });
});

describe('the blind key check for a question answered by doing', () => {
  const body = (): { items: PlacementItem[] } => ({ items: batch(item(1, speak(1)), item(2, mark(2)), item(3, sing(3)), item(4)).items });
  const compare = (answers: Record<string, string>) => comparePlacementKeys(body(), Object.entries(answers).map(([item_id, my_answer_md]) => ({ item_id, my_answer_md })));
  const typedRight = { p1e: 'Good morning', p2e: 'Good morning', p3e: 'Good morning', p4e: 'Good morning' };

  it('agrees when the solver says the phrase and names the place', () => {
    const comparison = compare({ ...typedRight, p1d: 'Good morning.', p2d: '500, 450' });
    expect(comparison.every((c) => c.agreement === 'match')).toBe(true);
    expect(mismatchedDoing(body(), comparison)).toEqual([]);
    expect(mismatchedItems(body(), comparison)).toEqual([]);
  });

  it('asks a cell in writing only when the solver contradicts the phrase or the place', () => {
    const comparison = compare({ ...typedRight, p1d: 'Good evening', p2d: '180, 130' });
    expect(comparison.find((c) => c.item_id === 'p1d')?.agreement).toBe('mismatch');
    expect(comparison.find((c) => c.item_id === 'p2d')?.agreement).toBe('mismatch');
    expect(mismatchedDoing(body(), comparison)).toEqual(['p1', 'p2']);
    // The typed questions were not contradicted, so no cell loses its question.
    expect(mismatchedItems(body(), comparison)).toEqual([]);
  });

  it('counts a place only where a learner’s mark would count, and too many places as wrong', () => {
    expect(compare({ p2d: '540, 470' })[0]!.agreement).toBe('match');
    expect(compare({ p2d: '500, 450\n180, 130' })[0]!.agreement).toBe('mismatch');
    expect(compare({ p2d: 'x = 500; y = 450' })[0]!.agreement).toBe('needs_judgment');
    expect(compare({ p2d: 'I cannot tell from the picture.' })[0]!.agreement).toBe('needs_judgment');
    expect(compare({ p2d: '5000, 450' })[0]!.agreement).toBe('needs_judgment');
    expect(compare({ p1d: '' })[0]!.agreement).toBe('needs_judgment');
  });

  it('drops the whole question when the typed key is contradicted', () => {
    const comparison = compare({ ...typedRight, p1e: 'Good night', p1d: 'Good morning' });
    expect(mismatchedItems(body(), comparison)).toEqual(['p1']);
  });
});

describe('"I don’t know" to a question answered by doing', () => {
  it('is a blank answer in the question’s own shape, and a miss by code, never "not measured"', () => {
    const out = batch(item(1, speak(1)), item(2, sing(2)), item(3, midi(3, 'free')));
    for (const it of out.items) {
      const doing = doingOf(it) as AudioExercise;
      const blank = blankDoingResponse(doing);
      expect(blank.type).toBe(doing.type);
      const judged = judgeAudio(doing, blank as Parameters<typeof judgeAudio>[1]);
      expect(judged.grade).toBe('lapsed');
      expect(judged.ungradableReason).toBeNull();
    }
    expect(blankDoingResponse(doingOf(batch(item(1, mark(1))).items[0]!)!)).toEqual({ type: 'draw_canvas', strokes: [] });
  });
});

describe('finding the question a stored answer was for', () => {
  it('looks in a lesson’s exercises and in a placement’s items, typed and doing', () => {
    const placement = { items: batch(item(1, speak(1)), item(2)).items };
    expect(storedExercise(placement, 'p1e')?.type).toBe('short_answer');
    expect(storedExercise(placement, 'p1d')?.type).toBe('speak_phrase');
    expect(storedExercise(placement, 'p2d')).toBeUndefined();
    expect(storedExercise({ exercises: [{ id: 'e1', type: 'mcq' }] }, 'e1')?.type).toBe('mcq');
    expect(storedExercise({ exercises: [{ id: 'e1', type: 'mcq' }] }, 'e2')).toBeUndefined();
    expect(storedExercise(null, 'e1')).toBeUndefined();
    expect(storedExercise({ items: 'nonsense' }, 'e1')).toBeUndefined();
  });
});
