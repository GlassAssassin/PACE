import { Flag } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { ReportDto, ReportInput } from '@pace/core';
import { Button, Notice, Textarea } from '../ui';

export const REPORT_REASON_LABEL: Record<ReportDto['reason'], string> = {
  wrong_answer: 'The answer or the marking is wrong',
  unclear: 'It’s confusing or badly worded',
  off_level: 'It’s far too easy or too hard here',
  broken: 'Something is missing or doesn’t display',
  other: 'Something else',
};
const REASONS = Object.keys(REPORT_REASON_LABEL) as ReportDto['reason'][];

/**
 * "Report a problem" on a lesson step or a review card. A quiet link until it is opened; the
 * learner picks what is wrong, may add a note, and decides whether their own answer goes with it.
 */
export function ReportProblem({ subject, send, sentNote }: { subject: string; send: (input: ReportInput) => Promise<unknown>; sentNote: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportDto['reason'] | null>(null);
  const [note, setNote] = useState('');
  const [includeAnswer, setIncludeAnswer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason || busy) return;
    setBusy(true);
    setError(null);
    try {
      await send({ reason, note: note.trim(), includeAnswer });
      setSent(true);
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <p className="text-sm text-muted" role="status" data-testid="report-sent">
        Thanks, that’s reported. {sentNote}
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-2 text-sm font-semibold text-muted transition-colors hover:text-fg" data-testid="report-open">
        <Flag className="size-4" aria-hidden /> Report a problem
      </button>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="animate-rise space-y-4 rounded-3xl border border-line bg-panel p-5 shadow-card" data-testid="report-form">
      <h2 className="text-lg font-semibold">What’s wrong with {subject}?</h2>
      <fieldset className="space-y-2">
        <legend className="sr-only">What is wrong</legend>
        {REASONS.map((value) => (
          <label key={value} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl border px-3.5 py-2 transition-colors ${reason === value ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'}`}>
            <input type="radio" name="report-reason" value={value} checked={reason === value} onChange={() => setReason(value)} className="size-[18px] shrink-0 cursor-pointer appearance-none rounded-full border-2 border-muted/60 bg-panel transition-[border-width,border-color] checked:border-[5.5px] checked:border-accent" data-testid={`report-reason-${value}`} />
            {REPORT_REASON_LABEL[value]}
          </label>
        ))}
      </fieldset>
      <label className="block space-y-1.5">
        <span className="text-sm font-semibold">
          Anything to add? <span className="font-normal text-muted">(optional)</span>
        </span>
        <Textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} data-testid="report-note" />
      </label>
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input type="checkbox" checked={includeAnswer} onChange={(e) => setIncludeAnswer(e.target.checked)} className="mt-0.5 size-4 accent-accent" data-testid="report-include" />
        <span>
          <span className="font-semibold">Include my answer and this note</span>
          <span className="block text-muted">Left off, only the question itself is kept as a test case, not anything you wrote.</span>
        </span>
      </label>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!reason || busy} data-testid="report-send">
          {busy ? 'Sending…' : 'Send report'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy} data-testid="report-cancel">
          Cancel
        </Button>
      </div>
    </form>
  );
}
