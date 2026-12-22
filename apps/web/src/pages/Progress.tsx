// The retention and come-back dashboard (spec/14 §14.7), the same figures for one skill, and
// transfer questions (spec/09 §9.7). Everything shown is a count from the learner's own reviews:
// no percentages of other people, no streaks, and "unmeasured" where no review fell.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Shuffle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import type { LessonResponse, RetentionReport, RetentionWindow, TransferPlayDto, TransferTally } from '@pace/core';
import { api } from '../api';
import { AudioAnswer, audioGiven } from '../audio/AudioAnswer';
import { isMediaResponse, MediaAnswer, MediaGiven } from '../canvas/MediaExercise';
import { isStrokeResponse, StrokeAnswer, StrokeGiven } from '../handwriting/StrokeExercise';
import { Button, ButtonLink, Card, Notice, PageHeader, SkillGlyph, Textarea } from '../ui';
import { CONFIDENCE, GRADE, Question } from './Lesson';

const ideas = (n: number) => `${n} ${n === 1 ? 'idea' : 'ideas'}`;

/** One checkpoint's headline, in words. Built here from the counts, never from a guess. */
function headline(w: RetentionWindow): { big: string; small: string } {
  if (w.reached === 0) return { big: 'Too soon to tell', small: 'Nothing was learned long enough ago yet.' };
  if (w.measured === 0) return { big: 'Unmeasured', small: `${ideas(w.reached)} reached this point, and none had a review near it.` };
  return { big: `${w.recalled} of ${w.measured} recalled`, small: `Out of the ${ideas(w.measured)} that had a review near this point.` };
}

const SEGMENTS = [
  { key: 'recalled', label: 'Recalled', className: 'bg-ok' },
  { key: 'partly', label: 'Partly', className: 'bg-warn' },
  { key: 'missed', label: 'Missed', className: 'bg-danger' },
  { key: 'unmeasured', label: 'Unmeasured', className: 'bg-muted/40' },
] as const;

function WindowTile({ w }: { w: RetentionWindow }) {
  const h = headline(w);
  const parts = SEGMENTS.map((s) => ({ ...s, n: w[s.key] })).filter((s) => s.n > 0);
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line/70 bg-panel p-4" data-testid={`retention-${w.days}`}>
      <div>
        <p className="text-xs font-bold tracking-wider text-muted uppercase">About {w.days} days on</p>
        <p className="mt-1 font-display text-2xl leading-tight font-bold" data-testid={`retention-${w.days}-headline`}>
          {h.big}
        </p>
        <p className="mt-1 text-sm text-muted">{h.small}</p>
      </div>
      {w.reached > 0 && (
        // The bar repeats the counts listed under it; every segment is also named in words.
        <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
          {parts.map((s) => (
            <div key={s.key} className={`${s.className} h-full min-w-1.5 rounded-full`} style={{ flexGrow: s.n }} title={`${s.label}: ${s.n}`} />
          ))}
        </div>
      )}
      <ul className="mt-auto space-y-1 text-sm">
        {parts.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span className={`${s.className} size-2.5 shrink-0 rounded-full`} aria-hidden />
            <span>
              {s.label}: <span className="font-semibold tabular-nums">{s.n}</span>
              {s.key === 'unmeasured' ? ` (no review ${w.from} to ${w.to} days after learning)` : ''}
            </span>
          </li>
        ))}
        {w.tooSoon > 0 && (
          <li className="flex items-center gap-2 text-muted">
            <span className="size-2.5 shrink-0 rounded-full border border-muted/60" aria-hidden />
            <span>
              Too soon to tell: <span className="font-semibold tabular-nums">{w.tooSoon}</span>
            </span>
          </li>
        )}
      </ul>
    </div>
  );
}

