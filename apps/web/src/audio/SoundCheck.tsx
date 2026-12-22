// The one-time latency calibration (spec/10 §10.2). Sound leaves the speaker a little after the
// app asks for it and reaches the microphone a little after that, and the browser's own figure for
// this is too small to trust. So it is measured, once per device, two ways:
//
//   1. The microphone listens to a short run of clicks from the speaker: speaker-to-microphone delay.
//   2. The learner taps along with a run of clicks: speaker-to-finger delay.
//
// Each result is stored with the device and taken off every timing score from then on. A test
// that is too uneven to trust stores nothing, and says what to change.
import { Mic, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LatencyCalibration } from '@pace/core';
import { Button, Notice } from '../ui';
import { CALIBRATION, estimateOffset, type OffsetEstimate } from './analysis';
import type { Device } from './device';
import { fakeInput, fakeTaps, listen, MicError, startCount, tapTime, wait, type Count, type Listening } from './io';

const COUNT_IN = 4;
const beatMs = 60_000 / CALIBRATION.bpm;
const clicks = Array.from({ length: CALIBRATION.clicks }, (_, i) => i * beatMs);
const lengthMs = CALIBRATION.clicks * beatMs;

type Result = { ok: true; ms: number } | { ok: false; message: string } | null;

const micMessage = (e: OffsetEstimate): string =>
  e.problem === 'unsteady'
    ? 'The clicks were heard, but not steadily enough to trust. Try again somewhere quieter.'
    : `The microphone heard ${e.matched} of the ${CALIBRATION.clicks} clicks. Turn the volume up, take headphones off (it has to hear the speaker), move the microphone closer, then try again.`;
const tapMessage = (e: OffsetEstimate): string =>
  e.problem === 'unsteady' ? 'Your taps were too uneven to measure from. Try again, tapping right on each click.' : `Only ${e.matched} of the ${CALIBRATION.clicks} clicks had a tap near them. Try again, tapping once on each click after the count.`;

