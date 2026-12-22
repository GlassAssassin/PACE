// What the tutor is told beside a review question (spec/09 §9.10; DECISIONS §2.18). A review is a
// check from memory. Until the answer is graded the tutor is given the question as the learner sees
// it and nothing else: no key, no rubric, no model answer, no explanation, not even the idea's claim.
// It cannot leak what it was never given. Once the answer is graded it may explain.
import type { KnowledgeKind } from '@pace/db';
import { formatValue } from '../music/theory';
import { isMusicVariant, type MusicVariant } from '../music/templates';
import type { ReviewCardInfo, ReviewItemView } from '../reviews/session';
import { formatStepValue } from '../variants/steps';
import type { Variant } from '../variants/template';
import type { TutorButton } from './context';
import { textLeaks, type LeakRules } from './leakFilter';
import type { Assistance } from './tools';

export interface ReviewTutorInput {
  /** The question in front of the learner, exactly as the browser has it. */
  item: ReviewItemView;
  /** The card behind it, rubric and explanation included. Never sent as it is. */
  card: ReviewCardInfo;
  /** For a generated problem: the problem with its key. Never sent as it is. */
  variant: Variant | MusicVariant | null;
  node: { key: string; title: string; kind: KnowledgeKind; claim: string };
  scope: { in_scope: string[]; out_of_scope: string[] };
  minutesElapsed: number;
  playbook?: { chunk_size: number; tone: string; profile_status: 'not_assessed' | 'assessed' };
  /** What the tutor has kept about this learner, already checked against this question. */
  notes?: string[];
}

/**
 * A review question is closed to help until its grade exists, including while it waits for the "how sure" pick or the grader.
 * A sound or picture answer that could not be measured may be given again, so it stays closed until one is measured.
 */
export const reviewAssistance = (item: ReviewItemView): Assistance => (item.phase === 'graded' && item.result && !item.canRetry ? 'open' : 'after_grading');

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The input for one tutor turn beside a review question. Built field by field, so nothing protected can slip in. */
export function reviewTutorContext(input: ReviewTutorInput, button: TutorButton | null): Record<string, unknown> {
  const { item, card } = input;
  const assistance = reviewAssistance(item);
  const open = assistance === 'open';
  // A sound-input or picture question is named by its own type. Its `prompt_md` is the question in words: the tutor is
  // never sent the learner's picture, their strokes or anything a microphone heard.
  const type = item.exercise?.type ?? (item.input === 'text' ? 'free_recall' : item.input === 'music' ? 'music_theory' : 'worked_problem');
  const base = { id: item.id, type, prompt_md: cut(item.prompt_md, 2000), assistance, hints_shown: [], attempt_no: item.attemptNo };
  const result = open ? item.result : null;
  return {
    place: 'review',
    lesson: {
      title: item.skillTitle,
      segment_kind: 'review',
      node: open ? { title: input.node.title, kind: input.node.kind, claim: input.node.claim } : { title: input.node.title, kind: input.node.kind },
      alt_explanations: open && card.reteach_md ? [{ format: 'text', used: true, content_md: cut(card.reteach_md, 1500) }] : [],
    },
    exercise_state: result
      ? {
          ...base,
          learner_answer: cut(item.response ?? '', 1500),
          last_grade: result.grade,
          last_feedback_line: result.feedbackLine,
          criteria: result.criteria,
          answer_key_md: result.answer_md,
          check_md: result.check_md === null ? null : cut(result.check_md, 1500),
          memory_hook_md: card.memory_hook_md,
          // A missed question comes back later in this sitting, to be answered from memory again.
          asked_again_later: result.askAgain,
        }
      : base,
    misconceptions: [],
    playbook: { chunk_size: input.playbook?.chunk_size ?? 'medium', feedback_style: 'hint_ladder', tone: input.playbook?.tone ?? 'warm and plain', profile_status: input.playbook?.profile_status ?? 'not_assessed' },
    feedback_condition: 'hint_ladder',
    scope: input.scope,
    session: { minutes_elapsed: Math.round(input.minutesElapsed) },
    recent_attempts: [],
    notes: input.notes ?? [],
    button,
  };
}

/**
 * What a reply must not state while a review question is unanswered or ungraded, for the last line
 * of defense. Null once the grade exists.
 */
export function reviewLeakRules(input: ReviewTutorInput): LeakRules | null {
  if (reviewAssistance(input.item) === 'open') return null;
  const { card, variant } = input;
  const keys: string[] = [];
  if (variant && isMusicVariant(variant)) keys.push(variant.answer.value, formatValue(variant.answer.key));
  else if (variant) keys.push(formatStepValue(variant.answer.value), ...(variant.steps ?? []).map((s) => formatStepValue(s.value)));
  // A card that asks one of its lesson's exercises again: the phrase, the notes or the words to type, and what explains them.
  keys.push(...(card.secrets?.keys ?? []));
  return {
    keys: [...new Set(keys.filter((k) => k.trim()))],
    optionIds: [],
    visible: [input.item.prompt_md],
    // The tutor isn't given these, but it may know the subject: a reply that says the same thing is held back too.
    ideas: [input.node.claim, card.reteach_md ?? '', card.memory_hook_md ?? '', card.template?.check_md ?? '', ...card.rubric.map((r) => r.criterion), ...(card.secrets?.ideas ?? [])].filter((text) => text.trim()),
  };
}

/** Kept text (a note, an added question) that is safe to show or send while these rules hold. */
export const safeToShow = (text: string, rules: LeakRules | null): boolean => rules === null || !textLeaks(text, rules);