function TransferLine({ t }: { t: TransferTally }) {
  if (t.tried === 0) return <p className="text-muted">No questions in a new setting yet. One is offered once a memory has held for more than three weeks.</p>;
  return (
    <p data-testid="transfer-tally">
      Used in a new setting: <span className="font-semibold">{t.used} of {t.tried}</span> {t.tried === 1 ? 'try' : 'tries'}
      {t.partly > 0 ? `, ${t.partly} partly` : ''}
      {t.notYet > 0 ? `, ${t.notYet} not yet` : ''}. This is a separate measure; it never changes your reviews.
    </p>
  );
}

function Retention({ report, transfer }: { report: RetentionReport; transfer: TransferTally }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        {report.windows.map((w) => (
          <WindowTile key={w.days} w={w} />
        ))}
      </div>
      <p data-testid="came-back">
        Came back for a review: <span className="font-semibold">{report.cameBack} of {report.taught}</span> {report.taught === 1 ? 'idea' : 'ideas'} you were taught.
      </p>
      <TransferLine t={transfer} />
    </div>
  );
}

const useDashboard = () => useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard });

/** What has stuck, for one skill, on that skill's page (spec/13, screen 7). */
export function SkillRetentionCard({ skillId }: { skillId: string }) {
  const query = useDashboard();
  const own = query.data?.skills.find((s) => s.id === skillId);
  if (!own) return null;
  return (
    <Card title="What has stuck" action={<Link to="/progress" className="text-sm font-semibold text-accent hover:underline">All skills</Link>}>
      <div data-testid="skill-retention">
        <Retention report={own.report} transfer={own.transfer} />
      </div>
    </Card>
  );
}

export function ProgressPage() {
  const query = useDashboard();
  const d = query.data;
  return (
    <div className="space-y-8">
      <PageHeader title="Progress" sub="What you still recall some time after learning it, counted from your own reviews. Where there was no review to go on, it says so." />
      {query.error && <Notice tone="danger">{(query.error as Error).message}</Notice>}
      {d && d.overall.taught === 0 && (
        <Notice title="Nothing to count yet">
          Once you finish a lesson, the ideas in it appear here. The first figures arrive a few days later, after their first reviews.
        </Notice>
      )}
      {d && d.overall.taught > 0 && (
        <>
          <Card title="Everything you’re learning">
            <div data-testid="dashboard-overall">
              <Retention report={d.overall} transfer={d.transfer} />
            </div>
          </Card>
          {d.skills.length > 1 &&
            d.skills.map((s) => (
              <Card
                key={s.id}
                title={
                  <span className="flex items-center gap-3">
                    <SkillGlyph id={s.id} title={s.title} size="sm" /> {s.title}
                  </span>
                }
                action={<Link to={`/skills/${s.id}`} className="text-sm font-semibold text-accent hover:underline">Open the course</Link>}
              >
                <div data-testid={`dashboard-skill-${s.id}`}>
                  <Retention report={s.report} transfer={s.transfer} />
                </div>
              </Card>
            ))}
          <Card title="How to read this">
            <ul className="list-disc space-y-1.5 pl-5 text-[15px]">
              <li>Each column looks at ideas a set time after you learned them: the first review that fell 4 to 14 days on, 21 to 45 days on, and 60 to 120 days on.</li>
              <li>“Unmeasured” means that point was reached and no review happened near it. It is counted, not left out, and never filled in with a guess.</li>
              <li>Only your first try at a review counts. A second try after a miss does not.</li>
              <li>{d.graderNote}</li>
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

/** On Today: the one question in a new setting that is on offer, if there is one. */
export function TransferOffer() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['transferOffer'], queryFn: api.transferOffer });
  const offer = query.data?.offer;
  // "Not now" puts the question away for a month, the same as answering it would.
  const skip = useMutation({
    mutationFn: (o: { skillId: string; nodeKey: string }) => api.transferSkip(o.skillId, o.nodeKey),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['transferOffer'] }),
  });
  if (!offer) return null;
  return (
    <Card className="animate-rise">
      <div className="flex flex-wrap items-center gap-4" data-testid="transfer-offer">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
          <Shuffle className="size-6" />
        </span>
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-lg font-semibold">One question in a new setting</h2>
          <p className="text-muted">
            “{offer.nodeTitle}” from {offer.skillTitle} has held for weeks. See whether you can use it somewhere new. It is its own measure and doesn’t change your reviews.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to={`/transfer/${offer.skillId}/${offer.nodeKey}`} variant="primary" data-testid="transfer-open">
            Try it <ArrowRight className="size-4" aria-hidden />
          </ButtonLink>
          <Button variant="ghost" onClick={() => skip.mutate(offer)} disabled={skip.isPending} data-testid="transfer-skip">
            Not now
          </Button>
        </div>
      </div>
    </Card>
  );
}

