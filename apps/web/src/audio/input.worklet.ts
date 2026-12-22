// The AudioWorklet that listens (spec/10 §10.2). It runs on the audio thread, where every block of
// samples arrives on time whatever the page is doing. It does two things: runs the onset detector
// (so a clap is timed to the sample), and hands the samples on in batches for the pitch tracker.
// It keeps nothing and sends nothing anywhere but to the page that started it.
import { OnsetDetector } from './onset';

// The names an AudioWorklet's own global scope provides. They are not in the DOM typings.
declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, processor: new () => unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type InputMessage = { type: 'start'; time: number; sampleRate: number } | { type: 'onset'; ms: number } | { type: 'samples'; data: Float32Array };

const BATCH = 1024;

class PaceInput extends AudioWorkletProcessor {
  private readonly detector = new OnsetDetector(sampleRate);
  private readonly batch = new Float32Array(BATCH + 128);
  private fill = 0;
  private started = false;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    if (!this.started) {
      this.started = true;
      // The moment on the audio clock that the first sample belongs to: every later time is measured from it.
      this.port.postMessage({ type: 'start', time: currentTime, sampleRate } satisfies InputMessage);
    }
    const onset = this.detector.push(channel);
    if (onset !== null) this.port.postMessage({ type: 'onset', ms: onset } satisfies InputMessage);
    this.batch.set(channel, this.fill);
    this.fill += channel.length;
    if (this.fill >= BATCH) {
      this.port.postMessage({ type: 'samples', data: this.batch.slice(0, this.fill) } satisfies InputMessage);
      this.fill = 0;
    }
    return true;
  }
}

registerProcessor('pace-input', PaceInput);
