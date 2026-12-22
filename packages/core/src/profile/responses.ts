// What the browser sends back at the end of a memory activity (spec/07 §7.2). The shapes are the
// ones `score.ts` reads; this file only checks them before anything is scored or stored.
import { z } from 'zod';
import type { ActivityMark, ActivityPart } from '../api';
import type { Part2Responses, Part3Responses } from './score';

/** The milestones of each activity that the server times (spec/07 §7.2: the actual delay is recorded). */
export const ACTIVITY_MARKS: Record<ActivityPart, readonly ActivityMark[]> = {
  memory: ['words_done'],
  pairs: ['pairs_done', 'words_recall', 'pairs_recall'],
};

const ms = z.number().min(0).max(3_600_000);
const typed = z.string().max(60);
const spanAttempt = z.object({
  length: z.number().int().min(1).max(12),
  index: z.union([z.literal(0), z.literal(1)]),
  response: z.array(z.number().int().min(0).max(9)).max(14),
  ms,
  timedOut: z.boolean(),
});
// The accommodations are filled in by the server from the profile, never taken from the browser.
const flags = z.object({ pauses: z.number().int().min(0).max(200), tabSwitches: z.number().int().min(0).max(2000), timeouts: z.number().int().min(0).max(200), accommodations: z.array(z.string().max(40)).max(8).default([]) });

export const part2ResponsesSchema: z.ZodType<Part2Responses> = z.object({
  wordTrials: z.array(z.object({ recalled: z.array(typed).max(60), ms })).max(3),
  forward: z.array(spanAttempt).max(20),
  backward: z.array(spanAttempt).max(20),
  spatial: z.union([z.array(spanAttempt).max(20), z.literal('not_measured')]),
  flags,
});

const confidence = z.union([z.literal(90), z.literal(70), z.literal(50), z.literal(25), z.null()]);
const energy = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.null()]);
export const part3ResponsesSchema: z.ZodType<Part3Responses> = z.object({
  pairCycles: z.array(z.object({ answers: z.array(z.object({ pair: z.number().int().min(0).max(7), typed, confidence, ms })).max(8) })).max(2),
  delayed: z
    // The delays are never taken from the browser: the server works them out from its own record of the run.
    .object({ words: z.array(typed).max(60), pairs: z.array(z.object({ pair: z.number().int().min(0).max(7), typed })).max(8) })
    .transform((d) => ({ ...d, wordDelayMs: null, pairDelayMs: null }))
    .nullable(),
  reflection: z.object({ energy, easy: z.string().max(400), fun: z.string().max(400) }).nullable(),
  flags,
});
