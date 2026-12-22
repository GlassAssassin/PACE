// The answer forms for the two picture exercises (spec/10 §10.7, §10.8): a drawing on the canvas,
// and an uploaded picture. Both offer what a learner who cannot draw or upload gets instead: the
// same question in words, when the exercise has one, and always a skip that is not counted.
// Everything here is drawn from what the server sent; the regions a right answer marks are not
// in the browser until the answer is shown.
import { ImageUp } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import type { ExercisePublic, LessonResponse, MediaUploadDto } from '@pace/core';
import { MAX_UPLOAD_BYTES, UPLOAD_REFUSALS, type MediaPublic, type MediaResponse, type MediaReveal, type Stroke } from '@pace/core/canvas';
import { api, type UploadResult } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Button, Notice, Textarea } from '../ui';
import { DrawCanvas, DrawingShown } from './DrawCanvas';

export const isMediaResponse = (r: { type: string } | null | undefined): r is MediaResponse => r?.type === 'draw_canvas' || r?.type === 'upload_critique';
/** The strokes of a stored drawing, for putting back on the canvas. */
export const strokesOf = (r: { type: string } | null | undefined): Stroke[] | undefined => (isMediaResponse(r) && r.type === 'draw_canvas' && r.strokes.length > 0 ? r.strokes : undefined);

interface AnswerProps {
  exercise: ExercisePublic;
  media: MediaPublic;
  /** `practice`: checked at once, with hints to hand. `verify`: handed in once, from memory. */
  mode: 'practice' | 'verify';
  busy: boolean;
  /** The last drawing, when the learner is trying again. */
  initial?: Stroke[];
  onSubmit: (response: LessonResponse) => void;
  /** Other buttons for this place: a hint, "just tell me". */
  extra?: ReactNode;
  /** "I don't know", where a blank answer is allowed. */
  onDontKnow?: () => void;
  /** Where an uploaded picture is sent. Left out, it goes to the lesson in the address bar; a review sitting supplies its own. */
  upload?: (file: Blob) => Promise<UploadResult>;
  /**
   * The four below are for an exam sitting and a transfer question. A lesson and a review pass none, and see no change.
   * `onDraft`: told what is on the form each time it changes (the strokes, the picture chosen, the words typed
   * instead), so a pause or the end of the time does not lose it.
   */
  onDraft?: (response: MediaResponse) => void;
  /** Words typed instead of a picture before a reload or a pause, put back in their box. */
  initialText?: string;
  /** The picture uploaded before a reload or a pause, shown again. */
  initialPicture?: MediaUploadDto | null;
  /** No skip is offered: the question is answered with a picture, in words, or "I don't know". */
  noSkip?: boolean;
  /**
   * Set on the placement card, where a written question stands in for the picture. It takes the
   * place of "Can't draw this?": one button that goes to the written question.
   */
  onStandIn?: () => void;
}

const SENT = 'To check it, the app sends the picture to the AI engine chosen in Settings. Everything sent is listed there, under “What was sent”.';

