// Placement questions answered by doing (spec/09 §9.4, spec/10 §10.0): saying, singing, playing,
// or marking a place on a picture. This file decides, in code, which of those forms a placement may
// use at all. It holds no database and no Node modules, so the placement card in the browser can
// use the same rules (`@pace/core/placement`).
//
// Three things must hold before a form is offered to the model that writes the questions:
//   1. this build can run it (`capabilities.exercise_types`);
//   2. for a sound form, the course said it uses the add-on behind it (the teachability check's
//      `addons_used`), so a statistics course is never offered a singing question;
//   3. for a sound form, the learner's device can do it now with nothing left to ask or set up:
//      the microphone is already allowed, the sound delay is already measured, a keyboard is
//      already connected. A device that would have to ask for permission first does not count,
//      so nobody meets a permission prompt in the middle of placement.
//
// A picture to mark needs no sensor: a mouse, a finger or the keyboard will do.
//
// A character to write from memory (`handwriting_stroke`) needs no sensor either: the square takes a
// pen, a finger, a mouse or the arrow keys, so every device "can do it now" and nothing is asked of
// it. It is offered when this build has stroke data installed (only then is the type among its
// `exercise_types`) and the course said it uses the `handwriting` add-on.
import { z } from 'zod';
import type { DeviceRecord } from '../audio/capabilities';
import { AUDIO_TYPES, type AudioType } from '../audio/schema';

/** Forms a placement question may be answered in besides typing. Code grades every one with no AI call. */
export const PLACEMENT_DOING_TYPES = [...AUDIO_TYPES, 'draw_canvas', 'handwriting_stroke'] as const;
/** The add-on a course must have said it uses before a character to write is offered. */
export const STROKE_ADDON = 'handwriting';
export type PlacementDoingType = (typeof PLACEMENT_DOING_TYPES)[number];
export const isPlacementDoingType = (type: string): type is PlacementDoingType => (PLACEMENT_DOING_TYPES as readonly string[]).includes(type);

/** The add-ons a course must have said it uses before a sound form is offered. Any one of them is enough. */
const ADDONS_FOR: Record<AudioType, readonly string[]> = {
  sing_pitch: ['mic_pitch'],
  play_along_mic: ['mic_pitch'],
  rhythm_tap: ['mic_pitch', 'midi'],
  play_along_midi: ['midi'],
  speak_phrase: ['speech_recognition', 'pronunciation'],
  dictation: ['text_to_speech'],
};

/** The sound forms this course could be asked in: the build runs them and the course uses their add-on. The device is not looked at. */
export function courseSoundTypes(buildTypes: readonly string[], addonsUsed: readonly string[]): AudioType[] {
  return AUDIO_TYPES.filter((type) => buildTypes.includes(type) && ADDONS_FOR[type].some((addon) => addonsUsed.includes(addon)));
}

/** One thing a device still needs before a sound form can be asked without stopping the learner. */
export type SoundNeed = 'mic_permission' | 'mic' | 'sound_check' | 'midi' | 'speech' | 'voice';

/** Each need in one plain sentence, for the placement card. */
export const SOUND_NEED_LINES: Record<SoundNeed, string> = {
  mic_permission: 'The microphone has not been allowed for this app yet. The sound check asks for it.',
  mic: 'No microphone that this app can use was found.',
  sound_check: 'The sound check has not been run on this device, so timing can’t be judged fairly yet.',
  midi: 'No MIDI keyboard is connected.',
  speech: 'Nothing on this device recognizes speech without sending it online.',
  voice: 'This device has no built-in voice to read a sentence out.',
};

const any = (counts: Record<string, number>): boolean => Object.values(counts).some((n) => n > 0);

