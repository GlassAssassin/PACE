// A course as a file (Phase 6, part 6d): one JSON document that holds a course and nothing about the
// person who took it, so that a second learner, or the same learner on another computer, can take the
// course without its dozens of AI calls being made again.
//
// The file holds what the engine wrote, in the shapes the engine writes it: the teachability report, the
// course outline, each level's concepts, each written lesson, exam, project brief and transfer question.
// It holds no row ids and no row of any table that records what a learner did (`COURSE_TABLE_SIDES`).
//
// A file is untrusted. An import does not copy it into the database: it replays it. Each piece goes
// through the same schema, the same code checks and the same writer that a model's output goes through
// (`teachabilityTask`, `courseOutlineTask`, `courseLevelTask`, `checkLesson`, `checkExamBuild`,
// `checkTransferBody`), in one transaction, with new ids. Anything that fails refuses the whole file.
// What code cannot repeat is the blind solve and the independent review: the file's record of those is
// kept as a claim (`verification.imported`), and the course says on its page that it came from a file.
// What code can repeat, it does: a lesson that holds code is not offered until an app window has run
// that code in the sandbox here, exactly as for a lesson written here (`settleImportedLessons`).
//
// The file an export hands out is never the stored objects themselves. It is put together from what
// the import's own parsers kept, so a field no schema knows cannot ride along in it.
import { z } from 'zod';
import {
  and,
  contentVersions,
  courseImports,
  courseMaps,
  eq,
  equipmentItems,
  exams,
  lessons,
  nodes,
  profiles,
  skills,
  stamp,
  teachabilityReports,
  units,
  type CourseImportSummaryJson,
  type Db,
  type ImportedContentJson,
  type TeachingPlanEntryJson,
  type Tx,
  type VerificationJson,
} from '@pace/db';
import { newCodeVerification } from '../code/queue';
import { needsCodeCheck } from '../code/verify';
import { levelOutput, outlineOutput, type LevelOutput, type OutlineOutput } from '../course/schemas';
import { courseLevelTask, courseOutlineTask, latestMap, mapLevels, type LevelRow, type NodeRow } from '../course/tasks';
import { checkExamBuild } from '../exams/checks';
import { examItemSchema, type ExamItem } from '../exams/performance';
import { examBodyOf, examBuildOutput, examOutputOf, fillProjectTables, type ExamBuildOutput, type ExamContentBody } from '../exams/schema';
import { examCheckContext, projectTableSets } from '../exams/tasks';
import { checkLesson } from '../lessons/checks';
import { planLessons, type LessonRow } from '../lessons/plan';
import { LADDER_RUNGS, lessonOutput, type LessonOutput } from '../lessons/schema';
import { lessonCheckContext } from '../lessons/tasks';
import { isBelowStart } from '../placement/gapStore';
import { getSkill, latestReport } from '../skills/context';
import { teachabilityOutput, teachabilityTask, type TeachabilityOutput } from '../skills/teachability';
import type { TaskContext } from '../tasks/types';
import { checkTransferBody, type TransferBody } from '../transfer/rules';
import type { PROFILE_TABLE_CLASSIFICATION } from './index';

export const COURSE_FILE_FORMAT = 'pace-course';
export const COURSE_FILE_VERSION = 1;
/** A course file may be this large, counted on the bytes received. A long course with every lesson written is a few MiB. */
export const COURSE_IMPORT_LIMIT_BYTES = 20 * 1024 * 1024;
/** Upper bounds on what one file may hold. The outline's own schema already caps levels at 12 and a level's concepts at 80. */
export const COURSE_FILE_MAX = { lessons: 600, exams: 24, transfers: 960 } as const;

/**
 * Which side of a course file every table is on. `course`: something of it goes into the file (the note says
 * what, and what is dropped). `left_out`: nothing of it does, ever.
 *
 * This is the list the export is held to. It is typed against the ownership register, so a table added
 * there without a line here does not compile, and a unit test compares it with the schema itself.
 */
