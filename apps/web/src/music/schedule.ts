// What a piece of sound comes to on a clock in seconds. Pure, so it can be tested without audio,
// and it is exactly what the player hands to the audio clock.
import type { SoundView } from '@pace/core';

export interface ScheduledNote {
  /** Seconds from the start of playback. */
  time: number;
  /** Seconds the note sounds for. */
  duration: number;
  midi: number;
}

/** One entry per note, in the order they start. Rests schedule nothing. */
export function scheduleOf(sound: SoundView): ScheduledNote[] {
  const beat = 60 / sound.tempo;
  return sound.events.flatMap((event) => event.midi.map((midi) => ({ time: event.at * beat, duration: event.beats * beat, midi })));
}

/** How long the whole thing lasts, in seconds. */
export function lengthOf(sound: SoundView): number {
  const beat = 60 / sound.tempo;
  return sound.events.reduce((end, event) => Math.max(end, (event.at + event.beats) * beat), 0);
}
