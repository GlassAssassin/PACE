// The answer form for a sound-input question (spec/10 §10.2 to §10.4, §10.0, §10.9), used for
// practice and for checks alike. It is drawn from what the server sent: what the activity needs,
// what to read, hear or say. It never grades anything; it gathers what the device measured and
// hands that to the server.
//
// Before anything else it checks, afresh, that this device has what the activity needs. When
// something is missing it says what and how to fix it, and offers the other question or "later".
// Neither is ever a miss.
import { Mic, Music2, Play, Square, Volume2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AudioPublic, AudioResponse, ExercisePublic } from '@pace/core';
import { chooseSttEngine, CLOUD_SPEECH_LABEL, missingRequirements, pickVoice, PRONUNCIATION_CAVEAT, REMOTE_VOICE_LABEL, type AudioType, type MidiNote, type MissingRequirement } from '@pace/core/audio';
import { Notation, PlayButton } from '../music/Notation';
import { Button, ButtonLink, Input, Notice, Segmented } from '../ui';
import { languageName, useDevice, useMissing, type Device } from './device';
import { connectMidi, fakeMidiNotes, fakeTaps, listen, listVoices, MicError, onMidiNotes, readMidiFile, recognise, speak, startCount, stopSpeaking, tapTime, wait, type Count, type Listening, type Take } from './io';

type Submit = (response: AudioResponse) => void;

/** Evidence with nothing in it, for "later" and "I don't know". */
export function emptyEvidence(kind: AudioType): AudioResponse {
  switch (kind) {
    case 'sing_pitch':
      return { type: kind, frames: [], duration_ms: 0 };
    case 'rhythm_tap':
      return { type: kind, onsets_ms: [], input: 'tap', latency_ms: null };
    case 'play_along_mic':
      return { type: kind, frames: [], latency_ms: null };
    case 'play_along_midi':
      return { type: kind, events: [], source: 'device', latency_ms: null };
    case 'speak_phrase':
      return { type: kind, transcript: '', engine: 'web_speech_local', misheard: false, timing: null };
    case 'dictation':
      return { type: kind, text: '', plays: 0 };
  }
}

const MIC_PROBLEM: Record<MicError['kind'], string> = {
  denied: 'The microphone is blocked for this app. Allow it in the browser’s site settings (the icon at the left of the address bar), then try again.',
  absent: 'No microphone was found. Plug one in or switch it on, then try again.',
  unsupported: 'This browser can’t listen in the way this activity needs. Use a current version of Edge or Chrome.',
};
const micProblem = (error: unknown): string => (error instanceof MicError ? MIC_PROBLEM[error.kind] : 'The microphone could not be started. Try again.');

type OnTake = (response: AudioResponse | null) => void;
interface PanelProps {
  audio: AudioPublic;
  device: Device;
  busy: boolean;
  submitLabel: string;
  onSubmit: Submit;
  onTake?: OnTake;
}

/** Tells whoever asked (`onTake`) what the finished take on the page is, each time that changes. Does nothing when nobody asked. */
function useTake(onTake: OnTake | undefined, response: AudioResponse | null): void {
  const key = response ? JSON.stringify(response) : '';
  const latest = useRef({ onTake, response });
  latest.current = { onTake, response };
  useEffect(() => {
    latest.current.onTake?.(latest.current.response);
  }, [key]);
}

/** Said once, where a microphone is about to be used: what happens to the sound. */
function MicNote({ speech = false }: { speech?: boolean }) {
  return (
    <p className="text-sm text-muted" data-testid="mic-note">
      {speech ? 'Your browser will ask to use the microphone.' : 'Your browser will ask to use the microphone. The sound is measured on this computer and not kept or sent anywhere.'}
    </p>
  );
}

/** After a speaking answer: what to listen for next time. Never a score (spec/10 §10.4). */
export function ListenFor({ lines }: { lines: string[] | undefined }) {
  if (!lines || lines.length === 0) return null;
  return (
    <div className="rounded-2xl border border-line bg-panel px-4 py-3" data-testid="listen-for">
      <p className="font-semibold">Possible issues to listen for</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-muted">{PRONUNCIATION_CAVEAT}</p>
    </div>
  );
}

/** What an answered sound question is shown as, in place of the learner's words. */
export function audioGiven(response: { type: string } | null | undefined): string | null {
  const r = response as (AudioResponse & { type: string }) | null | undefined;
  if (!r) return null;
  if ('postponed' in r && r.postponed) return 'Left for later.';
  if ('blank' in r && r.blank) return 'I don’t know.';
  switch (r.type) {
    case 'sing_pitch':
      return 'What you sang (measured, not kept).';
    case 'rhythm_tap':
      return `${r.onsets_ms.length} ${r.input === 'mic' ? 'claps' : 'taps'}.`;
    case 'play_along_mic':
      return 'What you played to the microphone (measured, not kept).';
    case 'play_along_midi':
      return r.source === 'mic' ? 'What you played to the microphone (measured, not kept).' : `${r.events.length} notes${r.source === 'file' ? ', from a MIDI file' : ''}.`;
    case 'speak_phrase':
      return r.transcript ? `The recognizer heard: “${r.transcript}”` : 'Nothing was recognized.';
    case 'dictation':
      return r.text || 'I don’t know.';
    default:
      return null;
  }
}

