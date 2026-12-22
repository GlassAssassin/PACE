import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Compass, Loader2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { ExerciseResponse, ReplanActionDto, ReplanDto, SkillDetailDto } from '@pace/core';
import { api } from '../api';
import { emptyResponse, ExerciseInput, hasAnswer } from '../lesson/ExerciseInput';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, Card, Input, Notice } from '../ui';
import { Question } from './Lesson';

const STATE: Record<ReplanActionDto['state'], { label: string; tone: 'ok' | 'neutral' | 'warn' | 'accent' } | null> = {
  pending: null,
  proving: { label: 'Answering the questions', tone: 'accent' },
  applied: { label: 'Done', tone: 'ok' },
  declined: { label: 'Not now', tone: 'neutral' },
  proof_failed: { label: 'Staying in your plan', tone: 'warn' },
};

/** The questions a skip depends on, one at a time. Nothing is skipped until every one is right. */
function Proof({ action, busy, onAnswer, onRegrade }: { action: ReplanActionDto; busy: boolean; onAnswer: (body: { itemId: string; response?: ExerciseResponse; idk?: boolean }) => void; onRegrade: () => void }) {
  const proof = action.proof!;
  const q = proof.current;
  const [value, setValue] = useState<ExerciseResponse | null>(null);
  if (proof.error) {
    return (
      <Notice tone="warn">
        {proof.error}
        <Button size="sm" className="mt-2" onClick={onRegrade} disabled={busy} data-testid="proof-regrade">
          Check it again
        </Button>
      </Notice>
    );
  }
  if (!q) return null;
  const answer = value?.type === q.type ? value : emptyResponse(q);
  return (
    <div className="space-y-4 rounded-2xl bg-sunken/60 p-4" data-testid="proof-question">
      <p className="text-sm font-semibold text-muted">
        Question {proof.answered + 1} of {proof.total}. Every answer has to be right for the skip; “I don’t know” simply keeps the topic in your plan.
      </p>
      <Question exercise={q} />
      <ExerciseInput exercise={q} value={answer} onChange={setValue} disabled={busy} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={() => {
            onAnswer({ itemId: q.id, response: answer });
            setValue(null);
          }}
          disabled={busy || !hasAnswer(answer)}
          data-testid="proof-submit"
        >
          {busy ? 'Checking…' : 'Submit my answer'}
        </Button>
        <Button variant="ghost" onClick={() => onAnswer({ itemId: q.id, idk: true })} disabled={busy} data-testid="proof-idk">
          I don’t know
        </Button>
      </div>
    </div>
  );
}

/**
 * "Plan check" on a skill's page: the changes the app suggests after a unit, or when asked, each
 * to accept or leave. The learner can also ask for a change in their own words.
 */
