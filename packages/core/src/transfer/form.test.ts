// A transfer question in the form its idea is taught in: what the course map may write, what code
// builds from it, and what the checks refuse.
import { describe, expect, it } from 'vitest';
import { fakeAudioResponse } from '../audio/fake';
import type { AudioExercise } from '../audio/schema';
import { nodeOutput } from '../course/schemas';
import type { MediaExercise } from '../media/schema';
import { checkNodeTransferItem, checkTransferForm, readTransferForm, TRANSFER_FORM_ID, TRANSFER_WRITTEN_ID, transferAnswerRefusal, transferFormExercise, transferFormSchema, type TransferForm } from './form';
import { checkTransferBody, transferExercise, transferItems, type TransferBody } from './rules';

const rubric = [
  { id: 'c1', criterion: 'States the central idea correctly', core: true },
  { id: 'c2', criterion: 'Gives the reason it holds', core: false },
];
const node = { id: 'n4', nodeKey: 'n4', claim: 'Two eighth notes fill one beat.', transfer_probe: 'Where outside music does the same halving turn up?' as string | null, transferProbe: 'Where outside music does the same halving turn up?', rubric, exercise_types: ['rhythm_tap', 'speak_phrase', 'draw_canvas', 'upload_critique', 'free_recall'] };
const tap: TransferForm = transferFormSchema.parse({ type: 'rhythm_tap', prompt_md: 'A knock you have not practiced. Tap it with the count.', answer: { pattern: ['e', 'e', 'q', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } });
const sketch: TransferForm = transferFormSchema.parse({ type: 'draw_canvas', prompt_md: 'Draw a pie cut into halves, then one half cut in half again.', canvas: { height: 600, background_svg: null, background_alt: null }, answer: { kind: 'sketch', model_answer_md: 'A circle with one half split into two quarters.' } });
const issuesOf = (form: TransferForm, over: Partial<typeof node> = {}): string => {
  const issues: string[] = [];
  checkNodeTransferItem('nodes.n4.transfer_item', { ...node, ...over }, form, issues);
  return issues.join('\n');
};

describe('a transfer question in the form its idea is taught in', () => {
  it('fills in what the course map leaves out: an empty accept list, no explanation, three minutes', () => {
    expect(tap).toMatchObject({ accept: [], explanation_md: '', est_minutes: 3 });
    expect(readTransferForm(tap)).toEqual(tap);
    expect(readTransferForm(null)).toBeNull();
    expect(readTransferForm({ type: 'mcq', prompt_md: 'Pick one.' })).toBeNull();
    // A node without one is what it always was: the field is optional in the course map.
    const plain = { id: 'n1', title: 'T', kind: 'concept', claim: 'c', probe: 'p', rubric, transfer_probe: null, edges: { requires: [], contrasts_with: [], analogous_to: [] }, threshold: false, strand: 'ideas', level_id: 'L1', unit_id: 'U1', est_minutes: 10, exercise_types: ['free_recall'], tools_required: [], misconceptions_addressed: [], mastery_policy: 'default_concept', viz: null, contrast: null, practice: null };
    expect(nodeOutput.safeParse(plain).success).toBe(true);
    expect(nodeOutput.parse({ ...plain, transfer_item: tap }).transfer_item).toEqual(tap);
  });

  it('builds a sound question that names the written question as its stand-in, and is graded by code', () => {
    const e = transferFormExercise(node, tap) as AudioExercise;
    expect(e).toMatchObject({ id: TRANSFER_FORM_ID, node_id: 'n4', type: 'rhythm_tap', alternative_id: TRANSFER_WRITTEN_ID, rubric: [], hints: [] });
    expect(issuesOf(tap)).toBe('');
    const body: TransferBody = { exercises: [transferExercise(node), e], review_items: [] };
    expect(checkTransferBody(body, 'n4')).toEqual([]);
    expect(transferItems(body)).toMatchObject({ written: { id: 't1' }, form: { id: 'tf1' } });
    expect(transferItems({ exercises: [transferExercise(node)], review_items: [] })).toMatchObject({ written: { id: 't1' }, form: undefined });
  });

  it('builds a picture question judged by the node’s own rubric, with the written question as its answer in words', () => {
    const e = transferFormExercise(node, sketch) as MediaExercise;
    expect(e).toMatchObject({ id: TRANSFER_FORM_ID, type: 'draw_canvas', alternative: { prompt_md: node.transferProbe }, rubric: [{ id: 'c1', points: 2, core: true }, { id: 'c2', points: 1, core: false }] });
    expect(issuesOf(sketch)).toBe('');
    expect(checkTransferBody({ exercises: [transferExercise(node), e], review_items: [] }, 'n4')).toEqual([]);
  });

  it('is refused without a written question beside it, in a form the idea is not taught in, or when its own checks fail', () => {
    expect(issuesOf(tap, { transfer_probe: null })).toContain('a transfer_item needs a transfer_probe beside it');
    expect(issuesOf(tap, { exercise_types: ['free_recall', 'short_answer'] })).toContain('"rhythm_tap" is not one of this node\'s exercise_types');
    // The lesson's own checks for a protected exercise of the type apply.
    const silent = transferFormSchema.parse({ ...tap, answer: { ...(tap as { answer: object }).answer, pattern: ['rq', 'rq'] } });
    expect(issuesOf(silent)).toContain('a rhythm needs at least one sounded step');
    const read = transferFormSchema.parse({ type: 'speak_phrase', prompt_md: 'Say: practice makes progress.', answer: { phrase: 'Practice makes progress', language: 'en-US', shown: false } });
    expect(issuesOf(read)).toContain('the prompt contains the phrase to be said from memory');
    const shown = transferFormSchema.parse({ type: 'speak_phrase', prompt_md: 'Read the motto aloud.', answer: { phrase: 'Practice makes progress', language: 'en-US', shown: true } });
    expect(issuesOf(shown)).toContain("can't be read aloud from the page");
    // In a stored item: the ids are fixed, the stand-in is the written question, and there is at most one form.
    const written = transferExercise(node);
    const form = transferFormExercise(node, tap) as AudioExercise;
    const bad = (change: (e: AudioExercise) => void): string => {
      const copy = structuredClone(form);
      change(copy);
      return checkTransferBody({ exercises: [written, copy], review_items: [] }, 'n4').join('\n');
    };
    expect(bad((e) => (e.alternative_id = null))).toContain('must name an alternative exercise');
    expect(bad((e) => (e.id = 'other'))).toContain('the id and the node may not change');
    expect(bad((e) => (e.hints = [{ rung: 'H1', text_md: 'Count.' }]))).toContain('a transfer question has no hints');
    expect(checkTransferBody({ exercises: [written, form, form], review_items: [] }, 'n4')).toEqual(['exercises: a transfer item is one written question, with at most one sound or picture form of it']);
    const issues: string[] = [];
    checkTransferForm('x', { id: 'tf1', type: 'free_recall', node_id: 'n4' }, written, issues);
    expect(issues.join()).toContain('not a sound-input or a picture type');
  });

  it('takes no "later" and no skip inside an answer: "Not now" is how the question is put off', () => {
    const e = transferFormExercise(node, tap) as AudioExercise;
    const good = fakeAudioResponse(e);
    expect(transferAnswerRefusal(e, good)).toBeNull();
    expect(transferAnswerRefusal(e, { ...good, postponed: { need: null, reason: '' } } as never)).toContain('Not now');
    const drawn = transferFormExercise(node, sketch) as MediaExercise;
    expect(transferAnswerRefusal(drawn, { type: 'draw_canvas', strokes: [], skipped: true })).toContain('Not now');
    expect(transferAnswerRefusal(drawn, { type: 'draw_canvas', strokes: [], text: 'A circle cut in half, then a half cut in half.' })).toBeNull();
    expect(transferAnswerRefusal(e, { type: 'free_response', text: 'words' })).toBe('That answer does not fit this question.');
  });
});
