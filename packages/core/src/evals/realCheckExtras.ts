import { deflateSync } from 'node:zlib';
import type { NoteReplyDto } from '../api';
import { isAudioExercise } from '../audio/schema';
import { isMediaExercise } from '../media/schema';
import { isStrokeExercise } from '../handwriting/schema';
import { examGraderCalls, standInOf, type ExamItem, type ExamResponse } from '../exams/performance';
import type { ExamBody } from '../exams/schema';
import { answerEvidence, answerFromKey, type AnswerReceipt, type GivenAnswer } from './realCheck';

/** A small, plain chart made by the harness, with no outside files or image tools. */
export function chartPng(variant = 0): Buffer {
  const width = 480;
  const height = 320;
  const pixels = Buffer.alloc((width * 3 + 1) * height, 255);
  for (let y = 0; y < height; y++) {
    pixels[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const bar = Math.floor((x - 70) / 100);
      const inside = x >= 70 && bar < 3 && (x - 70) % 100 < 60 && y >= 280 - [100, 190, 140][(bar + variant) % 3]! && y < 280;
      if (inside || (y >= 280 && y < 284 && x >= 40 && x < 430) || (x >= 40 && x < 44 && y >= 30 && y < 284)) {
        const at = y * (width * 3 + 1) + 1 + x * 3;
        pixels.set(inside ? [55, 110, 180] : [35, 35, 35], at);
      }
    }
  }
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length);
    body.copy(result, 4);
    result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4);
    return result;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** Only metadata from the saved request, never the pictures' bytes. */
export function imageBlockCount(request: unknown): number {
  if (!request || typeof request !== 'object') return 0;
  const images = (request as { images?: unknown }).images;
  return Array.isArray(images) ? images.length : 0;
}

/** Read the reply the page actually shows, including the app's lines when no engine words stand. */
export function noteReplyEvidence(page: { traits: readonly { id: string; title: string; note: { reply: NoteReplyDto | null } | null }[] }, traitId: string) {
  const card = page.traits.find((t) => t.id === traitId);
  return { trait: card ? { id: card.id, title: card.title } : null, reply: card?.note?.reply ?? null };
}

/** A transport failure is different from three replies refused by the checks. */
export function noteWordingFinding(written: boolean, calls: readonly { status: string }[]): string | null {
  if (written) return null;
  if (calls.length === 3 && calls.every((c) => c.status === 'invalid_output')) return 'The checks refused the engine\'s words three times.';
  if (calls.some((c) => !['ok', 'invalid_output'].includes(c.status))) return 'The engine could not be reached or did not finish its reply. The call results give the reason.';
  return 'The job ended without engine words. The saved call results give no reason.';
}

/** Count what the earlier map set aside and name what it kept for this gap. */
export function gapMapEvidence(
  rows: readonly { nodeKey: string; title: string; state: string; retired: { reason: string } | null }[],
  kept: readonly string[],
  named: readonly string[],
) {
  return { concepts: rows.length, setAside: rows.filter((n) => n.state === 'retired' && n.retired?.reason === 'below_start').length,
    kept: rows.filter((n) => kept.includes(n.nodeKey)).map((n) => ({ key: n.nodeKey, title: n.title, namedInCoversAssumed: named.includes(n.nodeKey) })),
    coversAssumed: [...named] };
}


/** Stand-ins stored beside a sound question are not extra questions to sit. */
export function sittingQuestions(body: ExamBody) {
  const items = body.components.flatMap((c) => c.item_ids.map((id) => body.exercises.find((e) => e.id === id)))
    .filter((e): e is ExamItem => !!e);
  const byType: Record<string, number> = {};
  for (const e of items) byType[e.type] = (byType[e.type] ?? 0) + 1;
  return { items, byType };
}

export interface SittingAnswer {
  slotId: string;
  itemId: string;
  type: string;
  answerType: string;
  /**
   * `key_with_working`: a worked problem's own final answer, with the blind solver's working for the same question.
   * `final_answer_only`: its final answer and nothing else, which an exam's graders may fairly mark down.
   */
  source: 'key' | 'key_with_working' | 'final_answer_only' | 'model_answer' | 'blind_solver' | 'idk';
  form: 'original' | 'typed_stand_in' | 'idk';
  chooseStandIn: boolean;
  response: ExamResponse | null;
  gradingCalls: number;
}

