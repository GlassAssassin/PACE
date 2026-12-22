// "Check the grader by hand" (Settings): the person who runs this installation marks a sample of
// the grader's test answers, one at a time, without seeing the grade each was expected to get.
// It is for the owner, not for a learner: nothing here is about anyone's learning, and nothing of
// it is shown on a learner's pages. No AI is called and nothing is sent anywhere.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Flag } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { GoldSetName, OwnerGrade, OwnerMarkItemDto, OwnerMarksStateDto } from '@pace/core';
import { api } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, Card, Input, Meter, Notice, PageHeader } from '../ui';
import { GRADE } from './Lesson';

/** A grade as shown here: the owner's four choices, or the grader's "couldn't be graded". */
type ShownGrade = OwnerGrade | 'ungradable';

const SET_LABEL: Record<GoldSetName, string> = {
  assessor: 'Recall question',
  transfer: 'Question in a new setting',
  exam: 'Exam question',
  capstone: 'Project',
};

/** The grader's own three grades, in the words the app uses for them, and the rule that decides between them. */
const CHOICES: { grade: OwnerGrade; label: string; means: string }[] = [
  { grade: 'recalled', label: GRADE.recalled.label, means: 'Every point a full answer needs is fully there.' },
  { grade: 'partial', label: GRADE.partial.label, means: 'The most important point is there, at least in part, but something is missing or only half right.' },
  { grade: 'lapsed', label: GRADE.lapsed.label, means: 'The most important point is missing or wrong, whatever else is right.' },
  { grade: 'cant_judge', label: 'I can’t judge this one', means: 'You don’t know the subject well enough to say. It is counted, and left out of the comparison.' },
];
const labelOf = (grade: ShownGrade): string => (grade === 'cant_judge' ? 'I can’t judge this one' : GRADE[grade].label);
const toneOf = (grade: ShownGrade) => (grade === 'cant_judge' ? 'neutral' : GRADE[grade].tone);
const NOTE_MAX = 300;

function GradeBadge({ grade }: { grade: ShownGrade }) {
  return <Badge tone={toneOf(grade)}>{labelOf(grade)}</Badge>;
}

