// What the tutor is told on each turn (spec/09 §9.10; prompt 13). The rule that shapes it: the
// tutor cannot give away what it was never given. Before the learner has committed to an answer
// on a protected step, the context leaves out the key, the explanation and the idea itself.
import type { KnowledgeKind } from '@pace/db';
import type { LessonExercise } from '../code/schema';
import { isStrokeExercise, strokeQuestionInWords } from '../handwriting/schema';
import { answerStrings } from '../lessons/checks';
import { answerText, type StepView } from '../lessons/session';
import type { LeakRules } from './leakFilter';
import type { Assistance } from './tools';

export const TUTOR_BUTTONS = ['explain_differently', 'confused', 'too_easy', 'example', 'just_tell_me'] as const;
export type TutorButton = (typeof TUTOR_BUTTONS)[number];

export interface TutorTurnInput {
  lessonTitle: string;
  /** The step in front of the learner, exactly as they see it. */
  view: StepView;
  segmentKind: string;
  node: { key: string; title: string; kind: KnowledgeKind; claim: string };
  /** The lesson's explanations of this idea: the planned one first, then the alternatives. */
  explanations: { format: string; content_md: string }[];
  /** The full item behind an exercise or check step. Never sent as it is. */
  exercise: LessonExercise | null;
  /** What this step keeps back until the learner has tried: the explanations, a model answer, the principle. Never sent before then. */
  withheld: string[];
  feedbackCondition: 'hint_ladder' | 'worked_solution';
  scope: { in_scope: string[]; out_of_scope: string[] };
  minutesElapsed: number;
  /** From the learner's profile, once part 1 of the assessment is done. */
  playbook?: { chunk_size: number; tone: string; profile_status: 'not_assessed' | 'assessed' };
  /** What the tutor has kept about this learner, already checked against this step. */
  notes?: string[];
}

/**
 * What help is allowed right now. A check stays protected until it is graded, and anything the
 * learner is asked to try first (a prediction, their own explanation) until they have tried.
 */
export function tutorAssistance(view: StepView): Assistance {
  switch (view.type) {
    case 'verify':
      return view.assistance;
    case 'predict':
      return view.attempts.length === 0 ? 'after_grading' : 'open';
    case 'widget':
      // The step works this out itself: closed until the prediction gate is answered.
      return view.assistance;
    case 'self_explain':
    case 'analogy':
      return view.text === null ? 'after_grading' : 'open';
    default:
      return 'open';
  }
}

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The question on screen, in words. */
function promptOf(view: StepView): string | null {
  switch (view.type) {
    case 'predict':
    case 'self_explain':
      return view.prompt_md;
    case 'analogy':
      return view.correspondence_prompt_md;
    case 'exercise':
    case 'verify':
      return view.exercise.prompt_md;
    case 'ladder':
      return view.problem?.stem ?? view.worked?.stem_md ?? null;
    case 'widget':
      return view.explain_prompt ?? view.prediction_gate;
    default:
      return null;
  }
}

/** The input for one tutor turn. Built field by field, so nothing protected can slip in. */
export function tutorContext(input: TutorTurnInput, button: TutorButton | null): Record<string, unknown> {
  const { view } = input;
  const assistance = tutorAssistance(view);
  const open = assistance === 'open';
  const used = view.type === 'explain' ? view.showing : 0;
  const lesson = {
    title: input.lessonTitle,
    segment_kind: input.segmentKind,
    node: open ? { title: input.node.title, kind: input.node.kind, claim: input.node.claim } : { title: input.node.title, kind: input.node.kind },
    alt_explanations: open ? input.explanations.map((e, i) => ({ format: e.format, used: i <= used, content_md: cut(e.content_md, 1500) })) : [],
  };

  const prompt = promptOf(view);
  let exerciseState: Record<string, unknown> | null = prompt === null ? null : { id: view.id, type: view.type, prompt_md: cut(prompt, 2000), assistance, hints_shown: [] };
  if (exerciseState && (view.type === 'exercise' || view.type === 'verify')) {
    exerciseState.type = view.exercise.type;
    if (view.exercise.options) exerciseState.options = view.exercise.options;
    // Stroke order: how the question is answered, in words. The strokes the learner drew are never sent.
    if (input.exercise && isStrokeExercise(input.exercise)) exerciseState.answered_by = strokeQuestionInWords(input.exercise);
  }
  if (exerciseState && view.type === 'exercise') {
    const e = input.exercise;
    const last = view.attempts.at(-1);
    exerciseState = {
      ...exerciseState,
      hints_shown: view.hints.map((h) => h.rung),
      // The app's own next hint, so the tutor climbs the same ladder the lesson offers.
      next_hint_md: e?.hints[view.hints.length]?.text_md ?? null,
      told: view.told,
      attempts: view.attempts.length,
      last_correct: last?.correct ?? null,
      last_feedback_line: last?.feedbackLine ?? null,
      answer_key_md: e ? cut(answerText(e), 1500) : null,
      explanation_md: e ? cut(e.explanation_md, 1500) : null,
    };
  }
  if (exerciseState && view.type === 'verify' && view.result) {
    exerciseState = {
      ...exerciseState,
      last_grade: view.result.grade,
      last_feedback_line: view.result.feedbackLine,
      answer_key_md: view.answer_md === null ? null : cut(view.answer_md, 1500),
      explanation_md: view.explanation_md === null ? null : cut(view.explanation_md, 1500),
    };
  }

  return {
    place: 'lesson',
    lesson,
    exercise_state: exerciseState,
    misconceptions: [],
    playbook: { chunk_size: input.playbook?.chunk_size ?? 'medium', feedback_style: input.feedbackCondition, tone: input.playbook?.tone ?? 'warm and plain', profile_status: input.playbook?.profile_status ?? 'not_assessed' },
    feedback_condition: input.feedbackCondition,
    scope: input.scope,
    session: { minutes_elapsed: Math.round(input.minutesElapsed) },
    recent_attempts:
      view.type === 'exercise' && open
        ? view.attempts.slice(-3).map((a) => ({ correct: a.correct, grade: a.grade }))
        : view.type === 'predict' && open
          ? view.attempts.slice(-3).map((a) => ({ guess: cut(a.text, 300), no_idea: a.noIdea }))
          : [],
    notes: input.notes ?? [],
    button,
  };
}

/**
 * What the tutor's reply must not state right now, for the last line of defense. Null when
 * nothing is protected.
 */
export function tutorLeakRules(input: TutorTurnInput): LeakRules | null {
  if (tutorAssistance(input.view) === 'open') return null;
  const e = input.view.type === 'verify' ? input.exercise : null;
  const visible = [promptOf(input.view) ?? ''];
  if (input.view.type === 'verify') visible.push(...(input.view.exercise.options ?? []).map((o) => o.text_md));
  return {
    keys: e ? answerStrings(e) : [],
    optionIds: e && (e.type === 'mcq' || e.type === 'multi_select') ? e.answer.option_ids : [],
    // Options are on screen, but which of them is right is not: only the question itself is "visible".
    visible: e && (e.type === 'mcq' || e.type === 'multi_select') ? [visible[0]!] : visible,
    // The tutor isn't given these, but it may know the subject: a reply that says the same thing is held back too.
    ideas: [input.node.claim, ...input.withheld].filter((text) => text.trim()),
  };
}