/** What is offered in place of a picture: the question in words, or a skip. Neither counts against the learner. */
function Instead({ exercise, media, busy, onSubmit, initialText, noSkip, onWords }: Pick<AnswerProps, 'exercise' | 'media' | 'busy' | 'onSubmit' | 'initialText' | 'noSkip'> & { onWords?: (text: string) => void }) {
  const [open, setOpen] = useState(!!initialText?.trim());
  const [text, setText] = useState(initialText ?? '');
  const panel = useId();
  // With no skip on offer and no question in words, there is nothing to put behind this button.
  if (noSkip && !media.alternative_md) return exercise.type === 'upload_critique' || (media.kind === 'draw' && media.mode === 'sketch') ? <p className="text-sm text-muted">{SENT}</p> : null;
  const upload = media.kind === 'upload';
  const empty: MediaResponse = upload ? { type: 'upload_critique', image_id: null } : { type: 'draw_canvas', strokes: [] };
  return (
    <div className="space-y-3">
      <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} data-testid="media-instead">
        {upload ? 'Can’t upload a picture?' : 'Can’t draw this?'}
      </Button>
      {open && (
        <div id={panel} className="space-y-3 rounded-2xl border border-line bg-panel px-4 py-3.5" data-testid="media-instead-panel">
          {media.alternative_md ? (
            <>
              <p className="font-semibold">Answer in words instead</p>
              <SafeMarkdown source={media.alternative_md} />
              <label className="block">
                <span className="sr-only">Your answer in words</span>
                <Textarea
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    onWords?.(e.target.value);
                  }}
                  disabled={busy}
                  data-testid="media-words"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" disabled={busy || !text.trim()} onClick={() => onSubmit({ ...empty, text })} data-testid="media-words-submit">
                  Use my answer in words
                </Button>
                {!noSkip && (
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => onSubmit({ ...empty, skipped: true })} data-testid="media-skip">
                    Skip this one
                  </Button>
                )}
              </div>
            </>
          ) : (
            <Button type="button" disabled={busy} onClick={() => onSubmit({ ...empty, skipped: true })} data-testid="media-skip">
              Skip this one
            </Button>
          )}
          <p className="text-sm text-muted">{noSkip ? 'An answer in words is judged by the same rubric as a picture.' : 'Either way is fine. A skip is recorded as not measured, and it does not count against you.'}</p>
        </div>
      )}
      {exercise.type === 'upload_critique' || (media.kind === 'draw' && media.mode === 'sketch') ? <p className="text-sm text-muted">{SENT}</p> : null}
    </div>
  );
}

/** Tells whoever asked (`onDraft`) what the form holds, each time that changes. Does nothing when nobody asked. */
function useDraft(onDraft: AnswerProps['onDraft'], response: MediaResponse): void {
  const key = JSON.stringify(response);
  const latest = useRef({ onDraft, response });
  latest.current = { onDraft, response };
  useEffect(() => {
    latest.current.onDraft?.(latest.current.response);
  }, [key]);
}

/**
 * What a picture form holds, as the answer it would be if it were handed in this instant. The form has two
 * parts, the picture and the words given instead, and the one used last is the answer: words typed after a
 * drawing replace it, exactly as "Use my answer in words" would, and a stroke drawn after that brings the drawing back.
 */
export function mediaDraft(picture: { type: 'draw_canvas'; strokes: Stroke[] } | { type: 'upload_critique'; image_id: string | null }, words: string, wordsLast: boolean): MediaResponse {
  if (wordsLast && words.trim()) return picture.type === 'draw_canvas' ? { type: 'draw_canvas', strokes: [], text: words } : { type: 'upload_critique', image_id: null, text: words };
  return picture;
}

function DrawAnswer({ exercise, media, mode, busy, initial, onSubmit, extra, onDontKnow, onDraft, initialText, noSkip, onStandIn }: AnswerProps & { media: Extract<MediaPublic, { kind: 'draw' }> }) {
  const [strokes, setStrokes] = useState<Stroke[]>(initial ?? []);
  const [words, setWords] = useState(initialText ?? '');
  // Which part of the form was used last: the canvas, or the words given instead.
  const [wordsLast, setWordsLast] = useState(!!initialText?.trim() && !(initial ?? []).length);
  const drawn = (next: Stroke[]) => {
    if (JSON.stringify(next) !== JSON.stringify(strokes)) setWordsLast(false);
    setStrokes(next);
  };
  const typed = (text: string) => {
    setWords(text);
    setWordsLast(true);
  };
  useDraft(onDraft, mediaDraft({ type: 'draw_canvas', strokes }, words, wordsLast));
  const marking = media.mode === 'mark';
  const label = mode === 'practice' ? (marking ? 'Check my marks' : 'Check my drawing') : marking ? 'Submit my marks' : 'Submit my drawing';
  return (
    <div className="space-y-3" data-testid="draw-answer">
      {marking && media.marks_wanted !== null && <p className="text-sm text-muted">{media.marks_wanted === 1 ? 'There is one place to mark.' : `There are ${media.marks_wanted} places to mark.`}</p>}
      <DrawCanvas height={media.height} backgroundSvg={media.background_svg} backgroundAlt={media.background_alt} mode={media.mode} initial={initial} disabled={busy} onChange={drawn} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={busy || strokes.length === 0} onClick={() => onSubmit({ type: 'draw_canvas', strokes })} data-testid={mode === 'practice' ? 'check-answer' : 'submit-verify'}>
          {label}
        </Button>
        {extra}
        {onDontKnow && (
          <Button type="button" variant="ghost" onClick={onDontKnow} disabled={busy} data-testid="dont-know">
            I don’t know
          </Button>
        )}
      </div>
      {onStandIn ? (
        <Button type="button" variant="ghost" size="sm" onClick={onStandIn} disabled={busy} data-testid="media-stand-in">
          Answer in writing instead
        </Button>
      ) : (
        <Instead exercise={exercise} media={media} busy={busy} onSubmit={onSubmit} initialText={initialText} noSkip={noSkip} onWords={typed} />
      )}
    </div>
  );
}

