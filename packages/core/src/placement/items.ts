// Placement questions and the cells they belong to (spec/09 §9.4; prompt 06).
// A cell is one strand at one level of the course outline. Code decides which cells exist; the
// model only writes one short, gradable question for each.
import { z } from 'zod';
import type { CourseOutlineJson } from '@pace/db';
import { checkAudioExercise } from '../audio/exercise';
import { audioExerciseSchemas, isAudioExercise, type AudioExercise, type AudioResponse } from '../audio/schema';
import { speechWords } from '../audio/speech';
import { exerciseSchema, isOpenType, itemKey, type Exercise } from '../content/exercise';
import { checkStrokeExercise, checkStrokeUnseen } from '../handwriting/checks';
import { isStrokeExercise, strokeExerciseSchema, type StrokeExercise, type StrokeResponse } from '../handwriting/schema';
import { checkAssets, checkKey, checkRubric } from '../lessons/checks';
import { checkMediaExercise } from '../media/checks';
import { drawExerciseSchema, uploadExerciseSchema, type DrawExercise, type DrawResponse } from '../media/schema';
import { NO_OFFER, offerAllowsLanguage, type PlacementOffer } from './sound';
import { cellId } from './walk';

const line = (max: number) => z.string().min(1).max(max);

/** Types a placement question may use. Production first; choices only when nothing else works. */
export const PLACEMENT_TYPES = ['free_recall', 'short_answer', 'worked_problem', 'mcq'] as const;

/**
 * A question answered by doing: one of the sound-input types, a picture to mark, or a character to
 * write from memory. An upload is in the shape only so that the checks can refuse it in words the
 * model can act on; none is ever stored.
 */
export const placementDoingSchema = z.discriminatedUnion('type', [...audioExerciseSchemas, drawExerciseSchema, uploadExerciseSchema, strokeExerciseSchema]);
export type PlacementDoing = z.infer<typeof placementDoingSchema>;

export const placementItemSchema = z.object({
  id: itemKey,
  target_id: line(80),
  allow_idk: z.boolean(),
  est_seconds: z.number().min(5).max(600),
  /** The typed question. It is asked on its own, or stands in for `doing` when that can't be measured. */
  exercise: exerciseSchema,
  /**
   * The same cell asked by doing it: said, sung, played, or marked on a picture. Only where the
   * strand is about doing that, and only when the device can. It is asked first, and `exercise`
   * then stands in for it. Placement content written before this existed has no such field.
   */
  doing: placementDoingSchema.nullable().optional(),
});
export type PlacementItem = z.infer<typeof placementItemSchema>;

/** A doing question as placement asks it: a sound question, a picture to mark, or a character to write. */
export type DoingExercise = AudioExercise | DrawExercise | StrokeExercise;

/** The doing question of an item, or null for an item that is only typed. */
export function doingOf(item: Pick<PlacementItem, 'doing'>): DoingExercise | null {
  const d = item.doing;
  return d && d.type !== 'upload_critique' ? d : null;
}

/** Whichever question of an item has this id: the typed one or the doing one. */
export function placementExercise(item: PlacementItem, exerciseId: string): Exercise | DoingExercise | undefined {
  if (item.exercise.id === exerciseId) return item.exercise;
  const doing = doingOf(item);
  return doing?.id === exerciseId ? doing : undefined;
}

/** "I don't know" to a doing question, in that question's own answer shape: nothing measured, and marked as a blank. */
export function blankDoingResponse(e: DoingExercise): AudioResponse | DrawResponse | StrokeResponse {
  switch (e.type) {
    case 'handwriting_stroke':
      return { type: 'handwriting_stroke', characters: [] };
    case 'draw_canvas':
      return { type: 'draw_canvas', strokes: [] };
    case 'sing_pitch':
      return { type: 'sing_pitch', frames: [], duration_ms: 0, blank: true };
    case 'rhythm_tap':
      return { type: 'rhythm_tap', onsets_ms: [], input: 'tap', latency_ms: null, blank: true };
    case 'play_along_mic':
      return { type: 'play_along_mic', frames: [], latency_ms: null, blank: true };
    case 'play_along_midi':
      return { type: 'play_along_midi', events: [], source: 'device', latency_ms: null, blank: true };
    case 'speak_phrase':
      return { type: 'speak_phrase', transcript: '', engine: 'web_speech_local', misheard: false, timing: null, blank: true };
    case 'dictation':
      return { type: 'dictation', text: '', plays: 0, blank: true };
  }
}