export function SoundCheck({ device }: { device: Device }) {
  const calibration = device.record!.calibration;
  const [running, setRunning] = useState<'mic' | 'tap' | null>(null);
  const [beat, setBeat] = useState<number | null>(null);
  const [micResult, setMicResult] = useState<Result>(null);
  const [tapResult, setTapResult] = useState<Result>(null);
  const [tapped, setTapped] = useState(0);
  const taps = useRef<number[]>([]);
  const live = useRef<Count | null>(null);
  const hearing = useRef<Listening | null>(null);
  // Leaving the page in the middle of a test stops the clicks and lets go of the microphone at once.
  useEffect(
    () => () => {
      live.current?.stop();
      void hearing.current?.stop();
    },
    [],
  );

  const save = (change: Partial<LatencyCalibration>) => device.update({ calibration: { ...calibration, ...change, measured_at: Date.now() } });
  /** Shows the count while a test runs, in words. */
  const follow = (count: Count) => {
    const timer = window.setInterval(() => setBeat(Math.floor((performance.now() - count.zeroPerf) / count.beatMs)), 40);
    return () => {
      window.clearInterval(timer);
      setBeat(null);
    };
  };

  const micTest = async () => {
    setMicResult(null);
    setRunning('mic');
    try {
      const listening = await listen({ mode: 'music', onsets: 'own', lengthMs });
      hearing.current = listening;
      const count = await startCount({ bpm: CALIBRATION.bpm, countIn: COUNT_IN, beats: CALIBRATION.clicks });
      if (!count.audible && !fakeInput()) {
        await listening.stop();
        setMicResult({ ok: false, message: 'Sound could not start on this device, so there was nothing for the microphone to hear.' });
        return;
      }
      listening.setZero(count);
      const unfollow = follow(count);
      await wait(COUNT_IN * beatMs + lengthMs + 500);
      unfollow();
      count.stop();
      const take = await listening.stop();
      hearing.current = null;
      const estimate = estimateOffset(clicks, take.onsets_ms, CALIBRATION.mic);
      if (estimate.offsetMs === null) setMicResult({ ok: false, message: micMessage(estimate) });
      else {
        await save({ mic_offset_ms: estimate.offsetMs });
        setMicResult({ ok: true, ms: estimate.offsetMs });
      }
    } catch (error) {
      setMicResult({ ok: false, message: error instanceof MicError && error.kind === 'denied' ? 'The microphone is blocked for this app. Allow it in the browser’s site settings, then try again.' : 'The microphone could not be started.' });
    } finally {
      setRunning(null);
    }
  };

  const tapTest = async () => {
    setTapResult(null);
    taps.current = [];
    setTapped(0);
    setRunning('tap');
    try {
      const count = await startCount({ bpm: CALIBRATION.bpm, countIn: COUNT_IN, beats: CALIBRATION.clicks });
      live.current = count;
      const unfollow = follow(count);
      await wait(COUNT_IN * beatMs + lengthMs + 500);
      unfollow();
      count.stop();
      live.current = null;
      const estimate = estimateOffset(clicks, fakeTaps() ?? taps.current, CALIBRATION.tap);
      if (estimate.offsetMs === null) setTapResult({ ok: false, message: tapMessage(estimate) });
      else {
        await save({ tap_offset_ms: estimate.offsetMs });
        setTapResult({ ok: true, ms: estimate.offsetMs });
      }
    } finally {
      setRunning(null);
    }
  };
  const tap = (timeStamp: number) => {
    if (!live.current) return;
    taps.current.push(tapTime(live.current, timeStamp));
    setTapped(taps.current.length);
  };

  const counting = beat === null ? null : beat < 0 ? `Count in: ${Math.max(1, Math.min(COUNT_IN, -beat))}` : beat < CALIBRATION.clicks ? `Click ${beat + 1} of ${CALIBRATION.clicks}` : 'Done.';
  const stored = (ms: number | null): string => (ms === null ? 'Not measured yet' : `${ms} ms`);
  return (
    <div className="space-y-5" data-testid="sound-check">
      <p>
        Sound takes a moment to leave your speakers and a moment more to reach the microphone. Measuring that once lets the app judge your timing fairly. It takes about a minute, and you can run it again whenever you change speakers, headphones or microphone.
      </p>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr]" data-testid="calibration-values">
        <dt className="font-semibold">Speaker to microphone</dt>
        <dd data-testid="mic-offset">{stored(calibration.mic_offset_ms)}</dd>
        <dt className="font-semibold">Speaker to your tap</dt>
        <dd data-testid="tap-offset">{stored(calibration.tap_offset_ms)}</dd>
        <dt className="font-semibold">What the browser reports</dt>
        <dd>{device.record!.capabilities.reported_output_ms === null ? 'Nothing yet' : `${device.record!.capabilities.reported_output_ms} ms (browsers under-report, so this is not used)`}</dd>
      </dl>

      {counting && (
        <p role="status" aria-live="assertive" className="font-display text-3xl font-bold tabular-nums" data-testid="count">
          {counting}
        </p>
      )}

      <section className="space-y-2 rounded-2xl border border-line px-4 py-3">
        <h3 className="font-semibold">1. Tap along</h3>
        <p className="text-sm text-muted">After a count of four you will hear eight clicks. Tap the button, or press Space, on each one. This is used for tapped rhythms and for MIDI keyboards.</p>
        {running === 'tap' ? (
          <button
            type="button"
            onPointerDown={(e) => tap(e.timeStamp)}
            onKeyDown={(e) => {
              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                e.preventDefault();
                tap(e.timeStamp);
              }
            }}
            className="flex min-h-24 w-full items-center justify-center rounded-3xl border-2 border-accent bg-accent-soft text-xl font-bold text-accent select-none focus-visible:ring-4 focus-visible:ring-accent/30"
            data-testid="tap-pad"
            autoFocus
          >
            Tap here, or press Space ({tapped})
          </button>
        ) : (
          <Button variant={calibration.tap_offset_ms === null ? 'primary' : 'secondary'} onClick={() => void tapTest()} disabled={running !== null} data-testid="start-tap-test">
            <Play className="size-4" aria-hidden /> {calibration.tap_offset_ms === null ? 'Start the tap test' : 'Run the tap test again'}
          </Button>
        )}
        {tapResult && (tapResult.ok ? <Notice tone="ok" title="Measured">Your taps land about {Math.abs(tapResult.ms)} ms {tapResult.ms >= 0 ? 'after' : 'before'} the click reaches you. That is now taken off your timing.</Notice> : <Notice tone="warn" title="Not measured">{tapResult.message}</Notice>)}
      </section>

      <section className="space-y-2 rounded-2xl border border-line px-4 py-3">
        <h3 className="font-semibold">2. Speaker to microphone</h3>
        <p className="text-sm text-muted">
          The app plays eight clicks and listens for them. Use speakers, not headphones, and stay quiet while it runs. Your browser will ask to use the microphone; the sound is measured here and not kept. This is used for clapped rhythms and for playing to the microphone.
        </p>
        <Button variant={calibration.mic_offset_ms === null ? 'primary' : 'secondary'} onClick={() => void micTest()} disabled={running !== null} data-testid="start-mic-test">
          <Mic className="size-4" aria-hidden /> {running === 'mic' ? 'Listening…' : calibration.mic_offset_ms === null ? 'Start the microphone test' : 'Run the microphone test again'}
        </Button>
        {micResult && (micResult.ok ? <Notice tone="ok" title="Measured">Sound takes about {micResult.ms} ms from the speaker to the microphone. That is now taken off your timing.</Notice> : <Notice tone="warn" title="Not measured">{micResult.message}</Notice>)}
      </section>
    </div>
  );
}