/** What this device still needs before `type` can be asked with no prompt and no setup; null when it is ready now. */
export function soundNeed(type: AudioType, record: DeviceRecord): SoundNeed | null {
  const { capabilities: c, calibration, consents } = record;
  // `prompt` means the browser would ask the first time: that is a stop in the middle of placement.
  const mic: SoundNeed | null = c.mic === 'granted' && c.audio_worklet ? null : c.mic === 'prompt' && c.audio_worklet ? 'mic_permission' : 'mic';
  switch (type) {
    case 'sing_pitch':
      return mic;
    case 'rhythm_tap':
      return calibration.tap_offset_ms === null ? 'sound_check' : null;
    case 'play_along_mic':
      return mic ?? (calibration.mic_offset_ms === null ? 'sound_check' : null);
    case 'play_along_midi':
      return c.midi === 'ready' ? null : 'midi';
    case 'speak_phrase':
      return mic ?? (c.stt.web_speech_local.length > 0 || (c.stt.web_speech_cloud && consents.cloud_speech) ? null : 'speech');
    case 'dictation':
      return c.audio_out && (any(c.tts.local) || (any(c.tts.remote) && consents.remote_voices)) ? null : 'voice';
  }
}

/** Of the sound forms a course could use: which this device can do now, and what the others still need (each need once). */
export function soundReadiness(types: readonly AudioType[], record: DeviceRecord): { ready: AudioType[]; needs: SoundNeed[] } {
  const ready: AudioType[] = [];
  const needs: SoundNeed[] = [];
  for (const type of types) {
    const need = soundNeed(type, record);
    if (need === null) ready.push(type);
    else if (!needs.includes(need)) needs.push(need);
  }
  return { ready, needs };
}

const tag = z.string().max(40);
/**
 * What one placement was offered when its questions were written: the forms, and the languages
 * the device can recognize and speak. It is worked out once, kept with the job that writes the
 * questions, told to the model, and used again to check what the model wrote.
 */
export const placementOfferSchema = z.object({
  types: z.array(z.enum(PLACEMENT_DOING_TYPES)).max(PLACEMENT_DOING_TYPES.length),
  /** Languages recognized on the device itself. */
  speech_languages: z.array(tag).max(60),
  /** True when the learner turned online speech recognition on for this device: then any language may be asked. */
  online_speech: z.boolean(),
  /** Languages the device has a usable voice for. */
  voice_languages: z.array(tag).max(120),
});
export type PlacementOffer = z.infer<typeof placementOfferSchema>;

/** Nothing but typed questions: what every placement had before, and what a placement gets when nothing is known about the device. */
export const NO_OFFER: PlacementOffer = { types: [], speech_languages: [], online_speech: false, voice_languages: [] };

const spoken = (counts: Record<string, number>): string[] => Object.entries(counts).filter(([, n]) => n > 0).map(([lang]) => lang);

/** The forms one placement may use. `device` is the learner's own device as it is now, or null when it is not known. */
export function placementOffer(input: { buildTypes: readonly string[]; addonsUsed: readonly string[]; device: DeviceRecord | null }): PlacementOffer {
  const { device } = input;
  const sound = device ? courseSoundTypes(input.buildTypes, input.addonsUsed).filter((type) => soundNeed(type, device) === null) : [];
  // Neither a picture to mark nor a character to write needs anything of the device, so both are offered whatever is known of it.
  const strokes = input.buildTypes.includes('handwriting_stroke') && input.addonsUsed.includes(STROKE_ADDON);
  const types: PlacementDoingType[] = [...sound, ...(input.buildTypes.includes('draw_canvas') ? (['draw_canvas'] as const) : []), ...(strokes ? (['handwriting_stroke'] as const) : [])];
  if (!device || sound.length === 0) return { ...NO_OFFER, types };
  const { capabilities: c, consents } = device;
  return {
    types,
    speech_languages: c.stt.web_speech_local.slice(0, 60),
    online_speech: c.stt.web_speech_cloud && consents.cloud_speech,
    voice_languages: [...new Set([...spoken(c.tts.local), ...(consents.remote_voices ? spoken(c.tts.remote) : [])])].slice(0, 120),
  };
}

const base = (language: string): string => language.toLowerCase().split('-')[0]!;

/** Can the device that was offered recognize (`speech`) or speak (`voice`) this language? Regions are not told apart: "es-MX" will do for "es-ES". */
export function offerAllowsLanguage(offer: PlacementOffer, kind: 'speech' | 'voice', language: string): boolean {
  if (kind === 'speech' && offer.online_speech) return true;
  return (kind === 'speech' ? offer.speech_languages : offer.voice_languages).some((lang) => base(lang) === base(language));
}
