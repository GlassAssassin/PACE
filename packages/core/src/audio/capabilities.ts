// What one device can do (spec/10 §10.0, spec/08 §8.2). The browser detects it, the server stores
// it per device, and it is checked again every time an activity starts: a permission can be taken
// back, a keyboard unplugged, a download deleted. A requirement that is missing is never a failed
// attempt; the activity's alternative is offered, or it is left for later.
import { z } from 'zod';
import { isOneLine, type AudioExercise } from './schema';

const count = z.record(z.string().max(40), z.number().int().min(0).max(999));

export const deviceCapabilitiesSchema = z.object({
  /** `prompt`: not asked yet, and will be when an activity first needs it. */
  mic: z.enum(['granted', 'prompt', 'denied', 'absent', 'unsupported']),
  audio_out: z.boolean(),
  audio_worklet: z.boolean(),
  /** `prompt`: not asked yet. `needs_addon`: Firefox, which asks to install a site-permission add-on first. `unsupported`: Safari. */
  midi: z.enum(['ready', 'prompt', 'no_devices', 'denied', 'needs_addon', 'unsupported']),
  midi_inputs: z.array(z.string().max(120)).max(16),
  browser: z.enum(['chromium', 'firefox', 'safari', 'other']),
  stt: z.object({
    /** Languages the browser's own recognizer says it can handle on the device. */
    web_speech_local: z.array(z.string().max(40)).max(60),
    /** The browser has recognition that sends audio to its maker. Never used without consent. */
    web_speech_cloud: z.boolean(),
  }),
  /** Built-in voices per language: `local` are computed on this computer, `remote` send the words online. */
  tts: z.object({ local: count, remote: count }),
  /** The highest pronunciation tier this device and build can run (spec/10 §10.4). */
  pronunciation_tier: z.number().int().min(1).max(4),
  webgpu: z.boolean(),
  /** What the browser reports for its sound output delay, in ms. Not trusted on its own: it under-reports. */
  reported_output_ms: z.number().min(0).max(2000).nullable(),
});
export type DeviceCapabilities = z.infer<typeof deviceCapabilitiesSchema>;

/** The one-time latency calibration (spec/10 §10.2). Each offset is taken off every timing score. */
export const calibrationSchema = z.object({
  /** From a click leaving the speaker to the microphone hearing it: applied to clapped and played timing. */
  mic_offset_ms: z.number().min(-200).max(1000).nullable(),
  /** From a click leaving the speaker to the learner's tap landing on it: applied to tapped and MIDI timing. */
  tap_offset_ms: z.number().min(-200).max(1000).nullable(),
  measured_at: z.number().nullable(),
});
export type LatencyCalibration = z.infer<typeof calibrationSchema>;

/** Things that send sound or words off the computer. Each is off until the learner turns it on, per device. */
export const consentsSchema = z.object({ cloud_speech: z.boolean(), remote_voices: z.boolean() });
export type Consents = z.infer<typeof consentsSchema>;

export const deviceRecordSchema = z.object({ capabilities: deviceCapabilitiesSchema, calibration: calibrationSchema, consents: consentsSchema });
export type DeviceRecord = z.infer<typeof deviceRecordSchema>;

export const NO_CALIBRATION: LatencyCalibration = { mic_offset_ms: null, tap_offset_ms: null, measured_at: null };
export const NO_CONSENTS: Consents = { cloud_speech: false, remote_voices: false };

/**
 * What an activity needs, as short names: `mic`, `midi`, `timing:mic`, `timing:tap`, `stt:<lang>`,
 * `tts:<lang>`, `model:<asset id>`. Worked out by code from the exercise; a model never writes it.
 */
export function requirementsOf(e: AudioExercise): string[] {
  switch (e.type) {
    case 'sing_pitch':
      return ['mic'];
    case 'rhythm_tap':
      // Tapping the button needs no microphone; clapping is offered as well when there is one.
      return ['timing:tap'];
    case 'play_along_mic':
      return ['mic', 'timing:mic'];
    case 'play_along_midi':
      return e.answer.timing === 'strict' ? ['midi', 'timing:tap'] : ['midi'];
    case 'speak_phrase':
      return ['mic', `stt:${e.answer.language}`];
    case 'dictation':
      return [`tts:${e.answer.language}`];
  }
}

/** True when a keyboard piece may be played to the microphone where there is no Web MIDI (spec/10 §10.3). */
export const micCanStandIn = (e: AudioExercise): boolean => e.type === 'play_along_midi' && isOneLine(e);

export interface MissingRequirement {
  need: string;
  /** What is wrong, in one plain sentence. */
  reason: string;
  /** What the learner can do about it. */
  fix: string;
}

const base = (tag: string): string => tag.toLowerCase().split('-')[0]!;
const has = (counts: Record<string, number>, language: string): boolean => Object.entries(counts).some(([lang, n]) => n > 0 && base(lang) === base(language));