export const COURSE_TABLE_SIDES = {
  // ---- In the file ----
  skills: { side: 'course', note: 'Only what was asked for and shaped the course: the request, the goal and the target level, as typed. Not the deadline, the minutes a day, the days a week, the equipment said to be owned, or the experience described.' },
  teachability_reports: { side: 'course', note: 'The newest report, as the engine wrote it, with the parts written to the learner removed: the message to them, the notes on their circumstances, and which equipment they have.' },
  equipment_items: { side: 'course', note: 'Not copied: the list is made again from the report. Nobody’s “I have this” answer travels.' },
  course_maps: { side: 'course', note: 'The approved outline and the level it starts at. Not the change the learner asked for, not the notes on how it was personalised, not older outlines.' },
  levels: { side: 'course', note: 'Every level of the outline; for a level whose concepts are written, those concepts, its exam plan and its project plan.' },
  units: { side: 'course', note: 'Every unit, as part of the outline.' },
  nodes: { side: 'course', note: 'Every concept as the course map wrote it. Not its state: a concept the learner skipped, mastered or had set aside is in the file as a concept not yet started.' },
  lessons: { side: 'course', note: 'Not copied: the plan (which concepts go in which lesson) is made again by code. A written lesson travels when it teaches exactly the concepts that plan gives one lesson.' },
  content_versions: { side: 'course', note: 'The published version of a lesson, a level exam, a project brief or a transfer question, with its record of how it was checked. Never a placement question, a proof question, a quick check, a “Need more information” check or a question the tutor added: those were written about one learner.' },
  exams: { side: 'course', note: 'Not copied: a row is made for each exam or project brief the file holds. Never a draft of a project.' },
  // ---- Never in the file: what a learner did, said or was found to be ----
  profiles: { side: 'left_out', note: 'The learner: their name, age range, language, time zone and settings.' },
  lesson_progress: { side: 'left_out', note: 'Where a learner is in a lesson.' },
  attempts: { side: 'left_out', note: 'Answers.' },
  receipts: { side: 'left_out', note: 'Graded answers.' },
  review_cards: { side: 'left_out', note: 'Review cards and their schedules.' },
  review_logs: { side: 'left_out', note: 'Reviews done.' },
  review_sessions: { side: 'left_out', note: 'Review sittings.' },
  placement_sessions: { side: 'left_out', note: 'Placement: the ratings, the answers and the result.' },
  unit_checks: { side: 'left_out', note: 'A unit’s quick check: its questions are about what one learner had and had not shown, and its answers are theirs.' },
  level_gaps: { side: 'left_out', note: 'What a quick check found missing from an earlier level.' },
  tutor_threads: { side: 'left_out', note: 'Conversations with the tutor.' },
  tutor_messages: { side: 'left_out', note: 'Conversations with the tutor.' },
  tutor_notes: { side: 'left_out', note: 'What the tutor keeps about a learner.' },
  tutor_review_items: { side: 'left_out', note: 'Questions a learner asked the tutor to bring back.' },
  observations: { side: 'left_out', note: 'What was noticed while a learner worked.' },
  reports: { side: 'left_out', note: 'Reported problems, and the learner’s words in them.' },
  replans: { side: 'left_out', note: 'Looks at how the course was going for one learner, and what they decided.' },
  assessments: { side: 'left_out', note: 'The learner profile.' },
  learner_profiles: { side: 'left_out', note: 'The learner profile.' },
  experiments: { side: 'left_out', note: 'The learner profile.' },
  experiment_observations: { side: 'left_out', note: 'The learner profile.' },
  adaptations: { side: 'left_out', note: 'The learner profile.' },
  fsrs_params: { side: 'left_out', note: 'The learner profile.' },
  session_readings: { side: 'left_out', note: 'The learner profile.' },
  profile_checks: { side: 'left_out', note: 'The learner profile.' },
  profile_probes: { side: 'left_out', note: 'The learner profile.' },
  trait_notes: { side: 'left_out', note: 'The learner’s own notes.' },
  exam_attempts: { side: 'left_out', note: 'Exam sittings and their results.' },
  capstone_submissions: { side: 'left_out', note: 'Projects handed in.' },
  media_assets: { side: 'left_out', note: 'Pictures a learner uploaded or drew.' },
  skill_materials: { side: 'left_out', note: 'The learner’s own notes and documents. A lesson written from them travels without saying which part it came from.' },
  material_passages: { side: 'left_out', note: 'The text of the learner’s own notes and documents.' },
  course_imports: { side: 'left_out', note: 'That a course came from a file is a fact about this copy, not part of the course.' },
  // ---- Never in the file: the installation and its history of work ----
  engine_config: { side: 'left_out', note: 'This installation’s engine settings.' },
  devices: { side: 'left_out', note: 'What this computer’s browser can do.' },
  remote_access: { side: 'left_out', note: 'Whether this installation may be reached from the owner’s other devices.' },
  paired_devices: { side: 'left_out', note: 'The owner’s paired devices.' },
  task_instances: { side: 'left_out', note: 'The history of AI tasks.' },
  generation_jobs: { side: 'left_out', note: 'The history of background work.' },
  ai_call_log: { side: 'left_out', note: 'The call log.' },
  id_map: { side: 'left_out', note: 'Ids of this installation.' },
} as const satisfies Record<keyof typeof PROFILE_TABLE_CLASSIFICATION, { side: 'course' | 'left_out'; note: string }>;

/** What the file says about how a piece of content was checked where it was written. A claim, never a check made here. */
export interface CourseCheckRecord {
  solve: VerificationJson['solve'];
  review: VerificationJson['review'];
}

export interface CourseFileDocument {
  format: typeof COURSE_FILE_FORMAT;
  formatVersion: typeof COURSE_FILE_VERSION;
  exportedAt: string;
  appVersion: string;
  /** What was asked for, as typed. Nothing else a learner typed is in the file. */
  skill: { requestText: string; goal: string; targetLevel: string | null };
  teachability: TeachabilityOutput;
  outline: OutlineOutput;
  /** The level the course starts at. */
  startLevelKey: string;
  /** The levels whose concepts are written, in the order they were written (a later one may build on an earlier one). */
  levels: { key: string; lessonMinutes: number; map: LevelOutput }[];
  lessons: { levelKey: string; unitKey: string; nodeKeys: string[]; teachingPlan: TeachingPlanEntryJson[]; content: LessonOutput; record: CourseCheckRecord }[];
  /** Level exams and project briefs. */
  exams: { levelKey: string; content: ExamBuildOutput; record: CourseCheckRecord }[];
  transfers: { nodeKey: string; exercises: ExamItem[]; record: CourseCheckRecord }[];
  /**
   * Material a learner added to the course. Always empty in this version: such material is left out
   * unless the person exporting chooses to include it, and this version offers no such choice.
   */
  material: never[];
}

export interface CourseFileSummary extends CourseImportSummaryJson {
  /** The name of the level the course starts at. */
  startLevel: string;
}

export interface CourseExportDto {
  json: CourseFileDocument;
  /** Safe basename; the browser adds `.pace-course.json`. */
  filename: string;
  summary: CourseFileSummary;
  /** Written lessons that are not in the file: reshaped for one learner, or no longer passing this version's checks. */
  lessonsLeftOut: number;
  /** The same for exams, project briefs and transfer questions. */
  othersLeftOut: number;
  /** Lessons in the file that were written from the learner's own material. The material is not in the file; such a lesson may still repeat short parts of it. */
  lessonsFromMaterial: number;
}

export interface CourseImportDto {
  /** How many of the lessons hold code. Each is run in the sandbox by an open app window before it is offered. */
  codeLessons: number;
  skillId: string;
  title: string;
  summary: CourseFileSummary;
}

export class CourseFileError extends Error {}
const refuse = (message: string): never => {
  throw new CourseFileError(message);
};

