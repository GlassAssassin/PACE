// Output shapes for `exam.build` (prompt 09): a level exam, or a capstone brief.
import { z } from 'zod';
import { itemKey, nodeKeyRef, type Exercise } from '../content/exercise';
import {
  PROJECT_CODE_MAX,
  PROJECT_FILES_MAX,
  PROJECT_FILES_TOTAL_MAX,
  PROJECT_LANGUAGE_NAME,
  PROJECT_LANGUAGES,
  PROJECT_MAX_PICTURES,
  PROJECT_TABLES_MAX,
  projectFileNames,
  type DeliverableKindAvailable,
} from './handin';
import { examItemSchema, type ExamItem } from './performance';

const line = (max: number) => z.string().min(1).max(max);
const text = (max: number) => z.string().max(max);
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/);

export const EXAM_MODES = ['level_exam', 'capstone'] as const;
/**
 * The written exam questions. They are produced, never picked from a menu (prompt 09, rule 3); a
 * short typed answer is marked by code. An exam may also hold a sound-input or a picture question
 * for an idea that is taught that way (`exams/performance.ts`).
 */
export const EXAM_TYPES = ['free_recall', 'free_response', 'worked_problem', 'short_answer'] as const;
export const DELIVERABLE_KINDS = ['text', 'upload', 'recording', 'code', 'performance', 'real_world'] as const;
/**
 * What a capstone can be handed in as, in this build: something written, pictures of the work, or a
 * program. Which of them one level's project may use is decided from what that level teaches
 * (`exams/deliverables.ts`). A recording, a performance and something done away from the app are
 * named by the course map and not offered: no recording of a voice is ever stored, and work done
 * away from the app cannot be seen.
 */
export const DELIVERABLES_AVAILABLE: readonly DeliverableKindAvailable[] = ['text', 'upload', 'code'];

export const levelExamSchema = z.object({
  learner_intro_md: line(1500),
  components: z
    .array(z.object({ id: key, strand: key, item_ids: z.array(itemKey).min(1).max(20), requires_capability: z.string().max(60).nullable() }))
    .min(1)
    .max(12),
  /**
   * The shared exercise shape (DECISIONS §2.16), with no hints. A sound-input item's written
   * stand-in is one of these items too; it is listed in no component.
   */
  items: z.array(examItemSchema).min(1).max(40),
  coverage: z.array(z.object({ can_do_id: key, item_ids: z.array(itemKey).min(1).max(40) })).max(20),
});
export type LevelExamOutput = z.infer<typeof levelExamSchema>;

export const capstoneSchema = z.object({
  title: line(200),
  brief_md: line(6000),
  deliverable: z.object({
    kind: z.enum(DELIVERABLE_KINDS),
    description_md: line(2000),
    /** `code` only: the language the program is written in. Left out, or null, for every other kind. */
    language: z.enum(PROJECT_LANGUAGES).nullable().optional(),
    /** `upload` only: what the pictures must show, so that every criterion can be judged from them. */
    pictures_show_md: line(1200).nullable().optional(),
    /** `upload` only: the same project for a learner who cannot make or photograph it, to be described in words and judged by the same rubric. */
    in_words_md: line(2000).nullable().optional(),
    /** `code` in SQL only: which set of tables the learner's queries run against, by the id it was offered under (`deliverable_catalog[].tables`). */
    tables_id: z.string().max(40).nullable().optional(),
    /**
     * `code` in SQL only: those tables, as the statements that make them. Never written by the
     * builder: code copies them from the lesson exercise `tables_id` names, where they were run in
     * the sandbox before that lesson was published (`fillProjectTables`).
     */
    setup_sql: z.string().max(PROJECT_TABLES_MAX).nullable().optional(),
    /**
     * `code` only, and only in a language whose files the code runner can run together
     * (`PROJECT_FILES_LANGUAGES`): the project is handed in as several files, and these are the names
     * it starts with, the entry file first. Left out, or null: one file, as a program always was.
     * Code checks the names, their number and the language (`checkDeliverable`).
     */
    files: z.array(z.string().min(1).max(60)).min(1).max(12).nullable().optional(),
  }),
  requires_capability: z.string().max(60).nullable(),
  rubric: z
    .array(z.object({ id: itemKey, criterion: line(800), points: z.number().int().min(1).max(100), core: z.boolean(), description: text(1500), node_ids: z.array(nodeKeyRef).min(1).max(80) }))
    .min(3)
    // The grader reads at most six criteria for one answer.
    .max(6),
  milestones: z.array(z.object({ id: itemKey, description_md: line(1000), est_minutes: z.number().min(1).max(600) })).max(10),
  self_check_md: line(3000),
  safety_notes: z.array(line(800)).max(10),
  est_minutes: z.number().min(5).max(1200),
});
export type CapstoneOutput = z.infer<typeof capstoneSchema>;