// ---- When something is missing ----

function Missing({ missing, audio, device, onLater, onAlternative, noLater, placement, children }: { missing: MissingRequirement[]; audio: AudioPublic; device: Device; onLater: (m: MissingRequirement) => void; onAlternative?: () => void; noLater?: boolean; placement?: boolean; children?: ReactNode }) {
  const [checking, setChecking] = useState(false);
  const needs = missing.map((m) => m.need.split(':')[0]);
  return (
    <div className="space-y-3" data-testid="audio-missing">
      <Notice tone="warn" title="This one can’t start on this device right now">
        <ul className="space-y-2">
          {missing.map((m) => (
            <li key={m.need}>
              <span className="font-semibold">{m.reason}</span> {m.fix}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm">Nothing here counts against you.</p>
      </Notice>
      <div className="flex flex-wrap gap-2">
        {needs.includes('timing') && (
          <ButtonLink to="/settings/sound" variant="primary" data-testid="go-sound-check">
            Run the sound check
          </ButtonLink>
        )}
        {(needs.includes('stt') || needs.includes('tts')) && (
          <ButtonLink to="/settings/sound" data-testid="go-sound-settings">
            Open sound settings
          </ButtonLink>
        )}
        {needs.includes('model') && (
          <ButtonLink to="/settings/downloads" data-testid="go-downloads">
            Open downloads
          </ButtonLink>
        )}
        <Button
          type="button"
          disabled={checking}
          data-testid="check-again"
          onClick={() => {
            setChecking(true);
            void device.refresh().finally(() => setChecking(false));
          }}
        >
          {checking ? 'Checking…' : 'Check again'}
        </Button>
        {children}
        {audio.has_alternative && onAlternative && (
          <Button type="button" variant={placement ? 'primary' : 'secondary'} onClick={onAlternative} data-testid="use-alternative">
            {placement ? 'Answer in writing instead' : 'Do the other question instead'}
          </Button>
        )}
        {/* Placement asks each thing once: there is no later, and the written question is the way on. */}
        {!placement && !noLater && (
          <Button type="button" variant="ghost" onClick={() => onLater(missing[0]!)} data-testid="audio-later">
            Come back to it later
          </Button>
        )}
      </div>
    </div>
  );
}

/** The quiet row under every panel: other ways out, none of which is a miss. */
function WaysOut({ audio, mode, busy, onLater, onAlternative, onBlank, noLater, placement, extra }: { audio: AudioPublic; mode: 'practice' | 'verify'; busy: boolean; onLater: () => void; onAlternative?: () => void; onBlank: () => void; noLater?: boolean; placement?: boolean; extra?: ReactNode }) {
  if (placement) {
    // Placement has its own "I don't know" and no "later": the one other way on is the written question.
    return audio.has_alternative && onAlternative ? (
      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={onAlternative} disabled={busy} data-testid="use-alternative">
          Answer in writing instead
        </Button>
      </div>
    ) : null;
  }
  return (
    <div className="flex flex-wrap gap-2 border-t border-line pt-3">
      {extra}
      {audio.has_alternative && onAlternative && (
        <Button type="button" variant="ghost" size="sm" onClick={onAlternative} disabled={busy} data-testid="use-alternative">
          Do the other question instead
        </Button>
      )}
      {!noLater && (
        <Button type="button" variant="ghost" size="sm" onClick={onLater} disabled={busy} data-testid="audio-later">
          Can’t do this now
        </Button>
      )}
      {mode === 'verify' && (
        <Button type="button" variant="ghost" size="sm" onClick={onBlank} disabled={busy} data-testid="dont-know">
          I don’t know
        </Button>
      )}
    </div>
  );
}

// ---- Singing a note ----

function SingPanel({ audio, busy, submitLabel, onSubmit, onTake }: { audio: AudioPublic; busy: boolean; submitLabel: string; onSubmit: Submit; onTake?: OnTake }) {
  const [phase, setPhase] = useState<'idle' | 'listening' | 'done'>('idle');
  const [hearing, setHearing] = useState(false);
  const [take, setTake] = useState<Take | null>(null);
  const sung = (t: Take): AudioResponse => ({ type: 'sing_pitch', frames: t.frames.slice(0, 6000), duration_ms: Math.min(600_000, Math.max(0, t.duration_ms)) });
  useTake(onTake, take ? sung(take) : null);
  const [problem, setProblem] = useState<string | null>(null);
  const session = useRef<Listening | null>(null);
  const stopping = useRef(false);
  useEffect(() => () => void session.current?.stop(), []);

  const stop = async () => {
    if (!session.current || stopping.current) return;
    stopping.current = true;
    const result = await session.current.stop();
    session.current = null;
    stopping.current = false;
    setTake(result);
    setPhase('done');
  };
  const start = async () => {
    setProblem(null);
    setTake(null);
    try {
      const listening = await listen({ mode: 'music', pitch: true, lengthMs: 8000 });
      session.current = listening;
      setPhase('listening');
      const meter = window.setInterval(() => setHearing(listening.live().hearing), 150);
      // A take ends by itself: nobody has to hold a note while reaching for a button.
      await wait(8000);
      window.clearInterval(meter);
      if (session.current === listening) await stop();
    } catch (error) {
      setProblem(micProblem(error));
      setPhase('idle');
    }
  };

  return (
    <div className="space-y-3" data-testid="sing-panel">
      {audio.sound && (
        <div className="rounded-2xl border border-line bg-panel px-4 py-3">
          <PlayButton sound={audio.sound} label="Play the note" />
        </div>
      )}
      {problem && <Notice tone="warn">{problem}</Notice>}
      {phase === 'idle' && (
        <>
          <MicNote />
          <Button type="button" variant="primary" onClick={() => void start()} disabled={busy} data-testid="audio-start">
            <Mic className="size-4" aria-hidden /> Start singing
          </Button>
        </>
      )}
      {phase === 'listening' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="primary" onClick={() => void stop()} data-testid="audio-stop">
            <Square className="size-4" aria-hidden /> Stop
          </Button>
          <span role="status" aria-live="polite" className="text-sm font-semibold" data-testid="hearing">
            {hearing ? 'Listening: a clear note.' : 'Listening: no clear note yet.'}
          </span>
        </div>
      )}
      {phase === 'done' && take && (
        <div className="space-y-2">
          <p role="status" data-testid="take-summary">
            Got it: {(take.duration_ms / 1000).toFixed(1)} seconds.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" disabled={busy} onClick={() => onSubmit(sung(take))} data-testid="audio-submit">
              {submitLabel}
            </Button>
            <Button type="button" onClick={() => void start()} disabled={busy} data-testid="audio-again">
              Record again
            </Button>
          </div>
        </div>
      )}
      <p className="text-sm text-muted">A microphone can only tell roughly. If it could not hear you clearly, that is not counted as a miss.</p>
    </div>
  );
}

// ---- Anything with a count: a rhythm, a tune to the microphone, a tune on a keyboard ----

type TimedInput = 'tap' | 'clap' | 'mic' | 'midi';

function CountDisplay({ count, countIn, running }: { count: Count | null; countIn: number; running: boolean }) {
  const [beat, setBeat] = useState<number | null>(null);
  useEffect(() => {
    if (!count || !running) return setBeat(null);
    const tick = () => setBeat(Math.floor((performance.now() - count.zeroPerf) / count.beatMs));
    tick();
    const timer = window.setInterval(tick, 40);
    return () => window.clearInterval(timer);
  }, [count, running]);
  if (beat === null || !count) return null;
  // Words, not motion: the count is read out as it goes, and nothing flashes.
  return (
    <p role="status" aria-live="assertive" className="font-display text-3xl font-bold tabular-nums" data-testid="count">
      {beat < 0 ? `Count in: ${Math.max(1, Math.min(countIn, -beat))}` : `Go: beat ${beat + 1}`}
    </p>
  );
}

type Evidence = { taps: number[]; take: Take | null; notes: MidiNote[] };

function TimedPanel({ audio, input, latencyMs, busy, submitLabel, build, onSubmit, onTake }: { audio: AudioPublic; input: TimedInput; latencyMs: number | null; busy: boolean; submitLabel: string; build: (taken: Evidence) => AudioResponse; onSubmit: Submit; onTake?: OnTake }) {
  const timing = audio.timing!;
  const [phase, setPhase] = useState<'idle' | 'running' | 'done'>('idle');
  const [count, setCount] = useState<Count | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [got, setGot] = useState<Evidence | null>(null);
  useTake(onTake, got ? build(got) : null);
  const taps = useRef<number[]>([]);
  const live = useRef<Count | null>(null);
  const [tapped, setTapped] = useState(0);
  const alive = useRef(true);
  // Whatever is listening right now. Leaving this form (another question, "later", another page) stops it at once.
  const hearing = useRef<Listening | null>(null);
  const keys = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      alive.current = false;
      live.current?.stop();
      void hearing.current?.stop();
      keys.current?.();
    },
    [],
  );
  // A microphone would hear the app's own clicks as claps or notes, so they stop when the learner's turn begins.
  const byMic = input === 'clap' || input === 'mic';

  const tap = (timeStamp: number) => {
    if (!live.current) return;
    taps.current.push(tapTime(live.current, timeStamp));
    setTapped(taps.current.length);
  };

  const start = async () => {
    setProblem(null);
    setGot(null);
    taps.current = [];
    setTapped(0);
    let listening: Listening | null = null;
    let stopNotes: (() => void) | null = null;
    const notes: MidiNote[] = [];
    try {
      if (byMic) listening = await listen({ mode: 'music', onsets: input === 'clap' ? 'own' : undefined, pitch: input === 'mic', lengthMs: timing.length_ms });
      hearing.current = listening;
      // The form may have gone while the browser was asking for the microphone.
      if (!alive.current) return void listening?.stop();
      const beats = Math.ceil(timing.length_ms / (60_000 / timing.tempo));
      const started = await startCount({ bpm: timing.tempo, countIn: timing.count_in_beats, beats, quietAfterCountIn: byMic });
      listening?.setZero(started);
      if (input === 'midi') stopNotes = await onMidiNotes((n) => notes.push({ t_ms: Math.round((n.perf - started.zeroPerf) * 10) / 10, midi: n.midi, velocity: n.velocity }));
      keys.current = stopNotes;
      live.current = started;
      if (!alive.current) {
        started.stop();
        stopNotes?.();
        return void listening?.stop();
      }
      setCount(started);
      setSilent(!started.audible);
      setPhase('running');
      // The whole take: the count-in, the piece, and a little after it for a late last note.
      await wait(timing.count_in_beats * (60_000 / timing.tempo) + timing.length_ms + 500);
      const take = listening ? await listening.stop() : null;
      stopNotes?.();
      started.stop();
      live.current = null;
      hearing.current = null;
      keys.current = null;
      if (!alive.current) return;
      setGot({ taps: fakeTaps() ?? taps.current, take, notes: fakeMidiNotes() ?? notes });
      setPhase('done');
    } catch (error) {
      stopNotes?.();
      void listening?.stop();
      setProblem(micProblem(error));
      setPhase('idle');
    }
  };

  const heard = got ? (input === 'tap' ? got.taps.length : input === 'clap' ? (got.take?.onsets_ms.length ?? 0) : input === 'midi' ? got.notes.length : null) : null;
  const what = input === 'tap' ? 'tap' : input === 'clap' ? 'clap' : 'note';
  return (
    <div className="space-y-3" data-testid="timed-panel">
      {problem && <Notice tone="warn">{problem}</Notice>}
      {phase === 'idle' && (
        <>
          {(input === 'clap' || input === 'mic') && <MicNote />}
          <p className="text-sm text-muted">
            You get a count of {timing.count_in_beats} at {timing.tempo} beats a minute, then it is your turn.{byMic ? ' The clicks stop when you start, so the microphone hears only you: keep the beat going yourself.' : ''}
            {latencyMs === null ? '' : ` This device’s measured delay of ${Math.round(latencyMs)} ms is taken off your timing.`}
          </p>
          <Button type="button" variant="primary" onClick={() => void start()} disabled={busy} data-testid="audio-start">
            <Play className="size-4" aria-hidden /> Start the count
          </Button>
        </>
      )}
      {phase === 'running' && (
        <div className="space-y-3">
          <CountDisplay count={count} countIn={timing.count_in_beats} running />
          {silent && <p className="text-sm text-muted">Sound could not start on this device, so follow the count on the screen.</p>}
          {input === 'tap' && (
            <button
              type="button"
              // The press itself is the tap, not the release: its own time stamp is what is measured.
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
          )}
          {input === 'clap' && <p className="font-semibold">Clap now.</p>}
          {input === 'mic' && <p className="font-semibold">Sing or play now.</p>}
          {input === 'midi' && <p className="font-semibold">Play now.</p>}
        </div>
      )}
      {phase === 'done' && got && (
        <div className="space-y-2">
          <p role="status" data-testid="take-summary">
            {heard === null ? 'Got it.' : `Got it: ${heard} ${what}${heard === 1 ? '' : 's'}.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" disabled={busy} onClick={() => onSubmit(build(got))} data-testid="audio-submit">
              {submitLabel}
            </Button>
            <Button type="button" onClick={() => void start()} disabled={busy} data-testid="audio-again">
              Try again
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function RhythmPanel({ audio, device, busy, submitLabel, onSubmit, onTake }: PanelProps) {
  const record = device.record!;
  // Clapping needs the microphone and its own measured delay; tapping needs neither.
  const clapBlocked = missingRequirements(['mic', 'timing:mic'], { device: record, assets: [] });
  const [input, setInput] = useState<'tap' | 'clap'>('tap');
  const latency = input === 'tap' ? record.calibration.tap_offset_ms : record.calibration.mic_offset_ms;
  return (
    <div className="space-y-3" data-testid="rhythm-panel">
      {audio.notation && <Notation view={audio.notation} playLabel="Hear it" />}
      {clapBlocked.length === 0 ? (
        <Segmented
          label="How to play it"
          value={input}
          onChange={setInput}
          options={[
            { value: 'tap', label: 'Tap' },
            { value: 'clap', label: 'Clap' },
          ]}
        />
      ) : (
        <p className="text-sm text-muted">Tap the rhythm on the button or the space bar. (Clapping to the microphone is offered once the microphone is allowed and its sound check has been run.)</p>
      )}
      <TimedPanel
        key={input}
        audio={audio}
        input={input}
        latencyMs={latency}
        busy={busy}
        submitLabel={submitLabel}
        build={({ taps, take }) => ({ type: 'rhythm_tap', onsets_ms: (input === 'tap' ? taps : (take?.onsets_ms ?? [])).slice(0, 400), input: input === 'tap' ? 'tap' : 'mic', latency_ms: latency })}
        onSubmit={onSubmit}
        onTake={onTake}
      />
      {input === 'clap' && <p className="text-sm text-muted">Hearing claps through a microphone is approximate. If it could not hear you clearly, that is not counted as a miss.</p>}
    </div>
  );
}

function PlayMicPanel({ audio, device, busy, submitLabel, onSubmit, onTake }: PanelProps) {
  const latency = device.record!.calibration.mic_offset_ms;
  return (
    <div className="space-y-3" data-testid="play-mic-panel">
      {audio.notation && <Notation view={audio.notation} playLabel="Hear it" />}
      <TimedPanel audio={audio} input="mic" latencyMs={latency} busy={busy} submitLabel={submitLabel} build={({ take }) => ({ type: 'play_along_mic', frames: (take?.frames ?? []).slice(0, 6000), latency_ms: latency })} onSubmit={onSubmit} onTake={onTake} />
      <p className="text-sm text-muted">One note at a time. A microphone can only follow a single line, and only roughly; if it could not hear you clearly, that is not counted as a miss.</p>
    </div>
  );
}

// ---- A MIDI keyboard, a MIDI file, or (one note at a time) the microphone ----

function MidiPanel({ audio, device, busy, submitLabel, onSubmit, onTake }: PanelProps) {
  const record = device.record!;
  const strict = audio.timing?.strict ?? false;
  const [viaMic, setViaMic] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [free, setFree] = useState<{ notes: MidiNote[]; stop: () => void; from: number } | null>(null);
  const [played, setPlayed] = useState<{ notes: MidiNote[]; source: 'device' | 'file' } | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const fileId = useId();
  const keyboard = missingRequirements(['midi'], { device: record, assets: [] })[0] ?? null;
  const clock = strict ? (missingRequirements(['timing:tap'], { device: record, assets: [] })[0] ?? null) : null;
  const micBlocked = missingRequirements(['mic', 'timing:mic'], { device: record, assets: [] });
  const ready = record.capabilities.midi === 'ready';
  useEffect(() => () => free?.stop(), [free]);

  const connect = async () => {
    setConnecting(true);
    const found = await connectMidi();
    await device.update({ capabilities: { midi: found.status, midi_inputs: found.inputs.slice(0, 16) } });
    setConnecting(false);
  };
  const startFree = async () => {
    const notes: MidiNote[] = [];
    const from = performance.now();
    const stop = await onMidiNotes((n) => notes.push({ t_ms: Math.round(n.perf - from), midi: n.midi, velocity: n.velocity }));
    setPlayed(null);
    setFree({ notes, stop, from });
  };
  const endFree = () => {
    if (!free) return;
    free.stop();
    setPlayed({ notes: fakeMidiNotes() ?? free.notes, source: 'device' });
    setFree(null);
  };
  const played_ = (notes: MidiNote[], source: 'device' | 'file'): AudioResponse => ({ type: 'play_along_midi', events: notes.slice(0, 600), source, latency_ms: source === 'device' && strict ? record.calibration.tap_offset_ms : null });
  const submitNotes = (notes: MidiNote[], source: 'device' | 'file') => onSubmit(played_(notes, source));
  // A piece played at its own speed, or read from a file, is a finished take once it is on the page. The counted kinds report their own.
  useTake(onTake && !viaMic && !strict ? onTake : undefined, played ? played_(played.notes, played.source) : null);

  if (viaMic) {
    return (
      <div className="space-y-3" data-testid="midi-panel">
        {audio.notation && <Notation view={audio.notation} playLabel="Hear it" />}
        <TimedPanel audio={audio} input="mic" latencyMs={record.calibration.mic_offset_ms} busy={busy} submitLabel={submitLabel} build={({ take }) => ({ type: 'play_along_midi', events: [], source: 'mic', frames: (take?.frames ?? []).slice(0, 6000), latency_ms: record.calibration.mic_offset_ms })} onSubmit={onSubmit} onTake={onTake} />
        <p className="text-sm text-muted">Playing to the microphone instead of a keyboard: one note at a time, and only roughly. If it could not hear you clearly, that is not counted as a miss.</p>
      </div>
    );
  }
  return (
    <div className="space-y-3" data-testid="midi-panel">
      {audio.notation && <Notation view={audio.notation} playLabel="Hear it" />}
      {audio.dynamics !== 'any' && <p className="font-semibold">Play it {audio.dynamics === 'soft' ? 'softly' : 'firmly'}.</p>}
      <div className="rounded-2xl border border-line bg-panel px-4 py-3" data-testid="midi-status">
        {ready ? (
          <p>
            <Music2 className="mr-1 inline size-4" aria-hidden />
            Keyboard: <span className="font-semibold">{record.capabilities.midi_inputs.join(', ') || 'connected'}</span>
          </p>
        ) : record.capabilities.midi === 'prompt' ? (
          <div className="space-y-2">
            <p>Your browser will ask to let this app use MIDI devices. The notes you play are used here to check your playing and nowhere else.</p>
            <Button type="button" onClick={() => void connect()} disabled={connecting} data-testid="midi-connect">
              {connecting ? 'Looking…' : 'Connect a keyboard'}
            </Button>
          </div>
        ) : (
          <div className="space-y-2" data-testid="midi-missing">
            <p>
              <span className="font-semibold">{keyboard?.reason}</span> {keyboard?.fix}
            </p>
            <div className="flex flex-wrap gap-2">
              {record.capabilities.midi !== 'unsupported' && (
                <Button type="button" size="sm" onClick={() => void connect()} disabled={connecting} data-testid="midi-connect">
                  {connecting ? 'Looking…' : 'Check again'}
                </Button>
              )}
              {audio.mic_fallback && micBlocked.length === 0 && (
                <Button type="button" size="sm" onClick={() => setViaMic(true)} data-testid="midi-use-mic">
                  Use the microphone instead
                </Button>
              )}
            </div>
            {audio.mic_fallback && micBlocked.length > 0 && <p className="text-sm text-muted">This piece could be played to the microphone instead, once the microphone is allowed and its sound check has been run.</p>}
          </div>
        )}
      </div>
      {ready && clock && (
        <Notice tone="warn">
          <p>
            <span className="font-semibold">{clock.reason}</span> {clock.fix}
          </p>
          <ButtonLink to="/settings/sound" size="sm" className="mt-2" data-testid="go-sound-check">
            Run the sound check
          </ButtonLink>
        </Notice>
      )}
      {ready && !clock && strict && <TimedPanel audio={audio} input="midi" latencyMs={record.calibration.tap_offset_ms} busy={busy} submitLabel={submitLabel} build={({ notes }) => played_(notes, 'device')} onSubmit={onSubmit} onTake={onTake} />}
      {ready && !strict && !played && (
        <div className="flex flex-wrap items-center gap-3">
          {free ? (
            <>
              <Button type="button" variant="primary" onClick={endFree} data-testid="audio-stop">
                <Square className="size-4" aria-hidden /> I’ve finished
              </Button>
              <span role="status" className="text-sm font-semibold">
                Listening to the keyboard. Play at your own speed.
              </span>
            </>
          ) : (
            <Button type="button" variant="primary" onClick={() => void startFree()} disabled={busy} data-testid="audio-start">
              <Play className="size-4" aria-hidden /> Start playing
            </Button>
          )}
        </div>
      )}
      {played && (
        <div className="space-y-2">
          <p role="status" data-testid="take-summary">
            Got it: {played.notes.length} note{played.notes.length === 1 ? '' : 's'}
            {played.source === 'file' ? ' from the file' : ''}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" disabled={busy} onClick={() => submitNotes(played.notes, played.source)} data-testid="audio-submit">
              {submitLabel}
            </Button>
            <Button type="button" onClick={() => setPlayed(null)} disabled={busy} data-testid="audio-again">
              Try again
            </Button>
          </div>
        </div>
      )}
      <div className="text-sm">
        <label htmlFor={fileId} className="font-semibold">
          Or load a MIDI file of your playing
        </label>
        <input
          id={fileId}
          type="file"
          accept=".mid,.midi,audio/midi"
          aria-label="Load a MIDI file of your playing"
          className="mt-1 block w-full rounded-xl text-sm file:mr-3 file:rounded-full file:border-0 file:bg-sunken file:px-4 file:py-2 file:font-semibold focus-visible:ring-4 focus-visible:ring-accent/30"
          data-testid="midi-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setFileProblem(null);
            readMidiFile(file)
              .then((notes) => setPlayed({ notes, source: 'file' }))
              .catch(() => setFileProblem('That file could not be read as MIDI. It stays on this computer either way.'));
          }}
        />
        <span className="mt-1 block text-muted">The file is read here and not uploaded. {fileProblem}</span>
      </div>
    </div>
  );
}

// ---- Saying a phrase ----

function SpeakPanel({ audio, device, busy, submitLabel, onSubmit, onTake }: PanelProps) {
  const record = device.record!;
  const language = audio.language ?? 'en-US';
  const choice = chooseSttEngine(
    { webSpeechLocal: record.capabilities.stt.web_speech_local.some((l) => l.split('-')[0] === language.split('-')[0]), whisperLocal: false, sherpaLocal: false, webSpeechCloud: record.capabilities.stt.web_speech_cloud, cloudConsent: record.consents.cloud_speech },
    language,
  );
  const [phase, setPhase] = useState<'idle' | 'listening' | 'heard'>('idle');
  const [heard, setHeard] = useState<{ transcript: string; take: Take | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stopper = useRef<(() => void) | null>(null);
  const hearing = useRef<Listening | null>(null);
  // Leaving this form stops the recognizer and lets go of the microphone at once.
  useEffect(
    () => () => {
      stopper.current?.();
      void hearing.current?.stop();
    },
    [],
  );
  const engine = choice.engine;

  const start = async () => {
    if (!engine) return;
    setProblem(null);
    setHeard(null);
    let listening: Listening | null = null;
    try {
      // The same microphone, measured here for the pauses and the pace. Speech keeps the browser's own clean-up on.
      listening = await listen({ mode: 'speech', speech: true, lengthMs: 9000 });
      hearing.current = listening;
      const recognising = recognise(language, engine);
      stopper.current = recognising.stop;
      setPhase('listening');
      const result = await recognising.result;
      const take = await listening.stop();
      stopper.current = null;
      hearing.current = null;
      setHeard({ transcript: result.transcript, take });
      setPhase('heard');
    } catch (error) {
      void listening?.stop();
      stopper.current = null;
      setProblem(error instanceof MicError ? micProblem(error) : 'The recognizer could not start. Try again.');
      setPhase('idle');
    }
  };
  const said = (misheard: boolean): AudioResponse | null => (heard && engine ? { type: 'speak_phrase', transcript: heard.transcript.slice(0, 600), engine, misheard, timing: heard.take?.timing ?? null } : null);
  const send = (misheard: boolean) => {
    const response = said(misheard);
    if (response) onSubmit(response);
  };
  // What the recognizer heard is a finished take, once it heard anything.
  useTake(onTake, heard?.transcript.trim() ? said(false) : null);

  return (
    <div className="space-y-3" data-testid="speak-panel">
      {audio.phrase && (
        <blockquote lang={language} className="rounded-2xl border-l-4 border-accent bg-accent-soft px-4 py-3 text-xl font-semibold" data-testid="phrase">
          {audio.phrase}
        </blockquote>
      )}
      <p className="text-sm text-muted" data-testid="stt-engine">
        {choice.online ? CLOUD_SPEECH_LABEL.replace('It is off unless you turn it on.', 'You turned it on for this device; you can turn it off in Settings.') : `Your ${languageName(language)} is recognized on this computer. The sound of your voice is not sent anywhere.`}
      </p>
      {problem && <Notice tone="warn">{problem}</Notice>}
      {phase === 'idle' && (
        <>
          <MicNote speech />
          <Button type="button" variant="primary" onClick={() => void start()} disabled={busy || !engine} data-testid="audio-start">
            <Mic className="size-4" aria-hidden /> Start speaking
          </Button>
        </>
      )}
      {phase === 'listening' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="primary" onClick={() => stopper.current?.()} data-testid="audio-stop">
            <Square className="size-4" aria-hidden /> I’ve finished
          </Button>
          <span role="status" aria-live="polite" className="text-sm font-semibold">
            Listening…
          </span>
        </div>
      )}
      {phase === 'heard' && heard && (
        <div className="space-y-2">
          {heard.transcript.trim() ? (
            <p role="status" data-testid="transcript">
              The recognizer heard: <span lang={language} className="font-semibold">“{heard.transcript}”</span>
            </p>
          ) : (
            <p role="status" data-testid="transcript">
              Nothing was recognized. Speak a little louder and closer to the microphone.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {heard.transcript.trim() && (
              <Button type="button" variant="primary" disabled={busy} onClick={() => send(false)} data-testid="audio-submit">
                {submitLabel}
              </Button>
            )}
            <Button type="button" onClick={() => void start()} disabled={busy} data-testid="audio-again">
              Say it again
            </Button>
            {heard.transcript.trim() && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => send(true)} data-testid="misheard">
                That’s not what I said
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Typing what a voice says ----

function DictationPanel({ audio, device, busy, submitLabel, onSubmit }: PanelProps) {
  const language = audio.language ?? 'en-US';
  const voices = useQuery({ queryKey: ['voices'], queryFn: listVoices, staleTime: 60_000 });
  const picked = pickVoice(voices.data ?? [], language, device.record!.consents.remote_voices).voice;
  const [text, setText] = useState('');
  const [plays, setPlays] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => () => stopSpeaking(), []);
  const play = async () => {
    if (!picked || !audio.speak) return;
    setSpeaking(true);
    setPlays((n) => n + 1);
    await speak(audio.speak, picked);
    setSpeaking(false);
  };
  return (
    <form
      className="space-y-3"
      data-testid="dictation-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSubmit({ type: 'dictation', text: text.slice(0, 600), plays: Math.min(999, plays) });
      }}
    >
      <div className="space-y-2 rounded-2xl border border-line bg-panel px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void play()} disabled={speaking || !picked} data-testid="speak-sentence" aria-pressed={speaking}>
            <Volume2 className="size-4" aria-hidden /> {plays === 0 ? 'Play the sentence' : 'Play it again'}
          </Button>
          <span role="status" aria-live="polite" className="text-sm text-muted" data-testid="speak-state">
            {speaking ? 'Speaking…' : plays === 0 ? '' : `Played ${plays} time${plays === 1 ? '' : 's'}.`}
          </span>
        </div>
        <p className="text-sm text-muted" data-testid="voice-info">
          {picked ? (picked.localService ? `Voice: ${picked.name}, on this computer. Nothing is sent anywhere.` : `Voice: ${picked.name}. ${REMOTE_VOICE_LABEL.replace('It is off unless you turn it on.', 'You turned this on for this device.')}`) : 'Looking for a voice…'}
        </p>
      </div>
      <label className="block max-w-xl">
        <span className="mb-1.5 block text-sm font-semibold">What you heard</span>
        <Input lang={language} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} data-testid="dictation-text" />
      </label>
      <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid="audio-submit">
        {submitLabel}
      </Button>
    </form>
  );
}

// ---- The form itself ----

interface Props {
  exercise: ExercisePublic;
  mode: 'practice' | 'verify';
  busy: boolean;
  onSubmit: Submit;
  /** Asks the question that stands in for this one. Only where the exercise declared one. */
  onAlternative?: () => void;
  /** Other buttons for this place: a hint, "just tell me". */
  extra?: ReactNode;
  /**
   * Told each time a take is finished and ready to submit (and `null` when a new one begins), with
   * the answer "Submit" would send. An exam keeps it, so a pause or the end of the time does not
   * lose a take that was made and not yet submitted. A lesson and a review do not ask for it.
   * A dictation is typed, not taken, and reports nothing: an exam never asks one.
   */
  onTake?: OnTake;
  /** An exam and a transfer question have no "later": the ways out are the other question and "I don't know". */
  noLater?: boolean;
  /**
   * True on the placement card. The stand-in is then offered as "Answer in writing instead", and
   * "later" and "I don't know" are left to the card, which has its own. A lesson and a review never set it.
   */
  placement?: boolean;
}

export function AudioAnswer({ exercise, mode, busy, onSubmit, onAlternative, extra, onTake, noLater, placement }: Props) {
  const audio = exercise.audio!;
  const device = useDevice(audio.language ? [audio.language] : []);
  // A keyboard question shows its own state: a MIDI file, or the microphone, may do where there is no keyboard.
  const gated = audio.kind === 'play_along_midi' ? [] : audio.requires;
  const missing = useMissing(gated, device);
  const submitLabel = mode === 'verify' ? 'Submit this' : 'Check this';
  const later = (m?: MissingRequirement) => onSubmit({ ...emptyEvidence(audio.kind), postponed: { need: m?.need ?? null, reason: m ? `${m.reason} ${m.fix}`.slice(0, 300) : '' } });
  const panel = { audio, device, busy, submitLabel, onSubmit, onTake };

  if (missing === undefined || !device.record) {
    return (
      <p role="status" className="text-sm text-muted" data-testid="audio-checking">
        Checking what this device can do…
      </p>
    );
  }
  if (missing.length > 0) return <Missing missing={missing} audio={audio} device={device} onLater={later} onAlternative={onAlternative} noLater={noLater} placement={placement} />;
  return (
    <div className="space-y-4" data-testid="audio-answer" data-kind={audio.kind}>
      {audio.kind === 'sing_pitch' && <SingPanel {...panel} />}
      {audio.kind === 'rhythm_tap' && <RhythmPanel {...panel} />}
      {audio.kind === 'play_along_mic' && <PlayMicPanel {...panel} />}
      {audio.kind === 'play_along_midi' && <MidiPanel {...panel} />}
      {audio.kind === 'speak_phrase' && <SpeakPanel {...panel} />}
      {audio.kind === 'dictation' && <DictationPanel {...panel} />}
      <WaysOut audio={audio} mode={mode} busy={busy} onLater={() => later()} onAlternative={onAlternative} onBlank={() => onSubmit({ ...emptyEvidence(audio.kind), blank: true })} noLater={noLater} placement={placement} extra={extra} />
    </div>
  );
}
