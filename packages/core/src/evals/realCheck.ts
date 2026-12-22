/** Pure accounting and report helpers for scripts/real-check.ts. */
import { gradeDeterministic } from '../grading/deterministic';
import type { LessonExercise, LessonResponse } from '../code/schema';
import { isMusicExercise, musicAnswerText } from '../music/exercise';

/** The answer stored with an item, without any knowledge of Demo's wording. */
export function answerFromKey(e: LessonExercise): LessonResponse | null {
  if (isMusicExercise(e)) return { type: e.type, text: musicAnswerText(e) };
  switch (e.type) {
    case 'free_recall':
    case 'free_response': return { type: e.type, text: e.answer.model_answer_md };
    case 'worked_problem': return { type: e.type, text: e.answer.final_answer_md, final: e.answer.final_answer_md };
    case 'short_answer': return { type: e.type, text: e.answer.canonical };
    case 'mcq':
    case 'multi_select': return { type: e.type, option_ids: e.answer.option_ids };
    case 'cloze': return { type: e.type, blanks: e.answer.blanks.map((b) => ({ id: b.id, text: b.accept[0]! })) };
    case 'ordering': return { type: e.type, order: e.answer.order };
    case 'matching': return { type: e.type, pairs: e.answer.pairs };
    default: return null;
  }
}

/** A first miss that cannot also be an accepted short answer. */
export function wrongProbeAnswer(e: LessonExercise): LessonResponse {
  if (e.type === 'mcq') {
    const option = e.options.find((o) => !e.answer.option_ids.includes(o.id));
    if (option) return { type: e.type, option_ids: [option.id] };
  }
  if (e.type === 'short_answer') {
    for (let i = 0; i < 40; i++) {
      const response = { type: e.type, text: 'I do not know this yet ' + 'x'.repeat(i * 8) };
      if (!gradeDeterministic(e, response).correct) return response;
    }
    throw new Error('The harness could not find a wrong first answer.');
  }
  throw new Error('The written check has no wrong first answer for this kind of problem.');
}

export interface GivenAnswer {
  itemId: string; attemptId: string | null; fromKey: boolean; needsReceipt: boolean; error?: string;
}
export interface AnswerReceipt {
  id: string; attemptId: string; kind: string; grade: string; graderIdentity: string; ungradableReason: string | null;
}
/** Receipts come from the app. Practice answers have feedback only and need no receipt. */
/**
 * What became of the answers a step gave. With `kinds`, the step expects receipts of those kinds only: a receipt of
 * another kind is no evidence for the step, so its answer is listed as not graded, and an answer that needs a
 * receipt must have one of those kinds.
 */
export function answerEvidence(given: readonly GivenAnswer[], receipts: readonly AnswerReceipt[], kinds?: readonly string[]) {
  const graded = given.flatMap((a) => receipts.filter((r) => r.attemptId === a.attemptId).map((r) => ({
    itemId: a.itemId, attemptId: a.attemptId, receiptId: r.id, kind: r.kind, grade: r.grade,
    graderIdentity: r.graderIdentity, gradedBy: r.graderIdentity === 'code' || r.graderIdentity.startsWith('code:') ? 'code' : 'model',
    fromKey: a.fromKey, fullGrade: a.fromKey ? r.grade === 'recalled' : null,
  })));
  const ungraded = given.flatMap((a) => {
    const own = receipts.filter((r) => r.attemptId === a.attemptId);
    const unreadable = own.find((r) => r.grade === 'ungradable');
    const other = kinds ? own.find((r) => !kinds.includes(r.kind)) : undefined;
    const reason = a.error ?? (unreadable ? unreadable.ungradableReason ?? 'The app could not grade this answer.'
      : other ? 'The receipt for this answer is of kind ' + other.kind + ', and this step expects ' + kinds!.join(' or ') + '.'
      : a.needsReceipt && !own.length ? 'The app wrote no receipt for this answer.' : null);
    return reason ? [{ itemId: a.itemId, attemptId: a.attemptId, reason }] : [];
  });
  return { answersGiven: given.length, fromKeyAnswers: given.filter((a) => a.fromKey).length,
    practiceAnswers: given.filter((a) => !a.needsReceipt).length, graded, ungradedCount: ungraded.length, ungraded };
}

