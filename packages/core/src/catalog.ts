// The fixed lists the prompts and the checks share (DECISIONS §2.7, §2.11, §2.12; prompt 04).
import type { MasteryPolicyJson } from '@pace/db';
import { FUNCTION_NAMES } from './math/evaluator';
import { MUSIC_CALL_LANGUAGE } from './music/theory';
import type { DeviceSummary } from './audio/capabilities';
import { STROKE_TYPE } from './handwriting/schema';
import { strokeScriptCapabilities, type StrokeScriptCapability } from './handwriting/store';

export const ADDONS = [
  'code_runner',
  'math_checker',
  'music_theory_checker',
  'audio_playback',
  'notation',
  'mic_pitch',
  'speech_recognition',
  'text_to_speech',
  'pronunciation',
  'midi',
  'handwriting',
  'camera_landmarks',
  'upload_critique',
  'grounding_packs',
] as const;
export type Addon = (typeof ADDONS)[number];

/** Add-ons this build can run. Later phases add to it. */
export const ADDONS_AVAILABLE: readonly Addon[] = ['math_checker', 'code_runner', 'music_theory_checker', 'audio_playback', 'notation', 'mic_pitch', 'midi', 'speech_recognition', 'text_to_speech', 'pronunciation', 'upload_critique'];

/** The exercise types this build can run: the Phase 1 text types, plus `code` and `sql` (the code runner, Phase 4; DECISIONS §2.12). */
export const EXERCISE_TYPES = [
  'free_recall',
  'short_answer',
  'free_response',
  'mcq',
  'multi_select',
  'cloze',
  'ordering',
  'matching',
  'worked_problem',
  // A worked solution with one wrong step to find and put right (Phase 3). Practice inside a procedure's ladder only.
  'erroneous_example',
  'code',
  'sql',
  // Music (Phase 4): keys computed by a whitelisted `tonal` call, graded by code.
  'music_theory',
  'notation_read',
  'ear_training',
  // Sound input (Phase 5): answered through a microphone, a MIDI keyboard or a voice, graded by code from what was measured.
  'sing_pitch',
  'rhythm_tap',
  'play_along_mic',
  'play_along_midi',
  'speak_phrase',
  'dictation',
  // Pictures (Phase 5): a drawing on the canvas, and an uploaded image judged against a rubric.
  'draw_canvas',
  'upload_critique',
  // Stroke-order practice (Phase 5): a character written stroke by stroke, checked by code against stroke data.
  // Offered only while that data is installed (`currentCapabilities`).
  'handwriting_stroke',
] as const;
export type ExerciseType = (typeof EXERCISE_TYPES)[number];

/** The widget catalog (DECISIONS §2.11). A course map may plan for these before the players exist. */
export const WIDGETS = [
  'parameter_slider',
  'feature_navigator',
  'predict_reveal_plot',
  'drag_to_order',
  'contrast_toggle',
  'worked_example_stepper',
  'state_stepper',
  'concept_minimap',
] as const;

export const KNOWLEDGE_KINDS = ['concept', 'procedure', 'fact'] as const;

export const DOMAINS = [
  'language',
  'programming',
  'math',
  'science',
  'music_theory',
  'instrument',
  'voice',
  'visual_art',
  'software_tool',
  'academic',
  'professional',
  'practical',
  'physical',
  'other',
] as const;

export const UNIT_TYPES = ['consolidation', 'core', 'practice', 'project', 'review'] as const;

/** Answer kinds a variant template may use in this build (DECISIONS §2.10). */
export const ANSWER_KINDS_AVAILABLE = ['math_expr', 'music_theory'] as const;

export interface Capabilities {
  addons_available: Addon[];
  exercise_types: ExerciseType[];
  widgets: string[];
  variant_answer_kinds: string[];
  /** How to write `constraints` and `answer.expr` in a variant template. */
  expression_language: string;
  /** How to write `answer.call` for a music question or a `music_theory` variant template. */
  music_calls: string;
  /**
   * What the learner's device can do, from the one most recently seen (spec/08 §8.2). Absent or null
   * when no device has reported yet. A sound-input exercise is checked again when it starts in any case.
   */
  device?: DeviceSummary | null;
  /**
   * The scripts whose stroke data is installed, for `handwriting_stroke`. Empty when none is: the type
   * is then left out of `exercise_types`, and the `handwriting` add-on out of `addons_available`.
   */
  stroke_scripts: StrokeScriptCapability[];
}

const EXPRESSION_LANGUAGE = [
  'Numbers, parameter names, + - * / % ^, parentheses, comparisons (== != < <= > >=) and the words and, or, not.',
  `Functions: ${FUNCTION_NAMES.join(', ')}. round(x, places) rounds to decimal places; if(condition, a, b) picks a branch.`,
  'A choice parameter whose options are all numbers is a number. Any other choice parameter is text and can only appear in the stem;',
  'in expressions use <name>_index, the 1-based position of the option that was drawn.',
].join(' ');

/** What this installation can run now. Every generation task receives it (spec/08 §8.2). */
export function currentCapabilities(): Capabilities {
  // Stroke-order practice needs stroke data. Without any, the type is not offered at all.
  const strokeScripts = strokeScriptCapabilities();
  const handwriting = strokeScripts.length > 0;
  return {
    addons_available: handwriting ? [...ADDONS_AVAILABLE, 'handwriting'] : [...ADDONS_AVAILABLE],
    exercise_types: EXERCISE_TYPES.filter((t) => handwriting || t !== STROKE_TYPE),
    stroke_scripts: strokeScripts,
    widgets: [...WIDGETS],
    variant_answer_kinds: [...ANSWER_KINDS_AVAILABLE],
    expression_language: EXPRESSION_LANGUAGE,
    music_calls: MUSIC_CALL_LANGUAGE,
  };
}

const basePolicy = {
  min_score: 0.85,
  min_separate_days: 2,
  min_delay_days: 3,
  eligible_kinds: ['encode', 'review', 'exam'],
  count_hinted_attempts: false,
  performance_required: false,
} satisfies Omit<MasteryPolicyJson, 'id'>;

/** The mastery policies code ships (DECISIONS §2.7). The architect picks one by ID. */
export const MASTERY_POLICIES: Record<string, MasteryPolicyJson> = {
  default_concept: { id: 'default_concept', ...basePolicy },
  default_procedure: { id: 'default_procedure', ...basePolicy },
  default_fact: { id: 'default_fact', ...basePolicy },
};