/** The most the graders are given of what full credit looks like: a free-response answer's model answer holds this much. */
export const FULL_CREDIT_MAX = 6000;
/** What the graders read as the project's model answer: every criterion with its description of full credit. */
export const fullCreditText = (rubric: readonly { criterion: string; description: string }[]): string =>
  `Full credit looks like this.\n${rubric.map((r) => `- ${r.criterion}: ${r.description || 'fully shown'}`).join('\n')}`;

export const examBuildOutput = z.object({
  mode: z.enum(EXAM_MODES),
  level_id: key,
  level_exam: levelExamSchema.nullable(),
  capstone: capstoneSchema.nullable(),
  uncertain_items: z.array(z.object({ ref: line(60), note: line(800) })).max(20),
  warnings: z.array(line(800)).max(20),
});
export type ExamBuildOutput = z.infer<typeof examBuildOutput>;

/**
 * What an exam content version holds. The questions sit under `exercises`, where the grader, the
 * blind solver and the key comparison already look; `review_items` is always empty.
 */
export interface ExamBody {
  mode: 'level_exam';
  level_id: string;
  learner_intro_md: string;
  components: LevelExamOutput['components'];
  exercises: ExamItem[];
  coverage: LevelExamOutput['coverage'];
  review_items: never[];
}

/** The one item a capstone is graded as: the brief as the question, its rubric as the rubric. */
export const CAPSTONE_ITEM_ID = 'capstone';

export interface CapstoneBody {
  mode: 'capstone';
  level_id: string;
  capstone: CapstoneOutput;
  exercises: Exercise[];
  review_items: never[];
}

export type ExamContentBody = ExamBody | CapstoneBody;

/** How a brief's project is handed in, for the graders. Nothing for a written project, which reads as it always did. */
function handInLine(d: CapstoneOutput['deliverable']): string {
  if (d.kind === 'upload') {
    return `\n\n**How it is handed in:** as pictures of the work (one to ${PROJECT_MAX_PICTURES}, judged together as one hand-in) with a short note in words.${d.pictures_show_md ? ` **What the pictures must show:** ${d.pictures_show_md}` : ''}`;
  }
  if (d.kind === 'code' && d.language === 'sql') {
    // The graders read the queries as written work, so they are shown the tables the queries are about.
    return `\n\n**How it is handed in:** as SQL (SQLite), of up to ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters, written in the app's editor. The queries are about these tables, which the app set up:\n\n${sqlFence(d.setup_sql ?? '')}`;
  }
  // Several files, where the brief asks for them and the language can run them together. The graders read every file.
  const files = projectFileNames(d);
  if (files && d.language) {
    return `\n\n**How it is handed in:** as a program in ${PROJECT_LANGUAGE_NAME[d.language]} made of several files (up to ${PROJECT_FILES_MAX}, and up to ${PROJECT_FILES_TOTAL_MAX.toLocaleString('en-US')} characters over all of them), written in the app's editor. The brief starts the learner with these files, the first being ${d.language === 'html' ? 'the page' : 'the one a run starts in'}: ${files.join(', ')}. The learner may add, rename and take away files, so judge what was handed in, whatever its files are called.`;
  }
  if (d.kind === 'code' && d.language) return `\n\n**How it is handed in:** as one program in ${PROJECT_LANGUAGE_NAME[d.language]}, of up to ${PROJECT_CODE_MAX.toLocaleString('en-US')} characters, written in the app's editor.`;
  return '';
}