export const placementItemsOutput = z.object({
  items: z.array(placementItemSchema).max(40),
  uncertain_items: z.array(z.object({ item_id: itemKey, note: line(800) })).max(40),
  warnings: z.array(line(800)).max(20),
});
export type PlacementItemsOutput = z.infer<typeof placementItemsOutput>;

/** What a placement content version holds. */
export interface PlacementBody {
  items: PlacementItem[];
}

export interface PlacementCell {
  cellId: string;
  levelKey: string;
  levelIndex: number;
  levelName: string;
  strand: string;
  strandLabel: string;
  canDo: string[];
  unitTitles: string[];
}

/**
 * The outline's cells, lowest level first: every strand at every level. A cell is described by the
 * level's can-do statements and by the titles of that level's units for the strand, when it has any.
 */
export function outlineCells(outline: CourseOutlineJson): PlacementCell[] {
  const cells: PlacementCell[] = [];
  outline.levels.forEach((level, levelIndex) => {
    for (const strand of outline.strands) {
      cells.push({
        cellId: cellId(level.id, strand.id),
        levelKey: level.id,
        levelIndex,
        levelName: level.name,
        strand: strand.id,
        strandLabel: strand.label,
        canDo: level.can_do,
        unitTitles: level.units.filter((u) => u.strands.includes(strand.id)).map((u) => u.title),
      });
    }
  });
  return cells;
}

/** The can-do statements of the checklist, with the IDs the ratings are stored under. */
export function canDoStatements(outline: CourseOutlineJson): { levelKey: string; levelName: string; statements: { id: string; text: string }[] }[] {
  return outline.levels.map((level) => ({
    levelKey: level.id,
    levelName: level.name,
    statements: level.can_do.map((text, i) => ({ id: `${level.id}#${i}`, text })),
  }));
}

/** True when a prompt holds this wording as a run of whole words, whatever its case, punctuation or spacing. */
function promptHolds(prompt: string, wording: string): boolean {
  const need = speechWords(wording);
  const have = speechWords(prompt);
  if (need.length === 0) return false;
  for (let i = 0; i + need.length <= have.length; i++) if (need.every((word, j) => have[i + j] === word)) return true;
  return false;
}

const LEAVE_OUT ='leave "doing" out for this target (set it to null) and ask it in writing only';

/**
 * The checks on a question answered by doing. Placement is a few quick answers, so only what code
 * grades at once may be asked: a drawing or an upload judged as an image is refused, and so is any
 * form this placement was not offered.
 */
