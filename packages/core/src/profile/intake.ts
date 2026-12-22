// Part 1 of the one-time assessment: the intake questionnaire (spec/07 §7.2; DECISIONS §2.15).
// Every item here was written for this app. None comes from VARK, Grit, MSLQ, MAI or any other
// published instrument (spec/07 §7.3); `docs/CONTENT_SOURCES.md` records that.
import { z } from 'zod';
import type { IntakeJson } from '@pace/db';

export const STATED_FORMATS = ['text', 'visual', 'audio', 'interactive'] as const;
export type StatedFormat = (typeof STATED_FORMATS)[number];

/** Ten statements about how the learner likes to take things in, each answered from 1 (not me) to 5 (very me). */
export const FORMAT_ITEMS: { id: string; format: StatedFormat; text: string }[] = [
  { id: 'f1', format: 'text', text: 'I like to read an explanation at my own speed.' },
  { id: 'f2', format: 'visual', text: 'A diagram or a sketch often makes things click for me.' },
  { id: 'f3', format: 'interactive', text: 'I learn best by trying something and seeing what happens.' },
  { id: 'f4', format: 'audio', text: 'I take things in well when someone talks me through them.' },
  { id: 'f5', format: 'visual', text: 'I picture how the parts of an idea fit together.' },
  { id: 'f6', format: 'text', text: 'I would rather have it written down than listen to it.' },
  { id: 'f7', format: 'interactive', text: 'I would rather play with an example than read about it.' },
  { id: 'f8', format: 'audio', text: 'I like to listen while I am doing something else.' },
  { id: 'f9', format: 'visual', text: 'Charts and timelines suit me better than paragraphs.' },
  { id: 'f10', format: 'interactive', text: 'I like to be asked questions as I go.' },
];

export const DRIVERS = [
  { id: 'curiosity', label: 'Curiosity: I just want to know' },
  { id: 'work', label: 'Work or a career move' },
  { id: 'study', label: 'School or an exam' },
  { id: 'trip', label: 'A trip or a move' },
  { id: 'project', label: 'A project I want to finish' },
  { id: 'sharp', label: 'Keeping my mind active' },
  { id: 'others', label: 'Helping or keeping up with someone' },
] as const;

export const ACCOMMODATIONS = [
  { id: 'extended_time', label: 'Extra time on anything timed' },
  { id: 'larger_text', label: 'Larger text' },
  { id: 'dyslexia_friendly_font', label: 'A dyslexia-friendly font' },
  { id: 'reduced_motion', label: 'Less movement on screen' },
  { id: 'focus_profile', label: 'Focus profile: shorter sessions, fewer choices, no optional extras' },
] as const;

export const FOCUS_MINUTES = [10, 15, 25, 40, 60] as const;

const ids = <T extends { id: string }>(list: readonly T[]) => list.map((x) => x.id) as [string, ...string[]];

export const intakeSchema: z.ZodType<IntakeJson> = z.object({
  goals: z.string().trim().max(600),
  drivers: z.array(z.enum(ids(DRIVERS))).max(DRIVERS.length),
  goal_orientation: z.enum(['mastery', 'performance', 'mixed']),
  daily_minutes: z.number().int().min(5).max(240),
  focus_minutes: z.number().int().min(5).max(120),
  tone: z.enum(['encouraging', 'neutral', 'blunt']),
  format_items: z.record(z.string(), z.number().int().min(1).max(5)),
  structure: z.enum(['guided', 'balanced', 'exploratory']),
  big_picture_first: z.boolean(),
  momentum_lines: z.boolean(),
  accommodations: z.array(z.enum(ids(ACCOMMODATIONS))).max(ACCOMMODATIONS.length),
});

/** Problems the schema can't express: every format statement answered, and no unknown ones. */
export function checkIntake(intake: IntakeJson): string[] {
  const issues: string[] = [];
  const known = new Set(FORMAT_ITEMS.map((i) => i.id));
  for (const item of FORMAT_ITEMS) if (intake.format_items[item.id] === undefined) issues.push(`format_items: "${item.id}" has no answer`);
  for (const id of Object.keys(intake.format_items)) if (!known.has(id)) issues.push(`format_items: "${id}" is not a question`);
  return issues;
}

/**
 * What the learner said they like, per format: the mean of its statements, 1 to 5. This is
 * evidence about preference, never about what works (prompt 01, rule 4).
 */
export function statedFormats(intake: Pick<IntakeJson, 'format_items'>): { scores: Record<StatedFormat, number>; favorites: StatedFormat[] } {
  const scores = {} as Record<StatedFormat, number>;
  for (const format of STATED_FORMATS) {
    const answers = FORMAT_ITEMS.filter((i) => i.format === format).map((i) => intake.format_items[i.id]).filter((v): v is number => v !== undefined);
    scores[format] = answers.length ? Math.round((answers.reduce((a, b) => a + b, 0) / answers.length) * 100) / 100 : 3;
  }
  // A favorite is something they rated high, not merely their highest.
  const favorites = STATED_FORMATS.filter((f) => scores[f] >= 4).sort((a, b) => scores[b] - scores[a]);
  return { scores, favorites };
}