/** One answer only: keys, then the question's own model or blind answer, and no made-up sensor input. */
export function sittingAnswer(slot: ExamItem, items: readonly ExamItem[], solved: readonly { item_id: string; my_answer_md: string }[]): SittingAnswer {
  const standIn = standInOf(items, slot);
  const e = standIn ?? slot;
  const base = { slotId: slot.id, itemId: e.id, type: slot.type, answerType: e.type, chooseStandIn: !!standIn };
  const idk: SittingAnswer = { ...base, source: 'idk', form: 'idk', response: null, gradingCalls: 0 };
  if (isAudioExercise(e) || isStrokeExercise(e)) return idk;
  const words = 'model_answer_md' in e.answer && typeof e.answer.model_answer_md === 'string' && e.answer.model_answer_md.trim()
    ? { text: e.answer.model_answer_md, source: 'model_answer' as const }
    : { text: solved.find((x) => x.item_id === e.id)?.my_answer_md ?? '', source: 'blind_solver' as const };
  let response: ExamResponse | null;
  let source: SittingAnswer['source'];
  if (isMediaExercise(e)) {
    if (!e.alternative || !words.text.trim()) return idk;
    source = words.source;
    response = e.type === 'draw_canvas' ? { type: e.type, strokes: [], text: words.text } : { type: e.type, image_id: null, text: words.text };
  } else if (e.type === 'free_recall' || e.type === 'free_response') {
    if (!words.text.trim()) return idk;
    source = words.source;
    response = { type: e.type, text: words.text };
  } else if (e.type === 'worked_problem') {
    // The key of a worked problem is its final answer. An exam's graders read the working against a rubric of steps,
    // so the final answer alone is not what a learner who knows the material hands in. The blind solver's answer to
    // this same question shows working. The `final` box takes 200 characters: a longer final answer stays in the text.
    const final = e.answer.final_answer_md;
    const working = solved.find((x) => x.item_id === e.id)?.my_answer_md.trim() ?? '';
    source = working ? 'key_with_working' : 'final_answer_only';
    response = { type: e.type, text: working ? `${working}\n\nFinal answer: ${final}` : final, ...(final.length <= 200 ? { final } : {}) };
  } else {
    source = 'key';
    const key = answerFromKey(e);
    response = key && key.type !== 'code' && key.type !== 'sql' ? key : null;
  }
  if (!response) return idk;
  return { ...base, source, form: standIn || isMediaExercise(e) ? 'typed_stand_in' : 'original', response,
    gradingCalls: examGraderCalls(e, response, false) };
}

export type SittingChoice = Pick<SittingAnswer, 'slotId' | 'itemId' | 'type' | 'answerType' | 'source' | 'form'>;

/** A model answer is not a key, but its full grade is still worth checking. */
export function sittingAnswerEvidence(given: readonly GivenAnswer[], receipts: readonly AnswerReceipt[], choices: readonly SittingChoice[]) {
  const evidence = answerEvidence(given, receipts, ['exam']);
  return { ...evidence, allHaveExamReceipts: given.length > 0 && given.every((a) => a.attemptId !== null && !a.error && receipts.some((r) => r.attemptId === a.attemptId && r.kind === 'exam')), modelAnswerAnswers: choices.filter((a) => a.source === 'model_answer').length,
    answers: given.map((a) => ({ ...a, ...choices.find((c) => c.itemId === a.itemId) })),
    graded: evidence.graded.map((r) => {
      const choice = choices.find((c) => c.itemId === r.itemId);
      return { ...r, ...choice, fullGrade: choice?.source === 'key' || choice?.source === 'key_with_working' || choice?.source === 'model_answer' ? r.kind === 'exam' && r.grade === 'recalled' : null };
    }) };
}

/** Search the serialized browser view, retaining paths and exact values rather than changing the app. */
export function sittingScoreNumbers(view: unknown) {
  const serialized = JSON.stringify(view);
  const fields: { path: string; value: number }[] = [];
  const text: { path: string; value: string }[] = [];
  // What a question, an answer or an explanation says is content, not a result: "What is 15% of 200?" is no score.
  // (Counts such as "3 of 4 answered" are not searched for either: they are not marks.)
  const CONTENT = /^(prompt_md|yourAnswer|answer_md|explanation_md|intro_md|model_answer_md|text_md|title|nodeTitle)$/;
  const walk = (value: unknown, path: string, key: string): void => {
    if (typeof value === 'number' && /score|overall|percent|points|weight|minComponent|capstoneMin/i.test(key)) fields.push({ path, value });
    if (typeof value === 'string' && !CONTENT.test(key)) {
      const matches = value.match(/\b\d+(?:\.\d+)?\s*(?:%|percent(?:age)?\b|out\s+of\s+\d+(?:\.\d+)?\b|of\s+\d+(?:\.\d+)?\s*(?:points?|marks?)\b)|\b(?:score|points?|marks?)\s*[:=]\s*\d+(?:\.\d+)?/gi);
      for (const match of matches ?? []) text.push({ path, value: match });
    }
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, path + '[' + i + ']', key));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, path + '.' + k, k);
  };
  if (serialized !== undefined) walk(JSON.parse(serialized) as unknown, '$', '');
  return { found: fields.length > 0 || text.length > 0, fields, text };
}


/**
 * Counts the grading job's dispatches from the call log. A job reserves one call for each reading it plans; a reply
 * that needs a repair makes one more call, which the app allows on the day's general allowance. So what is held
 * against the reservation is first readings; repairs are counted and reported beside them. (The job's own
 * `usedCalls` is bookkeeping derived from the reservation, so it is recorded and compared with nothing.)
 */
export function sittingGradingEvidence(
  jobs: readonly { id: string; status: string; error: string | null; reservedCalls: number; usedCalls: number }[],
  tasks: readonly { id: string; jobId: string | null }[],
  calls: readonly { taskInstanceId: string | null; attempt?: number }[],
) {
  const gradingJobs = jobs.map((j) => {
    const ids = new Set(tasks.filter((t) => t.jobId === j.id).map((t) => t.id));
    const own = calls.filter((c) => c.taskInstanceId !== null && ids.has(c.taskInstanceId));
    const repairCalls = own.filter((c) => (c.attempt ?? 1) > 1).length;
    const firstCalls = own.length - repairCalls;
    return { ...j, actualCalls: own.length, firstCalls, repairCalls, withinReservation: firstCalls <= j.reservedCalls };
  });
  return { gradingJobs, gradingCalls: gradingJobs.reduce((n, j) => n + j.actualCalls, 0), repairCalls: gradingJobs.reduce((n, j) => n + j.repairCalls, 0),
    withinReservation: gradingJobs.length > 0 && gradingJobs.every((j) => j.withinReservation) };
}