/** The question, what a full answer needs, and the answer to mark. Nothing here says what grade is expected. */
function AnswerToMark({ item }: { item: OwnerMarkItemDto }) {
  const weighted = item.rubric.some((r) => r.points !== 1);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{SET_LABEL[item.set]}</Badge>
        <Badge>Subject: {item.subject}</Badge>
      </div>
      <section aria-labelledby="gc-question">
        <h3 id="gc-question" className="mb-1.5 text-sm font-bold text-muted">
          The question
        </h3>
        <div className="text-[17px]">
          <SafeMarkdown source={item.questionMd} />
        </div>
      </section>
      {item.claim && (
        <section aria-labelledby="gc-claim">
          <h3 id="gc-claim" className="mb-1.5 text-sm font-bold text-muted">
            The idea being tested
          </h3>
          <p>{item.claim}</p>
        </section>
      )}
      <section aria-labelledby="gc-rubric">
        <h3 id="gc-rubric" className="mb-1.5 text-sm font-bold text-muted">
          What a full answer needs
        </h3>
        <ol className="space-y-2" data-testid="gc-rubric">
          {item.rubric.map((r, i) => (
            <li key={i} className="flex gap-3 rounded-2xl border border-line px-3.5 py-2.5">
              <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-sunken text-xs font-bold text-muted">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="break-words">{r.criterion}</p>
                {(r.core || weighted) && (
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
                    {r.core && <Badge tone="accent">Most important</Badge>}
                    {weighted && <span>{r.points === 1 ? '1 point' : `${r.points} points`}</span>}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </section>
      {item.answerKeyMd && (
        <section aria-labelledby="gc-key">
          <h3 id="gc-key" className="mb-1.5 text-sm font-bold text-muted">
            Answer key
          </h3>
          <div className="rounded-2xl border border-line px-4 py-3">
            <SafeMarkdown source={item.answerKeyMd} />
          </div>
        </section>
      )}
      <section aria-labelledby="gc-answer">
        <h3 id="gc-answer" className="mb-1.5 text-sm font-bold text-muted">
          The answer to mark
        </h3>
        <p className="rounded-2xl border-l-4 border-accent bg-sunken px-4 py-3.5 text-[17px] leading-relaxed break-words whitespace-pre-wrap" data-testid="gc-answer">
          {item.answer}
        </p>
      </section>
    </div>
  );
}

/** Choosing a grade: the first time blind, afterwards as a change that is kept beside the first. */
function MarkForm({ item, busy, onSave, onCancel }: { item: OwnerMarkItemDto; busy: boolean; onSave: (grade: OwnerGrade, note: string) => void; onCancel?: () => void }) {
  const changing = item.mark !== null;
  const [grade, setGrade] = useState<OwnerGrade | null>(item.mark?.current ?? null);
  const [note, setNote] = useState('');
  const same = changing && grade === item.mark?.current;
  return (
    <form
      className="space-y-4"
      data-testid="gc-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (grade && !same) onSave(grade, note);
      }}
    >
      <fieldset>
        <legend className="mb-1 text-lg font-semibold">{changing ? 'Change your grade' : 'Your grade'}</legend>
        <p className="mb-3 text-sm text-muted">
          {changing
            ? 'Your first grade stays the one that counts, because it was given before you saw the gold grade. A change is kept beside it, as a change.'
            : 'Grade it the way the app does: go by the points above, not by how well it reads. You will see the gold grade as soon as you save.'}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {CHOICES.map((c) => (
            <label
              key={c.grade}
              className="flex cursor-pointer gap-3 rounded-2xl border border-line px-3.5 py-3 transition-colors hover:bg-sunken has-checked:border-accent has-checked:bg-accent-soft"
              data-testid={`gc-choice-${c.grade}`}
            >
              <input type="radio" name={`gc-grade-${item.sid}`} value={c.grade} checked={grade === c.grade} onChange={() => setGrade(c.grade)} className="mt-0.5 size-6 shrink-0 accent-(--accent)" />
              <span className="min-w-0">
                <span className="block font-semibold">{c.label}</span>
                <span className="block text-sm text-muted">{c.means}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="mb-1.5 block text-sm font-semibold">{changing ? 'Why you changed it (optional)' : 'Why (optional, one line)'}</span>
        <Input value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} data-testid="gc-note" />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={!grade || same || busy} data-testid="gc-save">
          {busy ? 'Saving…' : changing ? 'Save the change' : 'Save my grade'}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} data-testid="gc-cancel-change">
            Keep it as it is
          </Button>
        )}
        {!grade && <span className="text-sm text-muted">Pick one of the four to go on.</span>}
      </div>
    </form>
  );
}

/** Shown only once the answer is marked: the gold grade, the reason the gold set gives, and what the owner can do about a difference. */
function Reveal({
  item,
  busy,
  last,
  onChange,
  onFlag,
  onNext,
}: {
  item: OwnerMarkItemDto;
  busy: boolean;
  last: boolean;
  onChange: (grade: OwnerGrade, note: string) => void;
  onFlag: (flagged: boolean, note: string) => void;
  onNext: () => void;
}) {
  const mark = item.mark!;
  const reveal = item.reveal!;
  const [changing, setChanging] = useState(false);
  const [flagNote, setFlagNote] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  // The gold grade has just appeared: put the keyboard, and a screen reader, on it.
  useEffect(() => heading.current?.focus(), []);
  const counted = mark.first !== 'cant_judge';
  const agrees = mark.first === reveal.gold;
  return (
    <div className="space-y-4" data-testid="gc-reveal">
      <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
        {!counted ? 'Left out of the comparison' : agrees ? 'You and the gold grade agree' : 'You and the gold grade differ'}
      </h3>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-line px-4 py-3">
          <dt className="text-sm font-semibold text-muted">Your grade</dt>
          <dd className="mt-1.5" data-testid="gc-your-grade">
            <GradeBadge grade={mark.first} />
            {mark.changes > 0 && (
              <p className="mt-2 text-sm text-muted" data-testid="gc-changed">
                Changed afterwards to <strong className="text-fg">{labelOf(mark.current)}</strong>. Your first grade is still the one that counts.
              </p>
            )}
            {mark.note && <p className="mt-2 text-sm break-words text-muted">Your note: {mark.note}</p>}
          </dd>
        </div>
        <div className="rounded-2xl border border-line px-4 py-3">
          <dt className="text-sm font-semibold text-muted">Gold grade</dt>
          <dd className="mt-1.5" data-testid="gc-gold-grade">
            <GradeBadge grade={reveal.gold} />
            {reveal.grader.length > 0 && (
              <p className="mt-2 text-sm text-muted" data-testid="gc-grader">
                In the last real audit the grader gave: {reveal.grader.map((g) => labelOf(g)).join(', ')}.
              </p>
            )}
          </dd>
        </div>
      </dl>
      <div>
        <h4 className="mb-1 text-sm font-bold text-muted">The reason the gold set gives</h4>
        <p className="break-words whitespace-pre-wrap" data-testid="gc-rationale">
          {reveal.rationale}
        </p>
        <p className="mt-2 text-sm text-muted">Kind of case: {reveal.caseType}.</p>
      </div>
      {reveal.disputed && <Notice tone="neutral" title="The gold set itself calls this one arguable">{reveal.disputed}</Notice>}
      {reveal.stale && <Notice tone="warn">This answer’s text has changed since you marked it, so your mark is left out of the figures.</Notice>}

      {mark.flagged ? (
        <Notice tone="warn" title="Flagged: the gold grade looks wrong">
          <p>{mark.flagNote ? `You wrote: ${mark.flagNote}` : 'Recorded in the marks file.'} Nothing in the gold set has been changed: that stays an edit someone makes on purpose.</p>
          <div className="mt-2.5">
            <Button size="sm" onClick={() => onFlag(false, '')} disabled={busy} data-testid="gc-unflag">
              Take the flag off
            </Button>
          </div>
        </Notice>
      ) : (
        mark.canFlag && (
          <div className="rounded-2xl border border-line px-4 py-3.5" data-testid="gc-flag-box">
            <p className="font-semibold">Think the gold grade is the one that is wrong?</p>
            <p className="mt-0.5 text-sm text-muted">Flag it. That is written down beside your mark; the gold set itself is not changed.</p>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className="block min-w-0 flex-1 basis-64">
                <span className="mb-1.5 block text-sm font-semibold">What looks wrong (optional)</span>
                <Input value={flagNote} maxLength={NOTE_MAX} onChange={(e) => setFlagNote(e.target.value)} data-testid="gc-flag-note" />
              </label>
              <Button onClick={() => onFlag(true, flagNote)} disabled={busy} data-testid="gc-flag">
                <Flag className="size-4" aria-hidden />
                The gold grade looks wrong
              </Button>
            </div>
          </div>
        )
      )}

      {changing ? (
        <div className="rounded-2xl border border-line px-4 py-4">
          <MarkForm
            item={item}
            busy={busy}
            onSave={(grade, note) => {
              onChange(grade, note);
              setChanging(false);
            }}
            onCancel={() => setChanging(false)}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={onNext} data-testid="gc-next">
            {last ? 'Finish' : 'Next answer'}
            <ArrowRight className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" onClick={() => setChanging(true)} data-testid="gc-change">
            Change my grade
          </Button>
        </div>
      )}
    </div>
  );
}

function Summary({ state }: { state: OwnerMarksStateDto }) {
  const s = state.summary;
  if (s.marked === 0) return null;
  return (
    <p className="text-sm text-muted" data-testid="gc-summary">
      So far, over every sample: {s.marked} marked. Of the {s.counted} you gave a grade to, {s.agree} {s.agree === 1 ? 'has' : 'have'} the same gold grade and {s.differ} {s.differ === 1 ? 'differs' : 'differ'}.
      {s.cantJudge > 0 && ` ${s.cantJudge} you couldn’t judge.`}
      {s.flagged > 0 && ` ${s.flagged} flagged.`}
    </p>
  );
}

export function GraderCheckPage() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['owner-marks'], queryFn: api.ownerMarks });
  const store = (next: OwnerMarksStateDto) => qc.setQueryData(['owner-marks'], next);
  // A refusal (the marks file was changed under the page, say) is followed by a fresh look at how things stand.
  const failed = () => void qc.invalidateQueries({ queryKey: ['owner-marks'] });
  // Which answer is on screen. Null means "wherever marking had got to": the first one without a mark, or the end.
  const [at, setAt] = useState<number | null>(null);
  const newSample = useMutation({
    mutationFn: api.newOwnerSample,
    onSuccess: (next) => {
      store(next);
      setAt(0);
    },
    onError: failed,
  });
  const mark = useMutation({ mutationFn: (v: { sid: string; grade: OwnerGrade; note: string }) => api.ownerMark(v.sid, v.grade, v.note), onSuccess: store, onError: failed });
  const flag = useMutation({ mutationFn: (v: { sid: string; flagged: boolean; note: string }) => api.ownerFlag(v.sid, v.flagged, v.note), onSuccess: store, onError: failed });
  const top = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    // After moving to another answer, start reading from its top. Not on the first load.
    if (moved.current) top.current?.focus();
    moved.current = false;
  }, [at]);

  const data = query.data;
  const header = (
    <PageHeader
      eyebrow={
        <Link to="/settings" className="inline-flex min-h-6 items-center gap-1.5 rounded-lg text-accent hover:underline" data-testid="gc-back">
          <ArrowLeft className="size-4" aria-hidden />
          Settings
        </Link>
      }
      title="Check the grader by hand"
      sub="Mark a sample of the grader’s test answers yourself, without seeing the grade each one was expected to get."
    />
  );
  if (query.isLoading) return <div className="space-y-6">{header}</div>;
  if (query.isError || !data) {
    return (
      <div className="space-y-6">
        {header}
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'This page could not be loaded.'}</Notice>
      </div>
    );
  }
  // A copy of PACE with no test answers has nothing to mark: it shows one plain line saying why, and nothing else.
  if (!data.available && data.reason === 'no_gold') {
    return (
      <p className="max-w-2xl text-[17px]" data-testid="gc-unavailable">
        {data.message}
      </p>
    );
  }
  if (!data.available) {
    return (
      <div className="space-y-6" data-testid="grader-check">
        {header}
        <div data-testid="gc-unavailable">
          <Notice tone="danger" title="The marks can’t be read">
            {data.message}
          </Notice>
        </div>
      </div>
    );
  }

  const error = (newSample.error ?? mark.error ?? flag.error) as Error | null;
  const busy = newSample.isPending || mark.isPending || flag.isPending;
  const sample = data.sample;
  const items = sample?.items ?? [];
  const firstUnmarked = items.findIndex((i) => !i.mark);
  const index = at ?? (firstUnmarked === -1 ? items.length : firstUnmarked);
  const item = items[index];
  const go = (to: number) => {
    moved.current = true;
    setAt(Math.max(0, Math.min(items.length, to)));
  };
  /** Saves a mark and stays on the answer, so the gold grade is read before moving on. */
  const save = (sid: string, grade: OwnerGrade, note: string) => {
    setAt(index);
    mark.mutate({ sid, grade, note });
  };

  return (
    <div className="space-y-6" data-testid="grader-check">
      {header}
      {error && <Notice tone="danger">{error.message}</Notice>}

      {!sample && (
        <Card title="How this works">
          <div className="max-w-2xl space-y-3" data-testid="gc-intro">
            <p>
              The app’s grader is checked against a set of test answers, each with the grade it is expected to get: its <strong>gold grade</strong>. Those gold grades were written by an AI of the same family as the
              grader, so the two agreeing proves less than it seems. Your marks are the check on that.
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                You get {data.sampleSize} answers, one at a time: the question, what a full answer needs, and the answer. It takes about twenty minutes. You can stop at any point and come back; what you have marked is
                kept.
              </li>
              <li>You pick the grade you would give, or say you can’t judge it. Only then do you see the gold grade and its reason.</li>
              <li>Where you differ, you can flag the gold grade as wrong. Nothing in the test set is changed by that.</li>
              <li>These are written examples, not anyone’s real answers. No AI is used here and nothing is sent anywhere.</li>
            </ul>
            <div className="pt-2">
              <Button variant="primary" onClick={() => newSample.mutate()} disabled={busy} data-testid="gc-start">
                {newSample.isPending ? 'Choosing answers…' : 'Start marking'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {sample && (
        <>
          <div data-testid="gc-progress">
            <Meter value={items.length ? sample.marked / items.length : 0} label={`${sample.marked} of ${items.length} marked`} />
          </div>

          {item ? (
            <Card>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 ref={top} tabIndex={-1} className="text-xl font-semibold outline-none" data-testid="gc-position">
                  Answer {index + 1} of {items.length}
                </h2>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => go(index - 1)} disabled={index === 0} data-testid="gc-prev">
                    <ArrowLeft className="size-4" aria-hidden />
                    Back
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => go(index + 1)} data-testid="gc-skip">
                    {item.mark ? 'Next' : 'Skip for now'}
                    <ArrowRight className="size-4" aria-hidden />
                  </Button>
                </div>
              </div>
              <AnswerToMark item={item} />
              <div className="mt-6 border-t border-line pt-5">
                {item.mark && item.reveal ? (
                  <Reveal
                    key={`${item.sid}-revealed`}
                    item={item}
                    busy={busy}
                    last={sample.finished && index === items.length - 1}
                    onChange={(grade, note) => save(item.sid, grade, note)}
                    onFlag={(flagged, note) => flag.mutate({ sid: item.sid, flagged, note })}
                    onNext={() => go(index + 1)}
                  />
                ) : (
                  <MarkForm key={item.sid} item={item} busy={busy} onSave={(grade, note) => save(item.sid, grade, note)} />
                )}
              </div>
            </Card>
          ) : (
            <Card title={sample.finished ? 'This sample is done' : 'That is the end of the sample'}>
              <div className="max-w-2xl space-y-3" data-testid="gc-end">
                {sample.finished ? (
                  <>
                    <p>Every answer in this sample has your mark. The marks are saved; nothing else needs doing here.</p>
                    <p className="text-muted">
                      To see what they say about the grader, write the audit report again (<code className="font-mono text-sm">pnpm eval:grader --render</code> with the saved audit, as <code className="font-mono text-sm">evals/gold/README.md</code>{' '}
                      shows) and commit the marks file with it.
                    </p>
                  </>
                ) : (
                  <p>
                    {items.length - sample.marked} of these {items.length} still {items.length - sample.marked === 1 ? 'has' : 'have'} no mark. You can go back to them now or another day.
                  </p>
                )}
                <div className="flex flex-wrap gap-3 pt-1">
                  {!sample.finished && (
                    <Button variant="primary" onClick={() => go(firstUnmarked)} data-testid="gc-resume">
                      Go to the next one without a mark
                    </Button>
                  )}
                  <Button onClick={() => go(items.length - 1)} data-testid="gc-review">
                    Look back over the answers
                  </Button>
                </div>
              </div>
            </Card>
          )}

          <Card title="Another sample">
            <div className="max-w-2xl space-y-3">
              <p className="text-muted">
                {data.unmarked === 0
                  ? 'Every answer in the test sets has a mark. There is nothing left to sample.'
                  : `${data.unmarked} of the ${data.goldAnswers} test answers have no mark yet. A new sample is drawn from those. Your marks so far are kept and still count${sample.finished ? '.' : '; answers in this sample that you have not marked go back into the pool.'}`}
              </p>
              <Button onClick={() => newSample.mutate()} disabled={busy || data.unmarked === 0} data-testid="gc-new-sample">
                {newSample.isPending ? 'Choosing answers…' : 'Start a new sample'}
              </Button>
            </div>
          </Card>
        </>
      )}

      <div className="space-y-1">
        <Summary state={data} />
        <p className="text-sm break-words text-muted" data-testid="gc-file">
          Your marks are kept in <span className="font-mono">{data.marksFile}</span>. They belong to this installation, not to a profile.
        </p>
      </div>
    </div>
  );
}