const CRITERION = { met: 'Present: ', partly: 'Partly: ', missed: 'Missing: ' } as const;

export function TransferPage() {
  const { skillId = '', nodeKey = '' } = useParams();
  const qc = useQueryClient();
  const key = ['transfer', skillId, nodeKey];
  const query = useQuery({ queryKey: key, queryFn: () => api.transfer(skillId, nodeKey) });
  const [text, setText] = useState('');
  const store = (dto: TransferPlayDto) => {
    qc.setQueryData(key, dto);
    void qc.invalidateQueries({ queryKey: ['transferOffer'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const answer = useMutation({ mutationFn: (t: string) => api.transferAnswer(skillId, nodeKey, t), onSuccess: store });
  // An answer to the question in the form its idea is taught in: what a device measured, a drawing, a picture, or words given instead of a picture.
  const respond = useMutation({ mutationFn: (r: { itemId: string; response: LessonResponse }) => api.transferRespond(skillId, nodeKey, r.itemId, r.response), onSuccess: store });
  // "Do the other question instead": the written question, in place of the sound one. It can be changed back until an answer is given.
  const [written, setWritten] = useState(false);
  const confidence = useMutation({ mutationFn: (v: number | null) => api.transferConfidence(skillId, nodeKey, v), onSuccess: store });
  const regrade = useMutation({ mutationFn: () => api.transferRegrade(skillId, nodeKey), onSuccess: store });
  // "Not now", the same as on Today's card: the question is put away and this idea is not asked about in a new setting for a month.
  const [putAway, setPutAway] = useState(false);
  const skip = useMutation({
    mutationFn: () => api.transferSkip(skillId, nodeKey),
    onSuccess: () => {
      setPutAway(true);
      void qc.invalidateQueries({ queryKey: ['transferOffer'] });
    },
  });
  const busy = answer.isPending || respond.isPending || confidence.isPending || regrade.isPending || skip.isPending;
  const error = (answer.error ?? respond.error ?? confidence.error ?? regrade.error ?? skip.error) as Error | null;

  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.isError || !query.data) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{(query.error as Error | null)?.message ?? 'That question could not be loaded.'}</Notice>
        <Link to="/" className="font-semibold text-accent underline">
          Back to Today
        </Link>
      </div>
    );
  }
  const t = query.data;
  // While it waits for an answer, a sound question can give way to the written one. A picture question carries its own "answer in words".
  const asked = t.phase === 'answer' && written && t.written ? t.written : t.exercise;
  const sound = t.phase === 'answer' ? asked?.audio : undefined;
  const media = t.phase === 'answer' ? asked?.media : undefined;
  const stroke = t.phase === 'answer' ? asked?.stroke : undefined;
  const notNow = (
    <>
      <div>
        <Button variant="ghost" onClick={() => skip.mutate()} disabled={busy} data-testid="transfer-not-now">
          Not now
        </Button>
      </div>
      <p className="text-sm text-muted">“Not now” puts this question away for about a month. It is not an answer, and nothing is recorded.</p>
    </>
  );
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header className="space-y-2">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> Today
        </Link>
        <h1 className="text-2xl font-bold">In a new setting</h1>
        <p className="text-muted">
          {t.nodeTitle} · {t.skillTitle}
        </p>
      </header>

      {putAway ? (
        <div className="space-y-3" data-testid="transfer-put-away">
          <Notice title="Put away for now">Nothing was recorded. This idea won’t be asked about in a new setting again for about a month, and your reviews carry on as before.</Notice>
          <ButtonLink to="/" variant="primary">
            Back to Today
          </ButtonLink>
        </div>
      ) : t.phase === 'closed' ? (
        <Notice>There is no question on this idea right now. One is offered at most once a month, once the memory has held for more than three weeks.</Notice>
      ) : (
        <Card>
          <div className="space-y-4" data-testid="transfer">
            {asked && (
              <div className="text-lg">
                <Question exercise={asked} />
              </div>
            )}
            {t.phase === 'answer' && t.notMeasured && (
              // Nothing was recorded, and nothing about the answer is shown: the question is simply still open.
              <div data-testid="transfer-not-measured">
                <Notice tone="warn" title="That could not be measured, so nothing was recorded">
                  <p>{t.notMeasured}</p>
                  <p className="mt-2">You can try again{t.written ? ', do the written question instead,' : ''} or put the question away with “Not now”.</p>
                </Notice>
              </div>
            )}
            {t.phase === 'answer' && asked && sound && (
              <>
                <p className="text-sm text-muted">No hints. This checks whether the idea comes to mind somewhere it wasn’t taught. It doesn’t change when your reviews come up. Take as many tries as you like before you submit.</p>
                <AudioAnswer exercise={asked} mode="verify" busy={busy} onSubmit={(response) => respond.mutate({ itemId: asked.id, response })} onAlternative={t.written ? () => setWritten(true) : undefined} noLater />
                {notNow}
              </>
            )}
            {t.phase === 'answer' && asked && media && (
              <>
                <p className="text-sm text-muted">No hints. This checks whether the idea comes to mind somewhere it wasn’t taught. It doesn’t change when your reviews come up.</p>
                {t.noImageCall && (
                  <div data-testid="transfer-no-image-call">
                    <Notice tone="warn" title="A picture can’t be judged right now">
                      <p>Today’s limit on AI calls is used up, and a picture needs one to be judged. An answer given now is saved and can be graded when calls are available again, or you can put the question away with “Not now”.</p>
                    </Notice>
                  </div>
                )}
                <MediaAnswer
                  exercise={asked}
                  media={media}
                  mode="verify"
                  busy={busy}
                  onSubmit={(response) => respond.mutate({ itemId: asked.id, response })}
                  onDontKnow={() => respond.mutate({ itemId: asked.id, response: media.kind === 'draw' ? { type: 'draw_canvas', strokes: [] } : { type: 'upload_critique', image_id: null } })}
                  upload={(file) => api.uploadTransferPicture(skillId, nodeKey, asked.id, file)}
                  noSkip
                />
                {notNow}
              </>
            )}
            {t.phase === 'answer' && asked && stroke && (
              <>
                <p className="text-sm text-muted">No hints, and nothing is shown while you write. This checks whether the character comes to mind somewhere it wasn’t taught. It doesn’t change when your reviews come up.</p>
                <StrokeAnswer
                  stroke={stroke}
                  mode="verify"
                  busy={busy}
                  onSubmit={(response) => respond.mutate({ itemId: asked.id, response })}
                  onDontKnow={() => respond.mutate({ itemId: asked.id, response: { type: 'handwriting_stroke', characters: [] } })}
                  // The strokes are not offered as a list here: the written question is the other way through.
                  instead={t.written ? { label: 'Do the written question instead', note: 'The written question asks for the same idea in words. Either way is fine.', run: () => setWritten(true) } : null}
                />
                {notNow}
              </>
            )}
            {t.phase === 'answer' && !sound && !media && !stroke && (
              <>
                {written && t.written && (
                  <p className="text-sm text-muted" data-testid="transfer-written">
                    This is the written form of the question.{' '}
                    <button type="button" className="font-semibold text-accent underline underline-offset-2" onClick={() => setWritten(false)} disabled={busy}>
                      {t.exercise?.stroke ? 'Go back to writing the character' : 'Go back to the sound question'}
                    </button>
                  </p>
                )}
                <p className="text-sm text-muted">No hints. This checks whether the idea comes to mind somewhere it wasn’t taught. It doesn’t change when your reviews come up.</p>
                <Textarea rows={5} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-label="Your answer" data-testid="transfer-text" />
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => answer.mutate(text)} disabled={busy || !text.trim()} data-testid="transfer-submit">
                    Submit my answer
                  </Button>
                  <Button variant="ghost" onClick={() => answer.mutate('')} disabled={busy} data-testid="transfer-idk">
                    I don’t know
                  </Button>
                  <Button variant="ghost" onClick={() => skip.mutate()} disabled={busy} data-testid="transfer-not-now">
                    Not now
                  </Button>
                </div>
                <p className="text-sm text-muted">“Not now” puts this question away for about a month. It is not an answer, and nothing is recorded.</p>
              </>
            )}
            {t.phase === 'confidence' && (
              // Nothing here may hint at right or wrong: the pick comes before any feedback.
              <div className="space-y-2" data-testid="transfer-confidence">
                <p className="font-semibold">Your answer is saved. Before you see how it went: how sure are you?</p>
                <div className="flex flex-wrap gap-2">
                  {CONFIDENCE.map(([v, label]) => (
                    <Button key={v} onClick={() => confidence.mutate(v)} disabled={busy}>
                      {label}
                    </Button>
                  ))}
                  <Button variant="ghost" onClick={() => confidence.mutate(null)} disabled={busy}>
                    Skip
                  </Button>
                </div>
              </div>
            )}
            {t.phase === 'grading' &&
              (busy ? (
                <Notice>Grading your answer…</Notice>
              ) : (
                <Notice tone="warn" title="Not graded yet">
                  <p>{t.error ?? 'Your answer is saved, but its grade hasn’t arrived.'}</p>
                  <Button size="sm" className="mt-2" onClick={() => regrade.mutate()} data-testid="transfer-regrade">
                    Grade my answer
                  </Button>
                </Notice>
              ))}
            {t.phase !== 'answer' && t.given && (
              <div className="rounded-xl bg-sunken/70 px-3 py-2" data-testid="transfer-given">
                <span className="text-sm font-semibold text-muted">Your answer: </span>
                {t.exercise?.media && isMediaResponse(t.given) ? (
                  <MediaGiven media={t.exercise.media} response={t.given} />
                ) : isStrokeResponse(t.given) ? (
                  // A character that was written, as it was drawn. A transfer question does not show its answer.
                  <StrokeGiven response={t.given} />
                ) : (
                  audioGiven(t.given)
                )}
              </div>
            )}
            {t.result && (
              <div className="space-y-3" data-testid="transfer-result">
                <Notice tone={t.result.grade === 'recalled' ? 'ok' : t.result.grade === 'ungradable' ? 'neutral' : 'accent'} title={t.result.line}>
                  <p>{t.result.ungradableReason ?? t.result.feedbackLine}</p>
                  {t.result.criteria.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm">
                      {t.result.criteria.map((c) => (
                        <li key={c.criterion}>
                          {CRITERION[c.status]}
                          {c.criterion}
                        </li>
                      ))}
                    </ul>
                  )}
                </Notice>
                <p className="text-sm text-muted">
                  {GRADE[t.result.grade].label === 'Got it' ? 'Recorded as its own kind of result.' : 'This is recorded as its own kind of result, and is not a missed review.'} Your review dates are unchanged.
                </p>
                <ButtonLink to="/" variant="primary">
                  Back to Today
                </ButtonLink>
              </div>
            )}
            <div aria-live="polite">{error && <Notice tone="danger">{error.message}</Notice>}</div>
          </div>
        </Card>
      )}
    </div>
  );
}