export const JOURNEYS = ['widgets', 'code', 'music', 'exam', 'sitting', 'rewrite', 'learner', 'strokes', 'answers', 'gap', 'pictures'] as const;
export type Journey = (typeof JOURNEYS)[number];
/** Measured Demo calls, including fresh setup. */
export const EXPECTED_CALLS: Record<Journey, number> = { widgets: 7, code: 7, music: 7, exam: 10, sitting: 16, rewrite: 10, learner: 18, strokes: 10, answers: 27, gap: 14, pictures: 11 };

/** Synchronous run-wide gate, shared by repairs and concurrent dispatches. */
export class CallCounter {
  used = 0;
  refused = 0;
  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Call limit must be a nonnegative safe integer.');
  }
  get reason(): string { return `Run call limit of ${this.limit} reached after ${this.used} dispatches; the next call was not sent.`; }
  acquire(): { ok: true } | { ok: false; reason: string } {
    if (this.used >= this.limit) { this.refused++; return { ok: false, reason: this.reason }; }
    this.used++;
    return { ok: true };
  }
}
export interface CheckCall {
  id: string; order: number; taskId: string; instanceId: string | null; jobKind: string | null;
  mode: string | null; attempt: number; status: string; promptVersion: string; model: string | null;
  durationMs: number | null; usage: { inputTokens: number; outputTokens: number } | null;
  problems: string[]; problemSource: string | null; repairCauses: string[];
  /** When the reply was text and not an object: its length and both ends, so the cause can be read after the throwaway app is gone. */
  replyText?: { length: number; head: string; tail: string };
}
export interface CheckTask {
  id: string; taskId: string; mode: string | null; jobKind: string | null;
  status: string; attempts: number; errors: string[]; callIds: string[];
}
export interface CheckJourney {
  journey: Journey; subject: string; status: 'passed' | 'failed' | 'not_run';
  startedAt: string; finishedAt: string; reached: string; error: string | null; notes: string[];
  calls: CheckCall[]; tasks: CheckTask[]; state: unknown; features: unknown; published: unknown[]; refused: unknown[];
  findings?: ValidationFinding[];
}
export interface RealCheckRun {
  notice: string; schemaVersion: 1; engine: 'mock' | 'claude_code'; startedAt: string; finishedAt: string;
  options: { only: Journey[]; stop: boolean; maxCalls: number }; dispatches: number;
  limitReached: boolean; journeys: CheckJourney[];
}
export interface ValidationFinding { taskId: string; mode: string | null; problems: string[] }
export interface FixGroup { task: string; kind: string; count: number; problems: { message: string; count: number }[] }

export function problemKind(problem: string): string {
  if (/widget|params\.|sliders|curves|readouts|dimensions|prediction_gate/i.test(problem)) return 'widget';
  if (/music|notation|sound\.|answer\.call|computed key|code computes|listening|ear_training/i.test(problem)) return 'music';
  if (/sandbox|reference solution|broken solution|mutant|starter|code exercise|test suite/i.test(problem)) return 'code';
  if (/rubric|criterion|criteria|points/i.test(problem)) return 'rubric';
  if (/unknown.*(?:id|node)|reference|duplicate|not found|missing.*(?:id|node)|node_id/i.test(problem)) return 'reference';
  if (/invalid|expected|unrecognized|too (?:small|big)|required|must be|schema/i.test(problem)) return 'schema';
  if (/review|verif|mismatch|disagree|regenerat|patch/i.test(problem)) return 'verification';
  return 'other';
}
/** Repair causes copy earlier errors; count only the original failed validation. */
export function whatToFix(calls: readonly CheckCall[], findings: readonly ValidationFinding[] = []): FixGroup[] {
  const groups = new Map<string, FixGroup>();
  for (const call of [...calls.filter((c) => c.status === 'invalid_output'), ...findings]) {
    const task = `${call.taskId}${call.mode ? ` (${call.mode})` : ''}`;
    for (const message of call.problems) {
      const kind = problemKind(message);
      const key = `${task}:${kind}`;
      const group = groups.get(key) ?? { task, kind, count: 0, problems: [] };
      group.count++;
      const item = group.problems.find((p) => p.message === message);
      if (item) item.count++;
      else group.problems.push({ message, count: 1 });
      groups.set(key, group);
    }
  }
  return [...groups.values()].map((g) => ({ ...g, problems: g.problems.sort((a, b) => b.count - a.count || a.message.localeCompare(b.message)) }))
    .sort((a, b) => b.count - a.count || a.task.localeCompare(b.task) || a.kind.localeCompare(b.kind));
}
export function redact(text: string, secrets: readonly string[]): string {
  for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
  return text;
}
const inline = (value: string): string => value.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const json = (value: unknown): string => '```json\n' + JSON.stringify(value, null, 2) + '\n```';

