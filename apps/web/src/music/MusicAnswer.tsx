// The answer form for a music question, used in a lesson, a practice ladder and a review alike.
// It is drawn from what the server sent and nothing else: a staff to read or a sound to play, then
// either a short list to pick from or a box to type in. The key is never here.
import { useId, useState, type ReactNode } from 'react';
import type { MusicPublic } from '@pace/core';
import { Button, Input } from '../ui';
import { Notation, PlayButton, Staff } from './Notation';

interface Props {
  music: MusicPublic;
  busy: boolean;
  submitLabel: string;
  /** The test id of the submit button, so each place keeps the one its tests already use. */
  submitTestId: string;
  onAnswer: (text: string, plays: number) => void;
  /** Offered only for a question about hearing. A skip is recorded as not measured. */
  onSkip?: (plays: number) => void;
  /** "I don't know", where a blank answer is allowed. */
  onDontKnow?: () => void;
  /** Other buttons for this place: a hint, "just tell me". */
  extra?: ReactNode;
}

export function MusicAnswer({ music, busy, submitLabel, submitTestId, onAnswer, onSkip, onDontKnow, extra }: Props) {
  const [text, setText] = useState('');
  const [plays, setPlays] = useState(0);
  const group = useId();
  const hint = useId();
  return (
    <form
      className="space-y-4"
      data-testid="music-answer"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onAnswer(text, plays);
      }}
    >
      {music.notation && <Notation view={music.notation} />}
      {music.sound && (
        <div className="space-y-2 rounded-2xl border border-line bg-panel px-4 py-3" data-testid="listen">
          <PlayButton sound={music.sound} label="Play the sound" onPlayed={setPlays} />
          {/* Said plainly: this one is about hearing, and skipping it costs nothing. */}
          <p className="text-sm text-muted">This question is about hearing. You can play it as often as you like. If you can’t or don’t want to use sound, skip it: a skip is not counted as a miss.</p>
        </div>
      )}
      {music.choices.length > 0 ? (
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="mb-1 text-sm text-muted">{music.sound ? 'Choose what you heard.' : 'Choose one.'}</legend>
          {music.choices.map((choice) => (
            <label
              key={choice.value}
              className="flex min-h-13 cursor-pointer items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-2.5 transition-colors hover:border-fg/25 has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:font-semibold has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/20"
            >
              <input type="radio" name={group} className="size-6 shrink-0 accent-(--accent)" checked={text === choice.value} onChange={() => setText(choice.value)} />
              {choice.notation ? (
                <span className="min-w-0 flex-1">
                  {/* A rhythm is offered as notation, with its lengths in words as the choice's name. */}
                  <Staff abc={choice.notation.abc} description={choice.label} events={choice.notation.events.length} />
                  <span className="block text-sm text-muted">{choice.label}</span>
                </span>
              ) : (
                <span>{choice.label}</span>
              )}
            </label>
          ))}
        </fieldset>
      ) : (
        <label className="block max-w-md">
          <span className="mb-1.5 block text-sm font-semibold">Your answer</span>
          <Input value={text} disabled={busy} onChange={(e) => setText(e.target.value)} aria-describedby={hint} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} data-testid="music-text" />
          <span id={hint} className="mt-1.5 block text-sm text-muted">
            {music.input_hint}
          </span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy || !text.trim()} data-testid={submitTestId}>
          {submitLabel}
        </Button>
        {extra}
        {music.hearing && onSkip && (
          <Button type="button" variant="ghost" onClick={() => onSkip(plays)} disabled={busy} data-testid="skip-listening">
            Skip this one
          </Button>
        )}
        {onDontKnow && (
          <Button type="button" variant="ghost" onClick={onDontKnow} disabled={busy} data-testid="music-dont-know">
            I don’t know
          </Button>
        )}
      </div>
    </form>
  );
}

/** Shown once a listening question is over: the notes that were played, on a staff and in words. */
export function WhatWasPlayed({ view }: { view: MusicPublic['notation'] | undefined }) {
  return view ? <Notation view={view} caption="The notes in this question" playLabel="Hear it" /> : null;
}
