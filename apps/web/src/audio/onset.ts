// The onset detector and nothing else, so the AudioWorklet that runs it stays small (it is bundled
// on its own and loaded onto the audio thread). See `analysis.ts` for the other detectors.

export const rms = (block: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i]! * block[i]!;
  return Math.sqrt(sum / Math.max(1, block.length));
};

export const ONSET = {
  /** Nothing quieter than this is ever an onset, however quiet the room. */
  minLevel: 0.02,
  /** An onset is this many times louder than the room has been. */
  ratio: 4,
  /** After an onset, nothing counts as another for this long: a clap rings on. */
  refractoryMs: 70,
  /** The first moments only measure the room; no onset is reported in them. */
  warmupMs: 60,
} as const;

/** Finds the moments a short, sharp sound begins. Fed blocks of samples in order. */
export class OnsetDetector {
  private samples = 0;
  private floor = 0;
  private warm = 0;
  private warmBlocks = 0;
  private lastOnset = -Infinity;
  private loud = false;
  /** How loud the room has been lately, 0 to 1. */
  noiseFloor = 0;

  constructor(private readonly sampleRate: number) {}

  /** Takes the next block. Returns the time of an onset in it, in ms from the first sample, or null. */
  push(block: Float32Array): number | null {
    const startMs = (this.samples / this.sampleRate) * 1000;
    this.samples += block.length;
    const level = rms(block);
    if (startMs < ONSET.warmupMs) {
      this.warm += level;
      this.warmBlocks++;
      this.floor = this.warm / this.warmBlocks;
      this.noiseFloor = this.floor;
      return null;
    }
    const threshold = Math.max(ONSET.minLevel, this.floor * ONSET.ratio);
    const wasLoud = this.loud;
    this.loud = level >= threshold;
    // The room's level follows quiet blocks quickly and loud ones slowly, so a clap does not raise it.
    this.floor += (level - this.floor) * (this.loud ? 0.002 : 0.05);
    this.noiseFloor = this.floor;
    if (!this.loud || wasLoud || startMs - this.lastOnset < ONSET.refractoryMs) return null;
    // Within the block, the onset is the first sample that is itself loud.
    let at = 0;
    while (at < block.length && Math.abs(block[at]!) < threshold) at++;
    this.lastOnset = startMs;
    return startMs + ((at >= block.length ? 0 : at) / this.sampleRate) * 1000;
  }
}