const NOT_A_COURSE = 'This is not a PACE course file.';
/** The words every refusal of a damaged or edited file starts with, so the reader knows nothing was imported. */
const DAMAGED = 'The file is damaged or was changed, so nothing was imported';
const damaged = (what: string): never => refuse(`${DAMAGED}: ${what}`);
/** One problem from a schema or a code check, short enough to read and with the model's own jargon left as it is. */
const first = (problems: readonly string[]): string => (problems[0] ?? 'unknown problem').slice(0, 300);
const zodProblems = (error: z.ZodError): string[] => error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'the file'}: ${i.message}`);

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/);
const nodeKey = z.string().regex(/^n[1-9]\d{0,3}$/);
const text = (max: number) => z.string().max(max);

const solveRecord = z
  .object({
    resolutions: z.array(z.object({ item_id: text(60), my_answer_md: text(8000), confidence: z.enum(['low', 'medium', 'high']) })).max(80),
    comparison: z.array(z.object({ item_id: text(60), agreement: z.enum(['match', 'mismatch', 'needs_judgment']) })).max(80),
  })
  .nullable();
const reviewRecord = z
  .object({
    verdict: z.enum(['pass', 'fix', 'regenerate']),
    issues: z.array(z.object({ id: text(60), target: text(60), target_id: text(60), severity: z.enum(['critical', 'major', 'minor']), type: text(120), explanation: text(4000), suggested_fix: text(4000) })).max(60),
    patches: z.array(z.object({ issue_id: text(60), target: text(60), id: text(60), field: text(60), value_json: text(40_000) })).max(60),
    regenerate_reason: text(4000).nullable(),
    checked_summary: text(8000),
  })
  .nullable();
// How a lesson's code ran in the sandbox where it was written is not carried: that check is made again here.
const checkRecord = z.object({ solve: solveRecord, review: reviewRecord });

const planEntry = z.object({
  node_id: nodeKey,
  sequencing: z.enum(['example_first', 'rule_first']),
  primary_format: z.enum(['text', 'visual']),
  ladder_start: z.enum(LADDER_RUNGS).nullable(),
  feedback_condition: z.enum(['hint_ladder', 'worked_solution']),
});

/**
 * The envelope. The engine-written pieces inside it (`teachability`, `outline`, each `map` and `content`)
 * are left as they are here and parsed one by one below, each by the schema its own task uses, so a
 * refusal can say which piece was wrong.
 */
const envelope = z.object({
  format: z.literal(COURSE_FILE_FORMAT),
  formatVersion: z.literal(COURSE_FILE_VERSION),
  exportedAt: z.string().max(40).refine((v) => Number.isFinite(Date.parse(v)), 'not a date'),
  appVersion: z.string().min(1).max(40),
  // The same limits as the form a skill is asked for with.
  skill: z.object({ requestText: z.string().trim().min(2).max(300), goal: z.string().trim().max(600), targetLevel: z.string().trim().max(200).nullable() }),
  teachability: z.unknown(),
  outline: z.unknown(),
  startLevelKey: key,
  levels: z.array(z.object({ key, lessonMinutes: z.number().int().min(5).max(480), map: z.unknown() })).min(1).max(12),
  lessons: z.array(z.object({ levelKey: key, unitKey: key, nodeKeys: z.array(nodeKey).min(1).max(8), teachingPlan: z.array(planEntry).min(1).max(8), content: z.unknown(), record: checkRecord })).max(COURSE_FILE_MAX.lessons),
  exams: z.array(z.object({ levelKey: key, content: z.unknown(), record: checkRecord })).max(COURSE_FILE_MAX.exams),
  transfers: z.array(z.object({ nodeKey, exercises: z.array(z.unknown()).min(1).max(2), record: checkRecord })).max(COURSE_FILE_MAX.transfers),
  material: z.array(z.unknown()).optional(),
});
type Envelope = z.infer<typeof envelope>;

function readEnvelope(input: unknown): Envelope {
  if (typeof input !== 'object' || input === null || Array.isArray(input) || (input as { format?: unknown }).format !== COURSE_FILE_FORMAT) return refuse(NOT_A_COURSE);
  const version = (input as { formatVersion?: unknown }).formatVersion;
  if (version !== COURSE_FILE_VERSION) {
    return refuse(typeof version === 'number' && version > COURSE_FILE_VERSION ? 'This course file was written by a newer version of PACE than this one. Update PACE to import it.' : 'This course file is of a version this copy of PACE cannot read.');
  }
  const parsed = envelope.safeParse(input);
  if (!parsed.success) return damaged(first(zodProblems(parsed.error)));
  if ((parsed.data.material ?? []).length > 0) return refuse('This course file carries material someone added to the course. This version of PACE cannot read that part, so nothing was imported.');
  return parsed.data;
}

/** A level beneath the start has no exam and no project. The level's schema wants both, so a fixed stand-in is written, and the writer drops it again. */
function standInExam(nodeId: string, strand: string): Pick<LevelOutput, 'exam' | 'capstone'> {
  return {
    exam: { format: 'None: this level is beneath where the course starts.', components: [{ id: 'none', strand, task: 'None.', node_ids: [nodeId], weight_points: 1, rubric: [{ criterion: 'None.', points: 1, description: '' }] }], pass_policy: { min_overall: 1, min_component: 1 } },
    capstone: { title: 'None', brief_md: 'None: this level is beneath where the course starts.', deliverable: 'None.', node_ids: [], rubric: [{ criterion: 'None.', points: 1, description: '' }] },
  };
}

/** One mapped level, back in the shape the course architect wrote it. Every concept is there, whatever became of it for one learner. */
function levelAsWritten(level: LevelRow, unitKeys: ReadonlyMap<string, string>, own: NodeRow[]): LevelOutput {
  const ordered = [...own].sort((a, b) => a.order - b.order);
  const stand = standInExam(ordered[0]?.nodeKey ?? 'n1', ordered[0]?.strand ?? 'none');
  return {
    mode: 'level',
    level_id: level.levelKey,
    assumed_prerequisites: level.assumedPrerequisites ?? [],
    ...(level.assumedCover && level.assumedCover.length > 0 ? { covers_assumed: level.assumedCover } : {}),
    nodes: ordered.map((n) => ({
      id: n.nodeKey,
      title: n.title,
      kind: n.kind,
      claim: n.claim,
      probe: n.probe,
      rubric: n.rubric,
      transfer_probe: n.transferProbe,
      transfer_item: (n.transferItem ?? null) as LevelOutput['nodes'][number]['transfer_item'],
      edges: n.edges,
      threshold: n.threshold,
      strand: n.strand,
      level_id: level.levelKey,
      unit_id: unitKeys.get(n.unitId) ?? '',
      est_minutes: Math.max(1, n.estMinutes),
      exercise_types: n.exerciseTypes as LevelOutput['nodes'][number]['exercise_types'],
      tools_required: n.toolsRequired,
      misconceptions_addressed: n.misconceptionsAddressed,
      mastery_policy: n.masteryPolicy.id,
      viz: n.viz as LevelOutput['nodes'][number]['viz'],
      contrast: n.contrast,
      practice: n.practice as LevelOutput['nodes'][number]['practice'],
    })),
    exam: level.exam ?? stand.exam,
    capstone: level.capstone ?? stand.capstone,
    uncertain_items: level.mapNotes?.uncertain_items ?? [],
    warnings: level.mapNotes?.warnings ?? [],
  };
}

/** The report with what was written to, or about, the learner taken out. */
function reportForFile(report: TeachabilityOutput): TeachabilityOutput {
  const noAnswer = (e: { name: string }) => ({ name: e.name, user_has: null });
  return {
    ...report,
    user_message_md: 'This course was shared as a file. What it covers, and what it leaves out, is listed here.',
    learner_factors: [],
    equipment: { ...report.equipment, required: report.equipment.required.map(noAnswer), recommended: report.equipment.recommended.map(noAnswer) },
  };
}

/** What a version's own record says about its checks: made here, or carried from the file it came in. */
function recordOf(v: VerificationJson): CourseCheckRecord {
  return {
    solve: v.solve ?? v.imported?.claimed.solve ?? null,
    review: v.review ?? v.imported?.claimed.review ?? null,
  };
}

/** The session length a level's lessons were planned for: what most of its lessons say. */
function lessonMinutesOf(levelLessons: LessonRow[], fallback: number): number {
  const counts = new Map<number, number>();
  for (const l of levelLessons) if (l.purpose === 'new') counts.set(l.targetMinutes, (counts.get(l.targetMinutes) ?? 0) + 1);
  const most = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? fallback;
  return Math.min(480, Math.max(5, Math.round(most)));
}

/** Everything of a skill's course that may go in a file, before the file has been tried. */
/**
 * A lesson written from the learner's own material, as it goes into a file: the material stays behind, so the lesson
 * no longer names passages of it, and the note that says where the material and the engine disagree goes too (it
 * quotes the material, and means nothing to a learner who does not have it). Its warnings go for the same reason.
 * The teaching text is as it was.
 */
function withoutMaterial(content: LessonOutput): LessonOutput {
  const general = <T extends object>(part: T): T => {
    const { source_note_md: _note, ...rest } = part as T & { source_note_md?: unknown };
    return ('sources' in rest ? { ...rest, sources: [] } : rest) as T;
  };
  return { ...content, segments: content.segments.map(general), exercises: content.exercises.map(general), warnings: [], uncertain_items: [] };
}

/**
 * A level planned from material, as it goes into a file: the planner was given passages too, and its warnings and
 * its list of what it was unsure of are where it speaks of them. The concepts themselves are written in the
 * planner's own words and stay.
 */
function levelWithoutMaterial(level: LevelOutput, fromMaterial: boolean): LevelOutput {
  return fromMaterial ? { ...level, warnings: [], uncertain_items: [] } : level;
}

/** A passage of a learner's material, as a lesson names it: `m3p14`. */
const PASSAGE_ID = /^m\d+p\d+$/;
/** True when the lesson itself points into material or carries a note about it, whatever its record says. */
function pointsIntoMaterial(content: LessonOutput): boolean {
  const parts = [...content.segments, ...content.exercises] as { sources?: unknown; source_note_md?: unknown }[];
  return parts.some((part) => (typeof part.source_note_md === 'string' && part.source_note_md !== '') || (Array.isArray(part.sources) && part.sources.some((s) => typeof s === 'string' && PASSAGE_ID.test(s))));
}

/**
 * The record of a lesson's checks, for a lesson written from material. The independent review was given the same
 * passages as the writer, and what it wrote down may quote them, so only its verdict travels. The blind solver was
 * given no material, and its answers stay.
 */
function recordWithoutMaterial(record: CourseCheckRecord): CourseCheckRecord {
  return { solve: record.solve, review: record.review ? { ...record.review, issues: [], patches: [], regenerate_reason: null, checked_summary: '' } : null };
}

/**
 * An outline planned from the learner's own material, as it goes into a file: no unit says whether it rests on the
 * material, and the warnings and the list of what the planner was unsure of go, since that is where it names the
 * material and quotes what it disagrees with. `hadMaterial` is the skill's own word that it has had material; an
 * outline whose units say so is treated the same whatever the skill says. An outline planned from none is
 * returned as it is.
 */
function outlineWithoutMaterial(outline: OutlineOutput, hadMaterial: boolean): OutlineOutput {
  if (!hadMaterial && !outline.levels.some((l) => l.units.some((u) => u.basis))) return outline;
  return { ...outline, warnings: [], uncertain_items: [], levels: outline.levels.map((l) => ({ ...l, units: l.units.map(({ basis: _basis, ...u }) => u) })) };
}

function gather(db: Db, skillId: string, appVersion: string, now: number): { doc: CourseFileDocument; written: number; fromMaterial: Set<string> } {
  const skill = getSkill(db, skillId);
  const map = latestMap(db, skill.id, ['approved']);
  const report = latestReport(db, skill.id);
  if (!map || !report) return refuse('This course has no approved outline yet, so there is nothing to put in a file.');
  const levelRows = mapLevels(db, map.id);
  const start = levelRows.find((l) => l.levelKey === map.startLevelKey);
  if (!start || start.mapState !== 'mapped') return refuse('The concepts of the level this course starts at are not written yet, so there is nothing to put in a file.');
  const mapped = levelRows.filter((l) => l.mapState === 'mapped').sort((a, b) => (a.mappedAt ?? 0) - (b.mappedAt ?? 0) || a.order - b.order);
  const levelById = new Map(levelRows.map((l) => [l.id, l]));
  const unitKeys = new Map(db.select({ id: units.id, key: units.unitKey }).from(units).where(eq(units.skillId, skill.id)).all().map((u) => [u.id, u.key]));
  const nodeRows = db.select().from(nodes).where(eq(nodes.skillId, skill.id)).all();
  const lessonRows = db.select().from(lessons).where(eq(lessons.skillId, skill.id)).all();
  const versions = new Map(db.select().from(contentVersions).where(eq(contentVersions.skillId, skill.id)).all().map((v) => [v.id, v]));
  const below = (levelId: string): boolean => (levelById.get(levelId)?.order ?? 0) < start.order;

  /** The skill's own word that it has had material of the learner's, whether or not any is left. */
  const hadMaterial = skill.materialRevision > 0;
  const fileLessons: CourseFileDocument['lessons'] = [];
  // Which lessons of the file rest on the learner's material, by the concepts they teach (a file has no row ids).
  const fromMaterial = new Set<string>();
  let written = 0;
  for (const l of lessonRows.sort((a, b) => (levelById.get(a.levelId)?.order ?? 0) - (levelById.get(b.levelId)?.order ?? 0) || a.order - b.order)) {
    const version = l.currentVersionId ? versions.get(l.currentVersionId) : undefined;
    const level = levelById.get(l.levelId);
    if (!version || version.kind !== 'lesson' || version.status !== 'published' || !level) continue;
    written++;
    // A lesson that revisits something, or that goes over a gap in a level beneath the start, was made for one learner.
    if (l.purpose !== 'new' || below(l.levelId)) continue;
    const content = version.body as LessonOutput;
    // By what the lesson holds as well as by what its record says: the two are stored apart, and a restored profile's need not agree.
    const grounded = (version.verification.grounding?.length ?? 0) > 0 || pointsIntoMaterial(content);
    if (grounded) fromMaterial.add(`${level.levelKey}\n${l.nodeKeys.join(',')}`);
    // In a skill that has had material, every lesson is cleaned, whether or not anything marks it: a lesson written
    // before the material was added loses a few notes it could have kept, and no lesson written after keeps one it should not.
    const clean = grounded || hadMaterial;
    const record = recordOf(version.verification);
    fileLessons.push({ levelKey: level.levelKey, unitKey: unitKeys.get(l.unitId) ?? '', nodeKeys: l.nodeKeys, teachingPlan: l.teachingPlan, content: clean ? withoutMaterial(content) : content, record: clean ? recordWithoutMaterial(record) : record });
  }

  const fileExams: CourseFileDocument['exams'] = [];
  for (const exam of db.select().from(exams).where(eq(exams.skillId, skill.id)).all()) {
    const version = exam.currentVersionId ? versions.get(exam.currentVersionId) : undefined;
    const level = levelById.get(exam.levelId);
    if (!version || version.status !== 'published' || (version.kind !== 'exam' && version.kind !== 'capstone') || !level || below(level.id)) continue;
    fileExams.push({ levelKey: level.levelKey, content: examOutputOf(version.body as ExamContentBody), record: recordOf(version.verification) });
  }

  const fileTransfers: CourseFileDocument['transfers'] = [];
  for (const n of nodeRows.sort((a, b) => a.nodeKey.localeCompare(b.nodeKey, 'en', { numeric: true }))) {
    if (below(n.levelId)) continue;
    const published = [...versions.values()].filter((v) => v.kind === 'transfer' && v.ownerId === n.id && v.status === 'published').sort((a, b) => b.version - a.version)[0];
    if (published) fileTransfers.push({ nodeKey: n.nodeKey, exercises: (published.body as TransferBody).exercises, record: recordOf(published.verification) });
  }

  const doc: CourseFileDocument = {
    format: COURSE_FILE_FORMAT,
    formatVersion: COURSE_FILE_VERSION,
    exportedAt: new Date(now).toISOString(),
    appVersion,
    skill: { requestText: skill.requestText, goal: skill.goal, targetLevel: skill.targetLevel },
    teachability: reportForFile(report.report as TeachabilityOutput),
    // The notes on how the outline was fitted to one learner are about that learner.
    outline: { ...outlineWithoutMaterial(map.outline as OutlineOutput, hadMaterial), personalization_notes: [] },
    startLevelKey: map.startLevelKey,
    levels: mapped.map((l) => ({
      key: l.levelKey,
      lessonMinutes: lessonMinutesOf(lessonRows.filter((x) => x.levelId === l.id), skill.dailyMinutes),
      map: levelWithoutMaterial(levelAsWritten(l, unitKeys, nodeRows.filter((n) => n.levelId === l.id)), hadMaterial || nodeRows.some((n) => n.levelId === l.id && (n.sources?.length ?? 0) > 0)),
    })),
    lessons: fileLessons,
    exams: fileExams,
    transfers: fileTransfers,
    material: [],
  };
  return { doc, written, fromMaterial };
}

interface Written {
  skillId: string;
  title: string;
  summary: CourseFileSummary;
  /** Positions, in the file's lists, of the pieces that did not pass. Only a trial fills these; an import refuses instead. */
  leftOut: { lessons: number[]; exams: number[]; transfers: number[] };
  /** How many of the lessons hold code, and so wait for their run in the sandbox. */
  codeLessons: number;
  /** The file as the parsers kept it: only fields a schema knows, and only the pieces that passed. This is what an export hands out. */
  kept: CourseFileDocument;
}

/** The mark every piece of imported content carries, and its content-version record. */
function importedRecord(env: Envelope, record: CourseCheckRecord, now: number, withCode: boolean): VerificationJson {
  const imported: ImportedContentJson = { at: now, exportedAt: env.exportedAt, sourceAppVersion: env.appVersion, claimed: { solve: record.solve, review: record.review } };
  return {
    run: 1,
    generation: 0,
    patchedFrom: null,
    // Not made on this copy. What the file says about them is under `imported.claimed`.
    solve: null,
    review: null,
    rejected: null,
    // Code is run again here, by an app window, before the lesson is offered: it waits in the same queue as a lesson written here.
    ...(withCode ? { code: newCodeVerification() } : {}),
    imported,
  };
}

/**
 * Builds a new skill for `profileId` from a course file, inside the caller's transaction. Every piece is
 * parsed by its task's own schema, checked by its task's own code checks, and written by its task's own
 * writer. With `trial` set, a lesson, exam or transfer question that fails is left out and reported
 * instead of refusing the file: the export uses that, in a transaction it rolls back, to hand out only
 * a file that this version imports.
 */
function writeCourse(tx: Tx, profileId: string, input: unknown, opts: { now: number; trial: boolean }): Written {
  const env = readEnvelope(input);
  const { now } = opts;
  const profile = tx.select().from(profiles).where(eq(profiles.id, profileId)).get();
  if (!profile) return refuse('Choose a profile first.');
  const leftOut: Written['leftOut'] = { lessons: [], exams: [], transfers: [] };
  /** A piece that fails: left out in a trial, a refusal of the whole file otherwise. */
  const fail = (list: number[], index: number, what: string): void => {
    if (!opts.trial) damaged(what);
    list.push(index);
  };

  // ---- The skill, as a new one for this profile: nothing of the first learner's schedule or circumstances. ----
  const skillMeta = stamp(now);
  tx.insert(skills)
    .values({
      ...skillMeta,
      profileId,
      title: env.skill.requestText.slice(0, 80),
      requestText: env.skill.requestText,
      goal: env.skill.goal,
      targetLevel: env.skill.targetLevel || null,
      deadline: null,
      dailyMinutes: Math.min(480, Math.max(5, profile.dailyMinutesDefault)),
      daysPerWeek: 5,
      equipmentReported: '',
      priorExperience: '',
      status: 'intake',
    })
    .run();
  const skillId = skillMeta.id;
  const ctx = (params?: Record<string, unknown>): TaskContext => ({ profileId, ref: { kind: 'skill', id: skillId }, params });
  // The writers record which AI task produced a row. None did: the mark is taken off again below.
  const meta = { instanceId: 'course-file', now };

  // ---- The teachability report: the app's own rules decide the tier again, from the request in the file. ----
  const report = teachabilityOutput.safeParse(env.teachability);
  if (!report.success) return damaged(`the report on what can be taught is not as PACE writes it (${first(zodProblems(report.error))}).`);
  const reportProblems = teachabilityTask.postValidate!(tx, ctx(), report.data);
  if (reportProblems.length > 0) return damaged(`the report on what can be taught does not pass its checks (${first(reportProblems)}).`);
  const keptReport = reportForFile(report.data);
  teachabilityTask.onResult(tx, ctx(), keptReport, meta);
  if (getSkill(tx, skillId).status === 'declined') return refuse('This copy of PACE does not teach what this course is about, so the file was not imported.');
  tx.update(teachabilityReports).set({ taskInstanceId: null }).where(eq(teachabilityReports.skillId, skillId)).run();
  tx.update(equipmentItems).set({ userHas: null }).where(eq(equipmentItems.skillId, skillId)).run();
  tx.update(skills).set({ status: 'mapping', scopeConfirmedAt: now, updatedAt: now }).where(eq(skills.id, skillId)).run();

  // ---- The outline. ----
  const outline = outlineOutput.safeParse(env.outline);
  if (!outline.success) return damaged(`the course outline is not as PACE writes it (${first(zodProblems(outline.error))}).`);
  const outlineProblems = courseOutlineTask.postValidate!(tx, ctx(), outline.data);
  if (outlineProblems.length > 0) return damaged(`the course outline does not pass its checks (${first(outlineProblems)}).`);
  if (!outline.data.levels.some((l) => l.id === env.startLevelKey)) return damaged('the level the course starts at is not one of its levels.');
  const keptOutline: OutlineOutput = { ...outline.data, personalization_notes: [] };
  courseOutlineTask.onResult(tx, ctx(), keptOutline, meta);
  const kept: CourseFileDocument = { format: COURSE_FILE_FORMAT, formatVersion: COURSE_FILE_VERSION, exportedAt: env.exportedAt, appVersion: env.appVersion, skill: env.skill, teachability: keptReport, outline: keptOutline, startLevelKey: env.startLevelKey, levels: [], lessons: [], exams: [], transfers: [], material: [] };
  const map = latestMap(tx, skillId, ['draft']);
  if (!map) return damaged('the course outline could not be stored.');
  tx.update(courseMaps).set({ status: 'approved', approvedAt: now, startLevelKey: env.startLevelKey, ownerFeedback: null, taskInstanceId: null, updatedAt: now }).where(eq(courseMaps.id, map.id)).run();
  tx.update(skills).set({ status: 'mapping', updatedAt: now }).where(eq(skills.id, skillId)).run();

  // ---- Each level's concepts, in the order they were written, through the level task's own check and writer. ----
  const seenLevels = new Set<string>();
  for (const [i, entry] of env.levels.entries()) {
    const at = `level ${i + 1}`;
    const level = mapLevels(tx, map.id).find((l) => l.levelKey === entry.key);
    if (!level || seenLevels.has(entry.key)) return damaged(`${at} is not a level of the outline, or is there twice.`);
    seenLevels.add(entry.key);
    const out = levelOutput.safeParse(entry.map);
    if (!out.success) return damaged(`the concepts of ${at} are not as PACE writes them (${first(zodProblems(out.error))}).`);
    const params = { levelKey: entry.key };
    const problems = courseLevelTask.postValidate!(tx, ctx(params), out.data);
    if (problems.length > 0) return damaged(`the concepts of ${at} do not pass their checks (${first(problems)}).`);
    courseLevelTask.onResult(tx, ctx(params), out.data, meta);
    kept.levels.push({ key: entry.key, lessonMinutes: entry.lessonMinutes, map: out.data });
    // The writer has grouped the level's concepts into lessons for this learner's session length. A written
    // lesson fits the grouping it was written for, so the level is grouped again for the length the file names.
    if (!isBelowStart(tx, skillId, level.id)) planLessons(tx, skillId, level.id, entry.lessonMinutes, now);
  }
  const skill = getSkill(tx, skillId);
  if (skill.status !== 'active') return damaged('the file has no concepts for the level the course starts at.');
  const levelRows = mapLevels(tx, map.id);
  const levelByKey = new Map(levelRows.map((l) => [l.levelKey, l]));
  const unitRows = tx.select().from(units).where(eq(units.skillId, skillId)).all();
  const nodeRows = tx.select().from(nodes).where(eq(nodes.skillId, skillId)).all();
  const nodeByKey = new Map(nodeRows.map((n) => [n.nodeKey, n]));

  // ---- Written lessons: each goes to the planned lesson that teaches exactly its concepts, if it passes the lesson checks. ----
  const planned = tx.select().from(lessons).where(eq(lessons.skillId, skillId)).all();
  const taken = new Set<string>();
  let lessonCount = 0;
  let codeLessons = 0;
  for (const [i, entry] of env.lessons.entries()) {
    const at = `lesson ${i + 1}`;
    const level = levelByKey.get(entry.levelKey);
    const unit = level && unitRows.find((u) => u.levelId === level.id && u.unitKey === entry.unitKey);
    const slot = unit && planned.find((l) => l.unitId === unit.id && !taken.has(l.id) && l.nodeKeys.join(',') === entry.nodeKeys.join(','));
    if (!slot) {
      fail(leftOut.lessons, i, `${at} does not teach a set of concepts the course plan gives one lesson.`);
      continue;
    }
    // How each concept is taught is code's decision. The file's must be one code could have made for these concepts.
    const planProblem =
      entry.teachingPlan.map((p) => p.node_id).join(',') !== entry.nodeKeys.join(',')
        ? 'its teaching plan is not for its own concepts'
        : entry.teachingPlan.some((p) => {
              const n = nodeByKey.get(p.node_id);
              return !n || (p.ladder_start === null) !== (n.kind !== 'procedure') || (p.primary_format === 'visual' && !n.viz);
            })
          ? 'its teaching plan does not fit its concepts'
          : null;
    if (planProblem) {
      fail(leftOut.lessons, i, `${at}: ${planProblem}.`);
      continue;
    }
    const parsed = lessonOutput.safeParse(entry.content);
    if (!parsed.success) {
      fail(leftOut.lessons, i, `${at} is not as PACE writes a lesson (${first(zodProblems(parsed.error))}).`);
      continue;
    }
    // The lesson's own short id is code's too: it is the planned lesson's.
    const body: LessonOutput = { ...parsed.data, lesson_id: slot.lessonKey };
    const row: LessonRow = { ...slot, teachingPlan: entry.teachingPlan };
    const problems = checkLesson(body, lessonCheckContext(tx, row));
    const withCode = needsCodeCheck(body);
    if (problems.length > 0) {
      fail(leftOut.lessons, i, `${at} does not pass the lesson checks (${first(problems)}).`);
      continue;
    }
    taken.add(slot.id);
    const version = stamp(now);
    tx.insert(contentVersions)
      .values({ ...version, skillId, kind: 'lesson', ownerId: slot.id, version: 1, status: withCode ? 'pending_verification' : 'published', body, checks: { passed_at: now, imported: true }, verification: importedRecord(env, entry.record, now, withCode) })
      .run();
    tx.update(lessons)
      .set(
        withCode
          ? // Not offered yet: its code is run in the sandbox first (`settleImportedLessons` then offers it, or sends it to be written here).
            { teachingPlan: entry.teachingPlan, title: body.title, status: 'generating', failure: null, run: 1, updatedAt: now }
          : { teachingPlan: entry.teachingPlan, title: body.title, status: 'ready', currentVersionId: version.id, estMinutes: lessonMinutes(body), failure: null, run: 1, updatedAt: now },
      )
      .where(eq(lessons.id, slot.id))
      .run();
    kept.lessons.push({ levelKey: entry.levelKey, unitKey: entry.unitKey, nodeKeys: entry.nodeKeys, teachingPlan: entry.teachingPlan, content: body, record: entry.record });
    lessonCount++;
    if (withCode) codeLessons++;
  }

  // ---- Level exams and project briefs. ----
  let examCount = 0;
  let projectCount = 0;
  for (const [i, entry] of env.exams.entries()) {
    const at = `exam or project ${i + 1}`;
    const level = levelByKey.get(entry.levelKey);
    const parsed = examBuildOutput.safeParse(entry.content);
    if (!level || !level.exam || !level.capstone) {
      fail(leftOut.exams, i, `${at} is for a level that has no exam plan in the file.`);
      continue;
    }
    if (!parsed.success) {
      fail(leftOut.exams, i, `${at} is not as PACE writes one (${first(zodProblems(parsed.error))}).`);
      continue;
    }
    const mode = parsed.data.mode;
    if (tx.select({ id: exams.id }).from(exams).where(and(eq(exams.levelId, level.id), eq(exams.mode, mode))).get()) {
      fail(leftOut.exams, i, `${at} is there twice for one level.`);
      continue;
    }
    const examMeta = stamp(now);
    tx.insert(exams).values({ ...examMeta, profileId, skillId, levelId: level.id, mode, status: 'generating', currentVersionId: null, failure: null, run: 1, draft: null }).run();
    const exam = tx.select().from(exams).where(eq(exams.id, examMeta.id)).get()!;
    let problems: string[];
    try {
      problems = (mode === 'capstone' ? parsed.data.capstone === null : parsed.data.level_exam === null) ? ['its content is missing'] : checkExamBuild(parsed.data, examCheckContext(tx, exam));
    } catch (e) {
      problems = [e instanceof Error ? e.message : 'it could not be checked'];
    }
    if (problems.length > 0) {
      tx.delete(exams).where(eq(exams.id, exam.id)).run();
      fail(leftOut.exams, i, `${at} does not pass its checks (${first(problems)}).`);
      continue;
    }
    // A project in SQL is stored with the tables it names, copied from this course's own lessons, as a written one is.
    const body = mode === 'capstone' ? fillProjectTables(examBodyOf(parsed.data), projectTableSets(tx, level.id)) : examBodyOf(parsed.data);
    const version = stamp(now);
    tx.insert(contentVersions)
      .values({ ...version, skillId, kind: mode === 'capstone' ? 'capstone' : 'exam', ownerId: exam.id, version: 1, status: 'published', body, checks: { passed_at: now, imported: true }, verification: importedRecord(env, entry.record, now, false) })
      .run();
    tx.update(exams).set({ status: 'ready', currentVersionId: version.id, updatedAt: now }).where(eq(exams.id, exam.id)).run();
    kept.exams.push({ levelKey: entry.levelKey, content: parsed.data, record: entry.record });
    if (mode === 'capstone') projectCount++;
    else examCount++;
  }

  // ---- Transfer questions. ----
  let transferCount = 0;
  for (const [i, entry] of env.transfers.entries()) {
    const at = `transfer question ${i + 1}`;
    const node = nodeByKey.get(entry.nodeKey);
    if (!node || node.state === 'retired' || !node.transferProbe?.trim()) {
      fail(leftOut.transfers, i, `${at} is for a concept that has none in this course.`);
      continue;
    }
    if (tx.select({ id: contentVersions.id }).from(contentVersions).where(and(eq(contentVersions.ownerId, node.id), eq(contentVersions.kind, 'transfer'))).get()) {
      fail(leftOut.transfers, i, `${at} is there twice for one concept.`);
      continue;
    }
    const items = z.array(examItemSchema).safeParse(entry.exercises);
    if (!items.success) {
      fail(leftOut.transfers, i, `${at} is not as PACE writes one (${first(zodProblems(items.error))}).`);
      continue;
    }
    const body: TransferBody = { exercises: items.data as ExamItem[], review_items: [] };
    const problems = checkTransferBody(body, node.nodeKey);
    if (problems.length > 0) {
      fail(leftOut.transfers, i, `${at} does not pass its checks (${first(problems)}).`);
      continue;
    }
    tx.insert(contentVersions)
      .values({ ...stamp(now), skillId, kind: 'transfer', ownerId: node.id, version: 1, status: 'published', body, checks: { passed_at: now, imported: true }, verification: importedRecord(env, entry.record, now, false) })
      .run();
    kept.transfers.push({ nodeKey: entry.nodeKey, exercises: body.exercises, record: entry.record });
    transferCount++;
  }

  const counts: CourseImportSummaryJson = { levels: env.levels.length, lessons: lessonCount, exams: examCount, projects: projectCount, transfers: transferCount };
  tx.insert(courseImports).values({ ...stamp(now), profileId, skillId, formatVersion: env.formatVersion, exportedAt: env.exportedAt, sourceAppVersion: env.appVersion, summary: counts }).run();
  return { skillId, title: skill.title, summary: { ...counts, startLevel: levelByKey.get(env.startLevelKey)?.name ?? env.startLevelKey }, leftOut, codeLessons, kept };
}

/** A lesson's length, added up by code from its steps. */
const lessonMinutes = (body: LessonOutput): number => Math.round(body.segments.reduce((sum, s) => sum + s.est_minutes, 0) * 10) / 10;

/** Thrown to undo the trial import an export makes. It carries what the trial found. */
class TrialDone extends Error {
  constructor(readonly result: Written) {
    super('trial');
  }
}

/**
 * A skill's course as a file. The file is tried before it is handed out: it is imported into the same
 * profile inside a transaction that is always rolled back, and a written lesson, exam or transfer
 * question that this version would not import is left out of it. What is handed out is the copy the
 * trial's parsers kept, never the stored objects, and it is refused if it would be too large to take
 * in again. Makes no AI call and changes nothing.
 */
export function exportCourse(db: Db, skillId: string, appVersion: string, now = Date.now(), limitBytes = COURSE_IMPORT_LIMIT_BYTES): CourseExportDto {
  const skill = getSkill(db, skillId);
  const { doc, written, fromMaterial } = gather(db, skillId, appVersion, now);
  let trial: Written | undefined;
  try {
    db.transaction((tx) => {
      throw new TrialDone(writeCourse(tx, skill.profileId, doc, { now, trial: true }));
    });
  } catch (e) {
    if (e instanceof TrialDone) trial = e.result;
    else if (e instanceof CourseFileError) return refuse(`This course cannot be put in a file as it stands: ${e.message.replace(`${DAMAGED}: `, '')}`);
    else throw e;
  }
  const { leftOut, summary, kept: json } = trial!;
  if (Buffer.byteLength(JSON.stringify(json), 'utf8') > limitBytes) return refuse('This course is too large to put in one file: a course file may be 20 MiB at most, and this one would be larger.');
  return {
    json,
    filename: `pace-course-${skill.title.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'course'}`,
    summary,
    lessonsLeftOut: written - json.lessons.length,
    lessonsFromMaterial: json.lessons.filter((l) => fromMaterial.has(`${l.levelKey}\n${l.nodeKeys.join(',')}`)).length,
    othersLeftOut: leftOut.exams.length + leftOut.transfers.length,
  };
}

/**
 * Imports a course file as a new skill of `profileId`: every lesson not started, nothing known, nothing
 * due. All or nothing, in one transaction. Makes no AI call. Ids are new, so one file can be imported
 * twice, and by two profiles.
 */
export function importCourse(db: Db, profileId: string, input: unknown, now = Date.now()): CourseImportDto {
  try {
    const done = db.transaction((tx) => writeCourse(tx, profileId, input, { now, trial: false }));
    return { skillId: done.skillId, title: done.title, summary: done.summary, codeLessons: done.codeLessons };
  } catch (error) {
    if (error instanceof CourseFileError) throw error;
    // A piece that a check let through and a writer could not store: nothing was kept, and the reason is not the reader's to decode.
    return refuse(`${DAMAGED}: a part of it could not be stored.`);
  }
}

/** What the learner is told when a lesson from a file fails its sandbox run here. */
export const IMPORTED_CODE_FAILED = 'The code in this lesson from the course file did not pass its check on this computer, so that lesson was not used. It can be written here instead.';

/**
 * Finishes what a sandbox run decided about lessons that came in a course file. A lesson that holds
 * code is imported unoffered, with its code in the same queue as a lesson written here. Once an app
 * window has run it: passed, the lesson is published and ready; refused, the lesson goes back to be
 * written here in the usual way. Called whenever the queue settles something. Makes no AI call.
 */
export function settleImportedLessons(db: Db, profileId: string, now: number): number {
  return db.transaction((tx) => {
    let settled = 0;
    for (const { skillId } of tx.select({ skillId: courseImports.skillId }).from(courseImports).where(eq(courseImports.profileId, profileId)).all()) {
      const waiting = tx.select().from(lessons).where(eq(lessons.skillId, skillId)).all().filter((l) => l.currentVersionId === null && (l.status === 'generating' || l.status === 'queued'));
      for (const lesson of waiting) {
        const version = tx
          .select()
          .from(contentVersions)
          .where(and(eq(contentVersions.ownerId, lesson.id), eq(contentVersions.kind, 'lesson')))
          .all()
          // Only the file's own version, and only while no writing of the lesson has started since.
          .filter((v) => v.verification.imported && v.verification.run === lesson.run)
          .sort((a, b) => b.version - a.version)[0];
        if (!version) continue;
        if (version.status === 'checked' && version.verification.code?.status === 'passed') {
          tx.update(contentVersions).set({ status: 'published', updatedAt: now }).where(eq(contentVersions.id, version.id)).run();
          tx.update(lessons).set({ status: 'ready', currentVersionId: version.id, estMinutes: lessonMinutes(version.body as LessonOutput), failure: null, updatedAt: now }).where(eq(lessons.id, lesson.id)).run();
          settled++;
        } else if (version.status === 'rejected' && lesson.status === 'generating') {
          tx.update(lessons).set({ status: 'queued', failure: IMPORTED_CODE_FAILED, updatedAt: now }).where(eq(lessons.id, lesson.id)).run();
          settled++;
        }
      }
    }
    return settled;
  });
}

/** What a course's page says about where the course came from. Null for a course written on this copy. */
export interface CourseOriginDto {
  importedAt: number;
  /** Lessons whose current version came from the file: checked where they were written, not here. */
  lessonsFromFile: number;
  /** Lessons written, or written again, on this copy since: checked here. */
  lessonsWrittenHere: number;
  /** The lessons whose current version came from the file, so each can say so where it is listed. */
  lessonIds: string[];
  /** Lessons from the file that hold code and still wait for it to be run in the sandbox here. */
  lessonsWaitingForCode: number;
  /** What the file brought beside lessons, as counts. */
  brought: { exams: number; projects: number; transfers: number };
}

export function courseOrigin(db: Db, skillId: string): CourseOriginDto | null {
  const row = db.select().from(courseImports).where(eq(courseImports.skillId, skillId)).get();
  if (!row) return null;
  const current = new Set(db.select({ id: lessons.currentVersionId }).from(lessons).where(eq(lessons.skillId, skillId)).all().map((l) => l.id));
  const published = db.select({ id: contentVersions.id, ownerId: contentVersions.ownerId, verification: contentVersions.verification }).from(contentVersions).where(and(eq(contentVersions.skillId, skillId), eq(contentVersions.kind, 'lesson'))).all().filter((v) => current.has(v.id));
  const fromFile = published.filter((v) => v.verification.imported);
  return {
    importedAt: row.createdAt,
    lessonsFromFile: fromFile.length,
    lessonsWrittenHere: published.length - fromFile.length,
    lessonIds: fromFile.map((v) => v.ownerId).sort(),
    lessonsWaitingForCode: db.select({ verification: contentVersions.verification }).from(contentVersions).where(and(eq(contentVersions.skillId, skillId), eq(contentVersions.kind, 'lesson'), eq(contentVersions.status, 'pending_verification'))).all().filter((v) => v.verification.imported).length,
    brought: { exams: row.summary.exams, projects: row.summary.projects, transfers: row.summary.transfers },
  };
}