function checkDoing(at: string, item: PlacementItem, d: PlacementDoing, offer: PlacementOffer, issues: string[]): void {
  if (d.type === 'upload_critique') {
    issues.push(`${at}.type: an upload is judged as an image, which takes an AI call and minutes; a placement question must be graded by code at once; ${LEAVE_OUT}`);
    return;
  }
  if (d.type === 'draw_canvas' && d.answer.kind !== 'mark') {
    issues.push(`${at}.answer.kind: a drawing judged as an image takes an AI call and minutes, so it is not a placement question; use "mark" with regions on a picture you supply, or ${LEAVE_OUT}`);
    return;
  }
  if (!offer.types.includes(d.type)) {
    issues.push(`${at}.type: "${d.type}" is not offered for this placement (the course or the learner's device does not have it); use a type from doing_catalog.types, or ${LEAVE_OUT}`);
    return;
  }
  if (d.id === item.exercise.id) issues.push(`${at}.id: must differ from the id of this item's "exercise"`);
  if (d.node_id !== null) issues.push(`${at}.node_id: must be null for a cell target`);
  if (d.hints.length > 0) issues.push(`${at}.hints: must be empty; hints distort placement`);
  checkAssets(at, d.assets, issues);
  if (isStrokeExercise(d)) {
    // A check from memory, held to what a lesson's is: only characters the installed stroke data has, an empty square,
    // no rubric and no key. The item's own typed "exercise" is what a learner who cannot draw is asked instead.
    checkStrokeExercise(at, d, true, issues);
    checkStrokeUnseen(at, d, issues);
    return;
  }
  if (isAudioExercise(d)) {
    // The written question beside it is the stand-in, as `alternative_id` names one in a lesson.
    if (d.alternative_id !== item.exercise.id) issues.push(`${at}.alternative_id: must be "${item.exercise.id}", the id of this item's own "exercise": the written question that stands in for it`);
    const standIn = new Map([[item.exercise.id, { id: item.exercise.id, type: item.exercise.type, node_id: item.exercise.node_id }]]);
    checkAudioExercise(at, { ...d, alternative_id: item.exercise.id }, standIn, true, issues);
    // Playing with the count needs this device's delay taken off. Placement asks for the notes only.
    if (d.type === 'play_along_midi' && d.answer.timing !== 'free') issues.push(`${at}.answer.timing: must be "free" in placement (the right notes in the right order, at any speed)`);
    // What is to be said or typed must not be readable off the question: not the answer, and not any other wording that is accepted for it.
    if (d.type === 'speak_phrase' || d.type === 'dictation') {
      const answer = d.type === 'speak_phrase' ? d.answer.phrase : d.answer.text;
      // The plain case (the answer itself, letter for letter) is already reported by the sound check above.
      const reported = d.prompt_md.toLowerCase().includes(answer.toLowerCase());
      for (const wording of new Set([answer, ...d.accept])) {
        if (wording === answer && reported) continue;
        if (promptHolds(d.prompt_md, wording)) issues.push(`${at}.prompt_md: the prompt contains "${wording.slice(0, 60)}", which is ${wording === answer ? 'the answer' : 'one of the accepted answers'}; a learner could read it off the page`);
      }
    }
    if (d.type === 'speak_phrase' && !offerAllowsLanguage(offer, 'speech', d.answer.language)) {
      issues.push(`${at}.answer.language: the learner's device can't recognize spoken "${d.answer.language}" (see doing_catalog.device.speech_to_text_languages); ${LEAVE_OUT}`);
    }
    if (d.type === 'dictation' && !offerAllowsLanguage(offer, 'voice', d.answer.language)) {
      issues.push(`${at}.answer.language: the learner's device has no voice for "${d.answer.language}" (see doing_catalog.device.voice_languages); ${LEAVE_OUT}`);
    }
    return;
  }
  if (d.alternative !== null) issues.push(`${at}.alternative: must be null; this item's own "exercise" is the written question that stands in for the picture`);
  // With no answer in words, a marked picture has no rubric: code decides it from the regions.
  checkMediaExercise(at, { ...d, alternative: null }, issues);
}

/**
 * Code's checks on a batch of placement questions. Problems go back to the model for a repair.
 * `offer` is what this placement may ask by doing; with none, every question is typed, as before.
 */
