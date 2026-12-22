// Notation and the Play button. The staff is drawn by abcjs from ABC text the server made out of
// a checked notation spec; the same music is always there in words, and can be played on request.
import { Play, Square, Volume2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { NotationView, SoundView } from '@pace/core';
import { Button } from '../ui';

/**
 * Plays a sound when pressed, and only then. It says what it is doing in words, and counts the
 * plays so a listening question can record how many times it was heard.
 */
export function PlayButton({ sound, label = 'Play', onPlayed, size = 'md' }: { sound: SoundView; label?: string; onPlayed?: (plays: number) => void; size?: 'sm' | 'md' }) {
  const [playing, setPlaying] = useState(false);
  const [plays, setPlays] = useState(0);
  const [silent, setSilent] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Leaving the page stops the sound.
      void import('./audio').then((audio) => audio.stopSound());
    };
  }, []);

  const press = async () => {
    const audio = await import('./audio');
    if (playing) {
      audio.stopSound();
      return;
    }
    setPlaying(true);
    const next = plays + 1;
    setPlays(next);
    onPlayed?.(next);
    const { audible } = await audio.playSound(sound, () => alive.current && setPlaying(false));
    if (alive.current) setSilent(!audible);
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button type="button" size={size} onClick={() => void press()} data-testid="play-sound" aria-pressed={playing}>
        {playing ? <Square className="size-4" aria-hidden /> : plays === 0 ? <Play className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
        {playing ? 'Stop' : plays === 0 ? label : `${label} again`}
      </Button>
      <span role="status" aria-live="polite" className="text-sm text-muted" data-testid="play-state">
        {silent ? 'Sound could not start on this device.' : playing ? 'Playing…' : plays === 0 ? '' : `Played ${plays} time${plays === 1 ? '' : 's'}.`}
      </span>
    </span>
  );
}

/** The staff alone, drawn from ABC text. It is a picture to a screen reader, with the music in words as its name. */
export function Staff({ abc, description, events }: { abc: string; description: string; events: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void import('abcjs')
      .then((module) => {
        if (!current || !ref.current) return;
        const abcjs = (module as unknown as { default?: typeof module }).default ?? module;
        // The ink follows the text color, so the staff reads in light and dark.
        abcjs.renderAbc(ref.current, abc, { responsive: 'resize', staffwidth: 150 + events * 46, paddingtop: 6, paddingbottom: 6, paddingleft: 0, paddingright: 0, foregroundColor: 'currentColor', add_classes: true });
        ref.current.querySelector('svg')?.setAttribute('aria-hidden', 'true');
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [abc, events]);
  if (failed) return <p className="rounded-xl bg-sunken px-4 py-3 text-sm">{description}</p>;
  // Never drawn wider than its music needs; narrower when the screen is. abcjs sizes the inner box
  // from the width of the box around it, so the limit sits on the outer one.
  return (
    <div role="img" aria-label={`Music notation. ${description}`} data-testid="staff" className="w-full text-fg" style={{ maxWidth: 190 + events * 52 }}>
      <div ref={ref} className="min-h-16" />
    </div>
  );
}

/** A piece of notation: the staff, a Play button, and the same music in words for anyone who asks. */
export function Notation({ view, caption, playLabel = 'Play it' }: { view: NotationView; caption?: string; playLabel?: string }) {
  const id = useId();
  return (
    <figure className="space-y-2 rounded-2xl border border-line bg-panel px-4 py-3" data-testid="notation">
      {caption && <figcaption className="text-sm font-semibold text-muted">{caption}</figcaption>}
      <Staff abc={view.abc} description={view.description} events={view.events.length} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <PlayButton sound={view} label={playLabel} size="sm" />
        <details className="min-w-0 text-sm">
          <summary className="cursor-pointer rounded-lg px-1 py-1 font-semibold text-accent" aria-controls={id}>
            In words
          </summary>
          <p id={id} className="mt-1 text-muted" data-testid="notation-words">
            {view.description}
          </p>
        </details>
      </div>
    </figure>
  );
}

const isView = (value: unknown): value is NotationView =>
  typeof value === 'object' && value !== null && typeof (value as NotationView).abc === 'string' && Array.isArray((value as NotationView).events) && typeof (value as NotationView).description === 'string';

/** A `notation` asset as the server sends it: what code made of the spec. Anything else is shown as its words. */
export function NotationAsset({ content, alt }: { content: string; alt: string | null }) {
  let view: unknown = null;
  try {
    view = JSON.parse(content);
  } catch {
    view = null;
  }
  if (!isView(view)) return <p className="rounded-xl bg-sunken px-4 py-3 text-sm">{alt ?? 'Notation that can’t be shown here.'}</p>;
  return <Notation view={view} />;
}
