// "Report a problem" (spec/09 §9.9, spec/12 §12.3). A report keeps what the learner said was wrong,
// and a case for the eval set. The case holds the content exactly as it was generated; the
// learner's own words are added only when they chose "Include my answer".
import { z } from 'zod';
import type { ReportEvalCaseJson, ReportReason } from '@pace/db';

export const REPORT_REASONS = ['wrong_answer', 'unclear', 'off_level', 'broken', 'other'] as const satisfies readonly ReportReason[];

export const reportInput = z.object({
  /** The step being reported. Left out, the report is about the lesson as a whole. */
  stepId: z.string().min(1).max(80).nullish(),
  reason: z.enum(REPORT_REASONS),
  note: z.string().trim().max(1000).default(''),
  includeAnswer: z.boolean().default(false),
});
export type ReportInput = z.input<typeof reportInput>;

/** The first words of a reported question or passage, as the learner saw it. Null for a whole lesson. Never a key. */
export function reportExcerpt(content: ReportEvalCaseJson['content'], max = 160): string | null {
  const { item } = content;
  // A whole lesson has no one passage to quote.
  if (content.kind === 'lesson' || !item || typeof item !== 'object') return null;
  const fields = item as Record<string, unknown>;
  for (const key of ['prompt_md', 'content_md', 'stem_md']) {
    const text = fields[key];
    if (typeof text === 'string' && text.trim()) return text.trim().length > max ? `${text.trim().slice(0, max)}…` : text.trim();
  }
  return null;
}

export interface EvalCaseParts {
  surface: 'lesson' | 'review';
  reason: ReportReason;
  note: string;
  includeAnswer: boolean;
  content: ReportEvalCaseJson['content'];
  /** The learner's latest answer to the item and how it was graded, when there is one. */
  attempt: { response: unknown; grade: string | null; graderIdentity: string | null; feedbackLine: string | null } | null;
}

/**
 * The case kept for the eval set. A grader's feedback line can quote the learner, so it counts as
 * their words too and stays out unless they included their answer.
 */
export function buildEvalCase(parts: EvalCaseParts): ReportEvalCaseJson {
  const { attempt } = parts;
  return {
    version: 1,
    surface: parts.surface,
    reason: parts.reason,
    content: parts.content,
    grading: attempt?.grade ? { grade: attempt.grade, graderIdentity: attempt.graderIdentity } : null,
    learner: parts.includeAnswer ? { note: parts.note, answer: attempt?.response ?? null, feedbackLine: attempt?.feedbackLine ?? null } : null,
  };
}