export function checkPlacementItems(out: PlacementItemsOutput, targets: readonly string[], offer: PlacementOffer = NO_OFFER, kindOf: 'cell' | 'node' | ((targetId: string) => 'cell' | 'node') = 'cell'): string[] {
  const issues: string[] = [];
  const dup = <T>(xs: T[]): T[] => [...new Set(xs.filter((x, i) => xs.indexOf(x) !== i))];
  for (const d of dup(out.items.map((i) => i.id))) issues.push(`items: the id "${d}" is used twice`);
  for (const d of dup(out.items.flatMap((i) => [i.exercise.id, ...(i.doing ? [i.doing.id] : [])]))) issues.push(`items: the exercise id "${d}" is used twice`);
  for (const target of targets) {
    const n = out.items.filter((i) => i.target_id === target).length;
    if (n !== 1) issues.push(`items: target "${target}" needs exactly 1 item, found ${n}`);
  }
  out.items.forEach((item, index) => {
    const at = `items.${index}`;
    const e: Exercise = item.exercise;
    // A unit's check can hold both kinds: a question on one of its concepts, and one on a statement about an earlier level.
    const kind = typeof kindOf === 'function' ? kindOf(item.target_id) : kindOf;
    if (!targets.includes(item.target_id)) issues.push(`${at}.target_id: "${item.target_id}" is not one of the targets`);
    if (!item.allow_idk) issues.push(`${at}.allow_idk: must be true`);
    if (!(PLACEMENT_TYPES as readonly string[]).includes(e.type)) issues.push(`${at}.exercise.type: use one of ${PLACEMENT_TYPES.join(', ')}`);
    // A cell is no concept, so its question names none. A question on a concept names exactly that concept.
    if (kind === 'cell' && e.node_id !== null) issues.push(`${at}.exercise.node_id: must be null for a ${typeof kindOf === 'function' ? 'target that is not a node' : 'cell target'}`);
    if (kind === 'node' && e.node_id !== item.target_id) issues.push(`${at}.exercise.node_id: must be "${item.target_id}", the node this item is for`);
    if (e.hints.length > 0) issues.push(`${at}.exercise.hints: must be empty; hints distort placement`);
    if (isOpenType(e.type)) checkRubric(`${at}.exercise`, e.rubric, issues);
    checkKey(`${at}.exercise`, e, issues);
    checkAssets(`${at}.exercise`, e.assets, issues);
    if (e.type === 'mcq' && e.distractor_feedback.length < e.options.length - 1) issues.push(`${at}.exercise.distractor_feedback: every wrong option needs feedback with a misconception tag`);
    // A unit's quick check is asked in writing only: a question on a concept has no form answered by doing.
    if (item.doing && kind === 'node') issues.push(`${at}.doing: must be left out (or null) for a node target; write the typed "exercise" only`);
    else if (item.doing && typeof kindOf === 'function') issues.push(`${at}.doing: must be left out (or null) in a unit's check; write the typed "exercise" only`);
    else if (item.doing) checkDoing(`${at}.doing`, item, item.doing, offer, issues);
  });
  return issues;
}

export const placementSummaryOutput = z.object({
  learner_message_md: line(3000),
  strand_notes: z.array(z.object({ strand: line(80), note: line(600) })).max(20),
  strengths: z.array(z.object({ text: line(600), evidence: z.array(line(80)).max(20) })).max(12),
  gaps: z.array(z.object({ target_id: line(80), strand: line(80), severity: z.enum(['low', 'medium', 'high']), evidence: z.array(line(80)).max(20) })).max(20),
  misconceptions: z.array(z.object({ tag: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/), description: line(600), evidence: z.array(line(80)).min(2).max(20) })).max(10),
  consolidation_topics: z.array(z.object({ target_id: line(80), why: line(400) })).max(20),
  self_assessment_note: z.string().max(600).nullable(),
  warnings: z.array(line(800)).max(20),
});
export type PlacementSummaryOutput = z.infer<typeof placementSummaryOutput>;

/** The summary may explain the result; it may not cite anything that was not in its input. */
export function checkPlacementSummary(out: PlacementSummaryOutput, input: { strands: readonly string[]; targets: readonly string[]; receipts: readonly string[]; calibration: string }): string[] {
  const issues: string[] = [];
  const noted = out.strand_notes.map((n) => n.strand);
  for (const strand of input.strands) {
    const n = noted.filter((x) => x === strand).length;
    if (n !== 1) issues.push(`strand_notes: needs exactly one note for "${strand}", found ${n}`);
  }
  for (const strand of noted) if (!input.strands.includes(strand)) issues.push(`strand_notes: "${strand}" is not a strand of this course`);
  const cited = [...out.strengths, ...out.gaps, ...out.misconceptions].flatMap((x) => x.evidence);
  for (const id of new Set(cited)) if (!input.receipts.includes(id)) issues.push(`evidence: "${id}" is not a receipt from the input`);
  for (const t of [...out.gaps, ...out.consolidation_topics]) if (!input.targets.includes(t.target_id)) issues.push(`target_id: "${t.target_id}" is not a target from the input`);
  for (const g of out.gaps) if (!input.strands.includes(g.strand)) issues.push(`gaps: "${g.strand}" is not a strand of this course`);
  if (input.calibration === 'insufficient' && out.self_assessment_note !== null) issues.push('self_assessment_note: must be null when calibration_direction is "insufficient"');
  return issues;
}