export interface RequirementContext {
  device: DeviceRecord;
  /** Ids of downloaded, verified assets (the model and asset manager). */
  assets: readonly string[];
  /** The language's own name for messages ("Spanish"); the tag is used when absent. */
  languageName?: (tag: string) => string;
}

/** Checks one requirement against the device as it is now. Null when it is met. */
export function missingRequirement(need: string, ctx: RequirementContext): MissingRequirement | null {
  const { capabilities: c, calibration, consents } = ctx.device;
  const [kind, arg = ''] = need.split(/:(.*)/s);
  const name = (tag: string) => ctx.languageName?.(tag) ?? tag;
  const miss = (reason: string, fix: string): MissingRequirement => ({ need, reason, fix });
  switch (kind) {
    case 'mic':
      if (c.mic === 'denied') return miss('The microphone is blocked for this app.', 'Allow it in the browser’s site settings (the icon at the left of the address bar), then check again.');
      if (c.mic === 'absent') return miss('No microphone was found.', 'Plug one in or switch it on, then check again.');
      if (c.mic === 'unsupported' || !c.audio_worklet) return miss('This browser can’t listen in the way this activity needs.', 'Use a current version of Edge or Chrome.');
      return null;
    case 'midi':
      if (c.midi === 'unsupported') return miss('This browser has no MIDI support, so it can’t hear a MIDI keyboard.', 'Use Edge or Chrome for keyboard play-along.');
      if (c.midi === 'needs_addon') return miss('Firefox asks to install a small add-on before a website may use a MIDI keyboard.', 'Choose “Connect a keyboard” and allow the add-on when Firefox asks, or use Edge or Chrome.');
      if (c.midi === 'denied') return miss('MIDI devices are blocked for this app.', 'Allow MIDI in the browser’s site settings, then check again.');
      if (c.midi === 'no_devices') return miss('No MIDI keyboard is connected.', 'Plug one in and switch it on, then check again.');
      return null;
    case 'timing': {
      const offset = arg === 'mic' ? calibration.mic_offset_ms : calibration.tap_offset_ms;
      return offset === null ? miss('The sound delay of this device has not been measured yet, so timing can’t be judged fairly.', 'Run the short sound check first. It takes about a minute and is done once per device.') : null;
    }
    case 'stt':
      if (c.stt.web_speech_local.some((lang) => base(lang) === base(arg))) return null;
      // A downloaded Whisper model does not count yet: it is listed in the download manager, but the
      // engine that would run it is not built.
      if (c.stt.web_speech_cloud && consents.cloud_speech) return null;
      return c.stt.web_speech_cloud
        ? miss(`Nothing on this computer can recognize spoken ${name(arg)} by itself.`, 'You can turn on online speech recognition in Settings (it sends your voice to your browser’s maker), or do the other question instead.')
        : miss(`This browser can’t recognize spoken ${name(arg)}.`, 'Use Edge or Chrome, or do the other question instead.');
    case 'tts':
      if (has(c.tts.local, arg)) return null;
      if (has(c.tts.remote, arg) && consents.remote_voices) return null;
      return has(c.tts.remote, arg)
        ? miss(`This computer has no built-in ${name(arg)} voice that works offline.`, 'You can allow online voices in Settings (they send the words to be spoken to Microsoft or Google), or install a voice in your system’s speech settings.')
        : miss(`This computer has no ${name(arg)} voice.`, 'Install one in your system’s speech settings, then check again.');
    case 'model':
      return ctx.assets.includes(arg) ? null : miss('This activity needs a download that is not on this computer.', 'Open Settings, then Downloads, to see what it is and get it.');
    default:
      return miss('This activity needs something this version can’t check.', 'Do the other question instead, or come back to it later.');
  }
}

export const missingRequirements = (needs: readonly string[], ctx: RequirementContext): MissingRequirement[] => needs.map((n) => missingRequirement(n, ctx)).filter((m): m is MissingRequirement => m !== null);

/**
 * The part of the capabilities object a generation task is given (spec/08 §8.2), from the device
 * most recently seen. Null until a device has reported in: a builder must then give every
 * sound-input exercise an alternative, which the lesson checks require in any case.
 */
export interface DeviceSummary {
  microphone: boolean;
  midi_keyboard: boolean;
  speech_to_text_languages: string[];
  online_speech_to_text_allowed: boolean;
  local_voices: Record<string, number>;
  pronunciation_tier: number;
  latency_measured: boolean;
}

export function summarizeDevice(record: DeviceRecord): DeviceSummary {
  const c = record.capabilities;
  return {
    microphone: c.mic === 'granted' || c.mic === 'prompt',
    midi_keyboard: c.midi === 'ready',
    speech_to_text_languages: c.stt.web_speech_local,
    online_speech_to_text_allowed: c.stt.web_speech_cloud && record.consents.cloud_speech,
    local_voices: c.tts.local,
    pronunciation_tier: c.pronunciation_tier,
    latency_measured: record.calibration.mic_offset_ms !== null || record.calibration.tap_offset_ms !== null,
  };
}