export function ReplanCard({ skill }: { skill: SkillDetailDto }) {
  const qc = useQueryClient();
  const key = ['replan', skill.id];
  const [request, setRequest] = useState('');
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.replan(skill.id),
    // A check being written is polled until it arrives.
    refetchInterval: (q) => (q.state.data?.status === 'thinking' ? 1500 : false),
  });
  const store = (dto: ReplanDto) => {
    qc.setQueryData(key, dto);
    void qc.invalidateQueries({ queryKey: ['skill', skill.id] });
    void qc.invalidateQueries({ queryKey: ['skills'] });
  };
  const start = useMutation({ mutationFn: (text: string) => api.startReplan(skill.id, text), onSuccess: store });
  const decide = useMutation({ mutationFn: (v: { rid: string; index: number; decision: 'accept' | 'decline' }) => api.decideReplan(skill.id, v.rid, v.index, v.decision), onSuccess: store });
  const answer = useMutation({ mutationFn: (v: { rid: string; index: number; body: { itemId: string; response?: ExerciseResponse; idk?: boolean } }) => api.answerProof(skill.id, v.rid, v.index, v.body), onSuccess: store });
  const regrade = useMutation({ mutationFn: (v: { rid: string; index: number }) => api.regradeProof(skill.id, v.rid, v.index), onSuccess: store });
  const busy = start.isPending || decide.isPending || answer.isPending || regrade.isPending;
  const error = (start.error ?? decide.error ?? answer.error ?? regrade.error) as Error | null;

  const dto = query.data ?? null;
  const open = dto?.status === 'thinking' || dto?.status === 'proposed';
  // A check that found nothing is only worth showing when the learner asked for it.
  const said = dto && (open || dto.status === 'closed' || dto.status === 'failed' || (dto.status === 'nothing' && dto.trigger === 'request'));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start.mutate(request.trim());
    setRequest('');
  };

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Compass className="size-5 text-accent" aria-hidden /> Plan check
        </span>
      }
    >
      <div className="space-y-4" data-testid="replan-card">
        {dto?.status === 'thinking' && (
          <p className="flex items-center gap-2 text-muted" role="status" data-testid="replan-thinking">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Looking at how it’s going…
          </p>
        )}
        {said && dto.status !== 'thinking' && (
          <div className="space-y-3">
            {dto.request && <p className="text-sm text-muted">You asked: “{dto.request}”</p>}
            {dto.message && (
              <div data-testid="replan-message">
                <SafeMarkdown source={dto.message} />
              </div>
            )}
            {dto.status === 'nothing' && (
              <div className="space-y-1" data-testid="replan-nothing">
                <p className="font-semibold">No change needed.</p>
                {dto.noChange.map((reason, i) => (
                  <p key={i} className="text-muted">
                    {reason}
                  </p>
                ))}
              </div>
            )}
            {dto.status === 'failed' && <Notice tone="warn">{dto.error}</Notice>}
            <ul className="space-y-3">
              {dto.actions.map((a) => {
                const state = STATE[a.state];
                return (
                  <li key={a.index} className="space-y-3 rounded-2xl border border-line p-4" data-testid="replan-action">
                    <div className="flex flex-wrap items-start gap-2">
                      <p className="min-w-0 flex-1 font-semibold">{a.title}</p>
                      {state && <Badge tone={state.tone}>{state.label}</Badge>}
                    </div>
                    <p className="text-muted">{a.reason}</p>
                    <details className="text-sm text-muted">
                      <summary className="cursor-pointer font-semibold">What this is based on</summary>
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                        {a.evidence.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </details>
                    {a.state === 'pending' && (
                      <div className="flex flex-wrap gap-2">
                        <Button variant="primary" size="sm" onClick={() => decide.mutate({ rid: dto.id, index: a.index, decision: 'accept' })} disabled={busy} data-testid="replan-accept">
                          <Check className="size-4" aria-hidden /> {a.kind === 'skip_with_proof' ? 'Try the questions' : 'Yes, do this'}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => decide.mutate({ rid: dto.id, index: a.index, decision: 'decline' })} disabled={busy} data-testid="replan-decline">
                          <X className="size-4" aria-hidden /> Not now
                        </Button>
                      </div>
                    )}
                    {a.state === 'proving' && a.proof && (
                      <>
                        <Proof
                          key={a.proof.current?.id ?? 'none'}
                          action={a}
                          busy={busy}
                          onAnswer={(body) => answer.mutate({ rid: dto.id, index: a.index, body })}
                          onRegrade={() => regrade.mutate({ rid: dto.id, index: a.index })}
                        />
                        <Button variant="ghost" size="sm" onClick={() => decide.mutate({ rid: dto.id, index: a.index, decision: 'decline' })} disabled={busy || (a.proof.awaitingGrade && !a.proof.error)} data-testid="replan-stop-proof">
                          Stop, and keep the topic
                        </Button>
                      </>
                    )}
                    {a.state === 'proof_failed' && <p className="text-sm text-muted">Not every answer was there yet, so nothing was skipped. The lesson will cover it.</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {!open && (
          <form onSubmit={submit} className="space-y-2" data-testid="replan-form">
            <p className="text-sm text-muted">
              {said ? 'Want something else changed?' : 'The plan is looked at after each unit.'} You can also ask: to skip what you already know, to go faster or slower. A skip always comes with a few questions first.
            </p>
            <div className="flex flex-wrap gap-2">
              <Input aria-label="What would you like changed?" placeholder="For example: I already know the next part" value={request} maxLength={500} onChange={(e) => setRequest(e.target.value)} className="min-w-0 flex-1" data-testid="replan-request" />
              <Button type="submit" disabled={busy} data-testid="replan-ask">
                {request.trim() ? 'Ask' : 'Check my plan'}
              </Button>
            </div>
          </form>
        )}
        {(error ?? query.error) && <Notice tone="danger">{((error ?? query.error) as Error).message}</Notice>}
      </div>
    </Card>
  );
}