/** SQL inside a code fence longer than any run of backticks in it, so the SQL can't close the fence early. */
function sqlFence(sql: string): string {
  const fence = '`'.repeat(Math.max(2, ...[...sql.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return `${fence}sql\n${sql.trim()}\n${fence}`;
}

/** A set of tables a project in SQL may run against: the tables of one of the level's own SQL exercises. */
export interface ProjectTables {
  id: string;
  setup_sql: string;
  /** The question of the lesson exercise they come from, so the builder knows what they were used for. */
  from: string;
}

/**
 * Puts the tables a brief names into the brief itself, so that a stored project in SQL carries
 * everything it runs against, and builds the graders' item again with them in it. A brief that is
 * not in SQL, or that names no set on offer, is returned as it is (the checks refuse the second).
 */
export function fillProjectTables(body: ExamContentBody, tables: readonly ProjectTables[]): ExamContentBody {
  if (body.mode !== 'capstone') return body;
  const d = body.capstone.deliverable;
  const named = d.kind === 'code' && d.language === 'sql' ? tables.find((t) => t.id === d.tables_id) : undefined;
  if (!named) return body;
  const capstone = { ...body.capstone, deliverable: { ...d, setup_sql: named.setup_sql } };
  return { ...body, capstone, exercises: [capstoneExercise(capstone)] };
}

/** The capstone as the grader will see it: built by code from the brief, so the two can't drift apart. */
export function capstoneExercise(c: CapstoneOutput): Exercise {
  return {
    id: CAPSTONE_ITEM_ID,
    node_id: null,
    type: 'free_response',
    difficulty: 7,
    prompt_md: `${c.brief_md}\n\n**What to hand in:** ${c.deliverable.description_md}${handInLine(c.deliverable)}`,
    assets: [],
    // (`checkExamBuild` refuses a brief whose text here would be cut, so the slice never drops a criterion.)
    answer: { model_answer_md: fullCreditText(c.rubric).slice(0, FULL_CREDIT_MAX) },
    accept: [],
    rubric: c.rubric.map((r) => ({ id: r.id, criterion: r.criterion, points: r.points, core: r.core })),
    hints: [],
    explanation_md: '',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: Math.min(120, c.est_minutes),
  };
}

/** Turns an accepted `exam.build` result into the body that is stored. */
export function examBodyOf(out: ExamBuildOutput): ExamContentBody {
  if (out.mode === 'capstone') {
    const capstone = out.capstone!;
    return { mode: 'capstone', level_id: out.level_id, capstone, exercises: [capstoneExercise(capstone)], review_items: [] };
  }
  const exam = out.level_exam!;
  return { mode: 'level_exam', level_id: out.level_id, learner_intro_md: exam.learner_intro_md, components: exam.components, exercises: exam.items, coverage: exam.coverage, review_items: [] };
}

/** The stored body, back in the shape the builder wrote it, for the reviewer and the checks. */
export function examOutputOf(body: ExamContentBody): ExamBuildOutput {
  return body.mode === 'capstone'
    ? { mode: 'capstone', level_id: body.level_id, level_exam: null, capstone: body.capstone, uncertain_items: [], warnings: [] }
    : {
        mode: 'level_exam',
        level_id: body.level_id,
        level_exam: { learner_intro_md: body.learner_intro_md, components: body.components, items: body.exercises, coverage: body.coverage },
        capstone: null,
        uncertain_items: [],
        warnings: [],
      };
}
