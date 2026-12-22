// How a unit's quick check is mentioned outside its own page: one line on Today, on the course page and at the
// end of a lesson, and a sentence on the course page about what a check that was taken found. Also what a check
// found missing from an earlier level: what is gone over first, why, and where that stands.
// The check beside a course's first lesson (`atStart`) is worded differently: nothing waits for it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CornerLeftUp, ListChecks, Loader2 } from 'lucide-react';
import { Link } from 'react-router';
import type { LevelGapDto, UnitCheckLineDto } from '@pace/core';
import { api } from '../api';
import { Button, ButtonLink } from '../ui';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One line per check that is waiting, for Today and for the course page. It leads to the check's own page. */
export function UnitCheckLines({ checks, withSkill }: { checks: UnitCheckLineDto[]; withSkill: boolean }) {
  // A check whose questions are still being written is mentioned too (on the course page), since its unit's lessons wait for it.
  const waiting = checks.filter((c) => c.status === 'ready' || c.status === 'preparing');
  // What a check that was taken found missing from an earlier level, while it is still ahead of the learner.
  const gaps = checks.flatMap((c) => (c.gaps ?? []).filter((g) => g.stage === 'preparing' || g.stage === 'to_take').map((gap) => ({ check: c, gap })));
  if (waiting.length === 0 && gaps.length === 0) return null;
  return (
    <div className="space-y-2">
      {waiting.length > 0 && (
        <ul className="space-y-2" data-testid="unit-checks-waiting">
          {waiting.map((c) => (
            <li key={c.id}>
              <Link to={`/unit-check/${c.id}`} className="flex min-h-12 items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card transition-colors hover:border-accent/50" data-testid={`unit-check-line-${c.unitKey}`}>
                <ListChecks className="size-5 shrink-0 text-accent" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">
                    {c.atStart ? `A quick check on what your starting level builds on${withSkill ? `, in ${c.skillTitle}` : ''}.` : `A quick check before “${c.unitTitle}”${withSkill ? ` in ${c.skillTitle}` : ''}.`}
                  </span>{' '}
                  <span className="text-muted">
                    {c.atStart
                      ? c.status === 'preparing'
                        ? 'Its questions are being written. Your lesson does not wait for it.'
                        : c.answered > 0
                          ? 'You have started it. Carry on when you like.'
                          : `${plural(c.questions, 'short question')} about earlier levels. Your lesson does not wait for it.`
                      : c.status === 'preparing'
                        ? 'Its questions are being written. You can skip it if you would rather not wait.'
                        : c.answered > 0
                          ? 'You have started it. Carry on when you like.'
                          : `${plural(c.questions, 'short question')}, so you are not taught what you already know.`}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {gaps.length > 0 && (
        <ul className="space-y-2" data-testid="level-gaps">
          {gaps.map(({ check, gap }) => (
            <li key={gap.id}>
              <GapLine check={check} gap={gap} withSkill={withSkill} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Why something from an earlier level comes first, in one sentence. Used on the lines and on the check's own page. */
export const gapWhy = (): string => 'The quick check showed this is not in place yet, and this level takes it for granted.';

/** Where the preparing stands, in words. */
export const gapPreparing = (gap: Pick<LevelGapDto, 'fromLevel' | 'waitingFor'>): string =>
  gap.waitingFor === 'limit'
    ? `It comes from “${gap.fromLevel}”. Preparing it is waiting for a limit on AI calls to lift, and carries on by itself.`
    : `It comes from “${gap.fromLevel}”, and is being prepared now. That takes a few minutes.`;

/** The first lesson of a gap that can be opened now, if any. */
export const gapLessonToOpen = (gap: LevelGapDto) => gap.lessons.find((l) => l.status === 'started' || l.status === 'ready');

/** Where a gap stands in front of: the whole unit, or what is left of a unit the learner was already in. */
export const gapBefore = (gap: Pick<LevelGapDto, 'unitTitle' | 'unitUnderWay'>): string => (gap.unitUnderWay ? `the rest of “${gap.unitTitle}”` : `“${gap.unitTitle}”`);

/**
 * The "go on without it" button of a gap. Nobody has to wait for one that is being prepared, and nobody has to
 * take the lessons for one that is in the course: those that have not been started leave it again.
 */
export function GoOnWithout({ checkId, skillId, gapId }: { checkId: string; skillId: string; gapId: string }) {
  const qc = useQueryClient();
  const skip = useMutation({
    mutationFn: () => api.unitCheckSkipGap(checkId, gapId),
    onSuccess: (dto) => {
      qc.setQueryData(['unit-check', checkId], dto);
      void qc.invalidateQueries({ queryKey: ['today'] });
      void qc.invalidateQueries({ queryKey: ['skill', skillId] });
    },
  });
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => skip.mutate()} disabled={skip.isPending} data-testid={`gap-skip-${gapId}`}>
        {skip.isPending ? 'One moment…' : 'Go on without it'}
      </Button>
      {skip.isError && <span className="text-sm text-danger">{(skip.error as Error).message}</span>}
    </>
  );
}

/** One thing from an earlier level that is gone over before a unit: what, why, and where it stands. */
function GapLine({ check, gap, withSkill }: { check: UnitCheckLineDto; gap: LevelGapDto; withSkill: boolean }) {
  const open = gapLessonToOpen(gap);
  return (
    <div className="flex gap-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card" data-testid={`level-gap-${check.unitKey}`}>
      <CornerLeftUp className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p>
          <span className="font-semibold">
            Before {gapBefore(gap)}
            {withSkill ? ` in ${check.skillTitle}` : ''}, one thing from an earlier level is gone over first.
          </span>{' '}
          <span className="text-muted">{gapWhy()}</span>
        </p>
        <p className="rounded-xl bg-sunken/70 px-3 py-2 text-[15px]">{gap.statement}</p>
        {gap.stage === 'preparing' ? (
          <>
            <p className="flex items-start gap-2 text-sm text-muted">
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
              <span>{gapPreparing(gap)} Your reviews and a lesson you are in carry on meanwhile; the next lesson waits.</span>
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <GoOnWithout checkId={check.id} skillId={check.skillId} gapId={gap.id} />
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted">
              {plural(gap.lessons.length, 'lesson')} from “{gap.fromLevel}”, then the unit carries on.
            </p>
            {open && (
              <ButtonLink to={`/lessons/${open.id}`} size="sm" variant="primary" data-testid={`gap-lesson-${check.unitKey}`}>
                {open.status === 'started' ? 'Carry on' : 'Start it'} <ArrowRight className="size-4" aria-hidden />
              </ButtonLink>
            )}
            {/* Once its lessons are in the course, one button still takes them out again. */}
            {gap.canDrop && <GoOnWithout checkId={check.id} skillId={check.skillId} gapId={gap.id} />}
          </div>
        )}
      </div>
    </div>
  );
}

/** At the end of a lesson: a check that is waiting for the unit that comes next, so it is not missed. Nothing when there is none. */
export function UnitCheckAfterLesson({ skillId }: { skillId: string }) {
  const skill = useQuery({ queryKey: ['skill', skillId], queryFn: () => api.skill(skillId) });
  // A check that is ready to take, or one that found something to go over first: neither should be missed here.
  return <UnitCheckLines checks={(skill.data?.unitChecks ?? []).filter((c) => c.status === 'ready' || (c.gaps ?? []).some((g) => g.stage === 'preparing' || g.stage === 'to_take'))} withSkill={false} />;
}

/** On the course page: what the checks already taken found, in words. */
export function UnitChecksTaken({ checks }: { checks: UnitCheckLineDto[] }) {
  const taken = checks.filter((c) => c.status === 'done' && c.known.length > 0);
  if (taken.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-muted" data-testid="unit-checks-taken">
      {taken.map((c) => (
        <li key={c.id}>
          In “{c.unitTitle}” you showed you already know {c.known.map((t) => `“${t}”`).join(' and ')}: no lesson for {c.known.length === 1 ? 'it' : 'them'}, and a short review to make sure.
        </li>
      ))}
    </ul>
  );
}