export function renderRealCheck(run: RealCheckRun, secrets: readonly string[] = []): string {
  const calls = run.journeys.flatMap((j) => j.calls);
  const lines = [run.notice, '', '# Real-engine feature check', '',
    `Started: ${run.startedAt}. Finished: ${run.finishedAt}. Engine: ${run.engine}.`,
    `Dispatches: ${run.dispatches}/${run.options.maxCalls}. Limit reached: ${run.limitReached}.`,
    `Finished journeys: ${run.journeys.filter((j) => j.status === 'passed').length}/${run.journeys.length}.`,
    ...(run.engine === 'mock' ? ['Demo dispatches and token counts describe fixtures only; they are not evidence about the real engine.'] : []),
    '', '## What to fix', ''];
  const groups = whatToFix(calls, run.journeys.flatMap((j) => j.findings ?? []));
  if (!groups.length) lines.push('No recorded AI-output validation problems. See journey failures and refusals below for other problems.');
  for (const g of groups) {
    lines.push(`- ${inline(g.task)} / ${g.kind}: ${g.count}`);
    for (const p of g.problems) lines.push(`  - ${p.count} × ${inline(p.message)}`);
  }
  for (const j of run.journeys) {
    lines.push('', `## ${j.journey}: ${j.status}`, '', `Subject: ${j.subject}. Reached: ${j.reached}.`,
      `Started: ${j.startedAt}. Finished: ${j.finishedAt}.`, ...(j.error ? [`Stopped: ${j.error}`] : []),
      ...j.notes.map((n) => `- ${n}`), '', '### Tasks in dispatch order', '');
    for (const t of j.tasks) {
      lines.push(`- ${t.taskId}${t.mode ? ` (${t.mode})` : ''}: ${t.attempts} attempt(s), ${t.status}; job ${t.jobKind ?? 'none'}; instance ${t.id}.`);
      const attempts = j.calls.filter((c) => t.callIds.includes(c.id));
      const ms = attempts.filter((c) => c.durationMs !== null).reduce((n, c) => n + c.durationMs!, 0);
      const input = attempts.reduce((n, c) => n + (c.usage?.inputTokens ?? 0), 0);
      const output = attempts.reduce((n, c) => n + (c.usage?.outputTokens ?? 0), 0);
      lines.push(`  - Recorded totals: ${(ms / 1000).toFixed(3)} seconds; input ${input}, output ${output} tokens. Per-call missing measurements are marked below.`);
      for (const error of t.errors) lines.push(`  - Task error: ${inline(error)}`);
    }
    lines.push('', '| # | Task / mode | Attempt | Outcome | Seconds | Input tokens | Output tokens |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of j.calls) lines.push(`| ${c.order} | ${c.taskId} / ${c.mode ?? '-'} | ${c.attempt} | ${c.status} | ${c.durationMs === null ? '-' : (c.durationMs / 1000).toFixed(3)} | ${c.usage?.inputTokens ?? '-'} | ${c.usage?.outputTokens ?? '-'} |`);
    for (const c of j.calls) {
      if (!c.problems.length && !c.repairCauses.length) continue;
      lines.push('', `Call ${c.order} (${c.id}), ${c.taskId} attempt ${c.attempt}:`,
        ...c.repairCauses.map((p) => `- Repair requested because: ${inline(p)}`),
        ...c.problems.map((p) => `- ${inline(p)}`), `Problem source: ${c.problemSource ?? 'none'}.`,
        ...(c.replyText ? [`The reply was text, not an object (${c.replyText.length} characters). It began: ${inline(c.replyText.head)} … and ended: ${inline(c.replyText.tail)}`] : []));
    }
    lines.push('', '### Feature findings', '', json(j.features), '', '### Published', '', json(j.published),
      '', '### Refused and why', '', json(j.refused), '', '### State at exit', '', json(j.state));
  }
  return redact(lines.join('\n') + '\n', secrets);
}
/** Valid JSON with the Demo declaration on the first line too. */
export function serializeRealCheck(run: RealCheckRun, secrets: readonly string[] = []): string {
  const { notice, ...rest } = run;
  const tail = JSON.stringify({ ...rest, whatToFix: whatToFix(run.journeys.flatMap((j) => j.calls), run.journeys.flatMap((j) => j.findings ?? [])) }, null, 2);
  return redact(`{"notice":${JSON.stringify(notice)},\n${tail.slice(2)}\n`, secrets);
}