const kilobytes = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const kindOf = (mime: string): string => (mime === 'image/png' ? 'PNG' : mime === 'image/jpeg' ? 'JPEG' : mime === 'image/webp' ? 'WebP' : 'picture');

/** A stored picture, fetched with the session's own headers and shown from memory. Only its own profile is ever sent it. */
export function StoredPicture({ id, alt }: { id: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let made: string | null = null;
    let cancelled = false;
    setUrl(null);
    setMissing(false);
    api
      .picture(id)
      .then((blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => !cancelled && setMissing(true));
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);
  if (missing) return <p className="text-sm text-muted" data-testid="picture-missing">This picture is no longer on this computer.</p>;
  if (!url) return <p className="text-sm text-muted">Loading the picture…</p>;
  return <img src={url} alt={alt} className="max-h-96 max-w-full rounded-2xl border border-line bg-white" data-testid="stored-picture" />;
}

function UploadAnswer({ exercise, media, mode, busy, onSubmit, extra, onDontKnow, upload, onDraft, initialText, initialPicture, noSkip }: AnswerProps & { media: Extract<MediaPublic, { kind: 'upload' }> }) {
  const { lessonId } = useParams();
  const [picture, setPicture] = useState<MediaUploadDto | null>(initialPicture ?? null);
  const [words, setWords] = useState(initialText ?? '');
  // Which part of the form was used last: the picture, or the words given instead.
  const [wordsLast, setWordsLast] = useState(!!initialText?.trim() && !initialPicture);
  // Counts the edits to the words, so a picture that finishes uploading can tell whether words were typed after it was chosen.
  const wordEdits = useRef(0);
  const typed = (text: string) => {
    wordEdits.current++;
    setWords(text);
    setWordsLast(true);
  };
  useDraft(onDraft, mediaDraft({ type: 'upload_critique', image_id: picture?.id ?? null }, words, wordsLast));
  const [problem, setProblem] = useState<{ error: string; fix: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();

  const take = async (file: File | undefined): Promise<void> => {
    const send = upload ?? (lessonId ? (picked: Blob) => api.uploadPicture(lessonId, exercise.id, picked) : null);
    if (!file || !send) return;
    setProblem(null);
    // The size is checked here too, so nobody waits for 15 MB to travel only to be told no. Everything else is the server's to decide.
    if (file.size > MAX_UPLOAD_BYTES) return setProblem(UPLOAD_REFUSALS.too_large);
    setSending(true);
    const editsBefore = wordEdits.current;
    const result = await send(file);
    setSending(false);
    if (result.ok) {
      setPicture(result.picture);
      // The picture is the part used last, unless words were typed while it was on its way.
      if (wordEdits.current === editsBefore) setWordsLast(false);
    } else setProblem({ error: result.error, fix: result.fix });
    if (input.current) input.current.value = '';
  };
  const another = (): void => {
    // The picture was not handed in, so the server may forget it.
    if (picture) void api.removePicture(picture.id).catch(() => undefined);
    setPicture(null);
    setProblem(null);
  };

  return (
    <div className="space-y-3" data-testid="upload-answer">
      {picture ? (
        <div className="space-y-2" data-testid="upload-ready">
          <StoredPicture id={picture.id} alt="The picture you uploaded" />
          <p className="text-sm text-muted">
            Kept as a {kindOf(picture.mime)}, {picture.width} by {picture.height} pixels, {kilobytes(picture.bytes)}. Details stored inside the file, such as where and when a photo was taken, have been removed.
          </p>
        </div>
      ) : (
        <div
          className={`rounded-2xl border-2 border-dashed px-4 py-5 transition-colors ${over ? 'border-accent bg-accent-soft' : 'border-line bg-panel'}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void take(e.dataTransfer.files[0]);
          }}
          data-testid="upload-drop"
        >
          <label className="block">
            <span className="mb-1.5 flex items-center gap-2 font-semibold">
              <ImageUp className="size-5 text-accent" aria-hidden /> {media.deliverable}
            </span>
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy || sending}
              aria-describedby={hint}
              onChange={(e) => void take(e.target.files?.[0])}
              className="block min-h-11 w-full max-w-full cursor-pointer rounded-2xl border border-line bg-panel px-3 py-2 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-4 file:py-1.5 file:font-semibold file:text-accent focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60"
              data-testid="upload-file"
            />
          </label>
          <p id={hint} className="mt-2 text-sm text-muted">
            One PNG, JPEG or WebP picture, 15 MB at most. A photo or a screenshot is fine. You can also drop a file here.
          </p>
          {sending && <p className="mt-2 text-sm" role="status">Uploading and checking the picture…</p>}
        </div>
      )}
      {problem && (
        <div data-testid="upload-problem">
          <Notice tone="warn" title={problem.error}>
            {problem.fix && <p>{problem.fix}</p>}
          </Notice>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={busy || sending || !picture} onClick={() => picture && onSubmit({ type: 'upload_critique', image_id: picture.id })} data-testid={mode === 'practice' ? 'check-answer' : 'submit-verify'}>
          {mode === 'practice' ? 'Check my picture' : 'Submit my picture'}
        </Button>
        {picture && (
          <Button type="button" onClick={another} disabled={busy} data-testid="upload-another">
            Choose a different picture
          </Button>
        )}
        {extra}
        {onDontKnow && (
          <Button type="button" variant="ghost" onClick={onDontKnow} disabled={busy} data-testid="dont-know">
            I don’t know
          </Button>
        )}
      </div>
      <Instead exercise={exercise} media={media} busy={busy} onSubmit={onSubmit} initialText={initialText} noSkip={noSkip} onWords={typed} />
    </div>
  );
}

/** The answer form for a drawing or an upload. */
export function MediaAnswer(props: AnswerProps) {
  return props.media.kind === 'draw' ? <DrawAnswer {...props} media={props.media} /> : <UploadAnswer {...props} media={props.media} />;
}

/** A picture answer that was given, shown as it was: the drawing, the picture, the words, or that it was skipped. */
export function MediaGiven({ media, response, reveal }: { media: MediaPublic; response: MediaResponse; reveal?: MediaReveal | null }) {
  if (response.skipped) return <>Skipped.</>;
  if (response.type === 'draw_canvas' && response.strokes.length > 0 && media.kind === 'draw') {
    return <DrawingShown height={media.height} backgroundSvg={media.background_svg} backgroundAlt={media.background_alt} strokes={response.strokes} reveal={reveal?.targets} />;
  }
  if (response.type === 'upload_critique' && response.image_id) return <StoredPicture id={response.image_id} alt="The picture you uploaded" />;
  return <>{response.text?.trim() || 'I don’t know.'}</>;
}
