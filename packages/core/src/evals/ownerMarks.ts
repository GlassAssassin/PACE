// The owner's own marks on a sample of the grader's gold answers (PROGRESS, Phase 1, Part 8).
//
// The gold grades were written by the same model family that grades them, so the audit's agreement
// is partly a model agreeing with a model. Here a person marks a sample, blind, and the audit report
// compares the three: the owner, the gold grade and the grader.
//
// Everything in this file is calculation. It reads and writes no file and calls no AI. The gold
// answers are written examples, not anyone's real answers.
import { z } from 'zod';
import { goldToGradeItem } from './auditTask';
import {
  AUDIT_GRADES, quadraticWeightedKappa,
  type AuditGrade, type GivenGrade, type GoldRow, type GraderAudit, type OwnerReportPart,
} from './graderAudit';

export const GOLD_SETS = ['assessor', 'transfer', 'exam', 'capstone'] as const;
export type GoldSetName = typeof GOLD_SETS[number];
export const goldSetFile = (set: GoldSetName): string => `${set}-gold.jsonl`;
/** The folder under `evals/results/` where `pnpm eval:grader` writes each set's audits. */
export const goldSetResultsFolder = (set: GoldSetName): string => (set === 'assessor' ? 'grader-audit' : `${set}-gold`);

/** How many answers a sample has: about twenty minutes at under a minute each, six from each of the four sets. */
export const OWNER_SAMPLE_SIZE = 24;
/** With fewer answers than this, one answer moves weighted kappa by a tenth or more, so the report says the figure means little. */
export const OWNER_KAPPA_MIN = 20;
export const OWNER_NOTE_MAX = 300;

export const OWNER_GRADES = [...AUDIT_GRADES, 'cant_judge'] as const;
export type OwnerGrade = typeof OWNER_GRADES[number];
const ORDER: Record<AuditGrade, number> = { lapsed: 0, partial: 1, recalled: 2 };
const standing = (grade: OwnerGrade | GivenGrade | null): grade is AuditGrade => grade === 'lapsed' || grade === 'partial' || grade === 'recalled';

// ---- The gold answers, as the marker and the sampler see them ----

/** One gold answer, with what the sampler needs to know about it. */
export interface MarkableRow {
  row: GoldRow;
  set: GoldSetName;
  /** A short print of everything the marker is shown. A mark made on other text is left out. */
  hash: string;
  disputed: boolean;
  /** Judgments in the set's last real audit where the app's final grade was not the gold grade. */
  moved: number;
  /** The app's final grade in each run of that audit; empty when the answer was not in it. */
  graderGrades: GivenGrade[];
}

/** What the marker is shown: the same question, rubric and answer key the grader is sent, and nothing else. */
export interface MarkingView {
  subject: string;
  /** The idea being tested, where the gold row states one and the answer key does not already repeat it. */
  claim: string | null;
  questionMd: string;
  rubric: { criterion: string; points: number; core: boolean }[];
  answerKeyMd: string | null;
  answer: string;
}

export function markingView(row: GoldRow): MarkingView {
  const item = goldToGradeItem(row);
  const key = item.item.answer_key as { model_answer_md?: unknown } | null;
  const answerKeyMd = typeof key?.model_answer_md === 'string' ? key.model_answer_md : null;
  return {
    subject: row.topic,
    // A transfer question's answer key is built from the claim, so the claim is not shown twice.
    claim: row.claim.trim() && row.assessment_kind !== 'transfer' ? row.claim : null,
    questionMd: item.item.prompt_md,
    rubric: item.item.rubric.map((r) => ({ criterion: r.criterion, points: r.points, core: r.core })),
    answerKeyMd,
    answer: item.production,
  };
}

/** cyrb53: a quick 53-bit text hash. It only has to notice that a row's text changed. */
function textHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

export const markingHash = (row: GoldRow): string => textHash(JSON.stringify(markingView(row)));

const isDisputed = (row: GoldRow): boolean => row.disputed !== undefined && row.disputed !== null && row.disputed !== false;

/**
 * Joins the gold sets with each set's last real audit. A mock audit says nothing about the grader,
 * so it is ignored here: it neither makes a case "hard" nor supplies the grader's grades.
 */
export function markableRows(
  sets: Partial<Record<GoldSetName, readonly GoldRow[]>>,
  audits: Partial<Record<GoldSetName, Pick<GraderAudit, 'engine' | 'items' | 'runs'> | null>> = {},
): MarkableRow[] {
  const out: MarkableRow[] = [];
  for (const set of GOLD_SETS) {
    const audit = audits[set]?.engine === 'claude_code' ? audits[set] : null;
    const goldThen = new Map((audit?.items ?? []).map((item) => [item.sid, item.gold]));
    for (const row of sets[set] ?? []) {
      const graderGrades: GivenGrade[] = [];
      let moved = 0;
      const was = goldThen.get(row.sid);
      if (audit && was) {
        for (const run of audit.runs) for (const j of run.judgments) {
          if (j.sid !== row.sid || j.status !== 'graded' || j.finalGrade === null) continue;
          graderGrades.push(j.finalGrade);
          if (standing(j.finalGrade) && j.finalGrade !== was) moved++;
        }
      }
      out.push({ row, set, hash: markingHash(row), disputed: isDisputed(row), moved, graderGrades });
    }
  }
  return out;
}

// ---- The sample ----

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Chooses which answers the owner is asked to mark, and in what order.
 *
 * - Each gold set gets an equal share (a set with too few answers left gives its share to the others).
 * - Up to half of a set's share is kept for its hardest cases: first the answers the grader moved in the
 *   last real audit, then the ones the gold set itself marks as disputed.
 * - The rest is filled so the set's three grades come out as even as they can, preferring answers the
 *   last real audit graded (so the grader can be compared with the owner on them), then kinds of case
 *   and subjects the sample has least of.
 * - The hardest come first; after that the sets take turns, so stopping early still leaves a spread.
 *
 * The same rows, size and seed always give the same sample.
 */
export function chooseOwnerSample(rows: readonly MarkableRow[], options: { size?: number; seed: number; exclude?: ReadonlySet<string> }): string[] {
  const size = options.size ?? OWNER_SAMPLE_SIZE;
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('A sample needs at least one answer.');
  const random = seeded(options.seed);
  // Sort first, so the order the rows arrived in cannot change the result; then shuffle with the seed.
  const pool = rows.filter((r) => !options.exclude?.has(r.row.sid)).sort((a, b) => (a.row.sid < b.row.sid ? -1 : a.row.sid > b.row.sid ? 1 : 0));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const sets = GOLD_SETS.filter((set) => pool.some((r) => r.set === set));
  const left = new Map(sets.map((set) => [set, pool.filter((r) => r.set === set)]));
  const total = Math.min(size, pool.length);

  // Equal shares, with what one set cannot fill handed to the next that can.
  const quota = new Map(sets.map((set) => [set, 0]));
  for (let given = 0; given < total; ) {
    let moved = false;
    for (const set of sets) {
      if (given < total && quota.get(set)! < left.get(set)!.length) {
        quota.set(set, quota.get(set)! + 1);
        given++;
        moved = true;
      }
    }
    if (!moved) break;
  }

  const picked: MarkableRow[] = [];
  const count = <K>(map: Map<K, number>, key: K) => map.get(key) ?? 0;
  const caseUse = new Map<string, number>();
  const topicUse = new Map<string, number>();
  const gradeUse = new Map<AuditGrade, number>();
  const take = (row: MarkableRow) => {
    picked.push(row);
    caseUse.set(row.row.case_type, count(caseUse, row.row.case_type) + 1);
    topicUse.set(row.row.topic, count(topicUse, row.row.topic) + 1);
    gradeUse.set(row.row.gold_grade, count(gradeUse, row.row.gold_grade) + 1);
    const rest = left.get(row.set)!;
    rest.splice(rest.indexOf(row), 1);
  };

  for (const set of sets) {
    const want = quota.get(set)!;
    const mine: MarkableRow[] = [];
    const rest = left.get(set)!;
    // `sort` is stable, so the seeded shuffle breaks every tie.
    const seen = (r: MarkableRow) => Number(r.graderGrades.length > 0);
    const hard = rest.filter((r) => r.moved > 0 || r.disputed).sort((a, b) => b.moved - a.moved || seen(b) - seen(a));
    for (const row of hard.slice(0, Math.ceil(want / 2))) {
      take(row);
      mine.push(row);
    }
    const audited = rest.some((r) => r.graderGrades.length > 0);
    while (mine.length < want && rest.length > 0) {
      const inSet = (grade: AuditGrade) => mine.filter((r) => r.row.gold_grade === grade).length;
      const grade = AUDIT_GRADES.filter((g) => rest.some((r) => r.row.gold_grade === g))
        .sort((a, b) => inSet(a) - inSet(b) || count(gradeUse, a) - count(gradeUse, b))[0]!;
      const next = rest.filter((r) => r.row.gold_grade === grade).sort((a, b) =>
        (audited ? seen(b) - seen(a) : 0) ||
        count(caseUse, a.row.case_type) - count(caseUse, b.row.case_type) ||
        count(topicUse, a.row.topic) - count(topicUse, b.row.topic))[0]!;
      take(next);
      mine.push(next);
    }
  }

  // Hardest first, then the sets in turn. The rest were picked grade by grade, so they are shuffled
  // again here: the order an answer comes in must say nothing about its grade.
  const tier = (r: MarkableRow) => (r.moved > 0 ? 0 : r.disputed ? 1 : 2);
  for (let i = picked.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [picked[i], picked[j]] = [picked[j]!, picked[i]!];
  }
  const order: MarkableRow[] = [];
  for (const t of [0, 1, 2]) {
    const queues = sets.map((set) => picked.filter((r) => r.set === set && tier(r) === t).sort((a, b) => b.moved - a.moved));
    while (queues.some((q) => q.length > 0)) for (const q of queues) if (q.length > 0) order.push(q.shift()!);
  }
  return order.map((r) => r.row.sid);
}

// ---- The marks file ----

export const OWNER_MARKS_FORMAT = 'pace-owner-marks';
export const OWNER_MARKS_VERSION = 2;
/** The file's name inside `evals/marks/`. The routes write this file and no other. */
export const OWNER_MARKS_FILE = 'owner-marks.jsonl';

export interface OwnerMark {
  sid: string;
  /** The blind mark, made before the gold grade was shown. This is the one every figure uses. */
  first: { grade: OwnerGrade; at: string };
  /** The owner's line of why, written with the first mark. */
  note: string;
  /** The latest mark, when the owner changed their mind after seeing the gold grade. */
  changed: { grade: OwnerGrade; at: string; note: string } | null;
  changes: number;
  /** "The gold grade looks wrong." It records the owner's view and changes no gold row. */
  flag: { at: string; note: string } | null;
  /** The gold grade when the mark was made, or null in a file from format 1. */
  goldWhenMarked: AuditGrade | null;
  /** `markingHash` of the row when the mark was made, or null in a file from format 1. */
  rowHash: string | null;
}
export interface OwnerSample { id: number; seed: number; createdAt: string; sids: string[] }
export interface OwnerMarksFile { samples: OwnerSample[]; marks: OwnerMark[] }

/** The marks file cannot be used as it is. The message is written for the owner and names no grade. */
export class OwnerMarksError extends Error {}

export const emptyOwnerMarks = (): OwnerMarksFile => ({ samples: [], marks: [] });
export const currentGrade = (mark: OwnerMark): OwnerGrade => mark.changed?.grade ?? mark.first.grade;

const stamp = z.string().min(10).max(40).refine((v) => Number.isFinite(Date.parse(v)), 'not a date');
const sid = z.string().trim().min(1).max(160);
const ownerGrade = z.enum(OWNER_GRADES);
const noteText = z.string().max(OWNER_NOTE_MAX);
const headerLine = z.object({ type: z.literal('header'), format: z.literal(OWNER_MARKS_FORMAT), version: z.number().int().min(1) }).strict();
const sampleLine = z.object({
  type: z.literal('sample'), id: z.number().int().min(1), seed: z.number().int().min(0).max(0xffffffff), created_at: stamp, sids: z.array(sid).min(1).max(1000),
}).strict();
const markLine = z.object({
  type: z.literal('mark'), sid,
  first: z.object({ grade: ownerGrade, at: stamp }).strict(),
  note: noteText,
  changed: z.object({ grade: ownerGrade, at: stamp, note: noteText }).strict().nullable(),
  changes: z.number().int().min(0),
  flag: z.object({ at: stamp, note: noteText }).strict().nullable(),
  gold_when_marked: z.enum(AUDIT_GRADES).nullable(),
  row_hash: z.string().min(1).max(40).nullable(),
}).strict();
/** Format 1, the first draft of this file: one grade per answer, with no record of a change or of the row marked. */
const markLineV1 = z.object({ type: z.literal('mark'), sid, grade: ownerGrade, at: stamp, note: noteText.optional(), flagged: z.boolean().optional() }).strict();

/**
 * Reads the marks file. An empty text is a file with no marks. Anything that cannot be read in full
 * is refused with a plain message: a file that is half understood must never be written back.
 */
export function parseOwnerMarks(text: string): OwnerMarksFile {
  const lines = text.split(/\r?\n/).map((line, i) => ({ line: line.trim(), n: i + 1 })).filter((l) => l.line.length > 0);
  if (lines.length === 0) return emptyOwnerMarks();
  const bad = (n: number, why: string): never => { throw new OwnerMarksError(`Line ${n} of the marks file ${why}.`); };
  const parsed = lines.map(({ line, n }) => {
    let value: unknown;
    try { value = JSON.parse(line); } catch { return bad(n, 'is not valid JSON'); }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad(n, 'is not a JSON object');
    return { value: value as Record<string, unknown>, n };
  });
  const header = headerLine.safeParse(parsed[0]!.value);
  if (!header.success) return bad(parsed[0]!.n, 'should be the header that names the format and its version, and is not');
  const version = header.data.version;
  if (version > OWNER_MARKS_VERSION) throw new OwnerMarksError(`The marks file is in format ${version}, and this copy of PACE reads up to format ${OWNER_MARKS_VERSION}. It was written by a newer PACE.`);
  const file = emptyOwnerMarks();
  for (const { value, n } of parsed.slice(1)) {
    if (value.type === 'sample') {
      const s = sampleLine.safeParse(value);
      if (!s.success) return bad(n, 'is a sample that is missing something or has something extra');
      if (new Set(s.data.sids).size !== s.data.sids.length) return bad(n, 'lists the same answer twice');
      if (file.samples.some((old) => old.id >= s.data.id)) return bad(n, 'has a sample number that is not higher than the one before it');
      file.samples.push({ id: s.data.id, seed: s.data.seed, createdAt: s.data.created_at, sids: s.data.sids });
    } else if (value.type === 'mark') {
      let mark: OwnerMark;
      if (version === 1) {
        const m = markLineV1.safeParse(value);
        if (!m.success) return bad(n, 'is a mark that is missing something or has something extra');
        mark = {
          sid: m.data.sid, first: { grade: m.data.grade, at: m.data.at }, note: m.data.note ?? '', changed: null, changes: 0,
          flag: m.data.flagged ? { at: m.data.at, note: '' } : null, goldWhenMarked: null, rowHash: null,
        };
      } else {
        const m = markLine.safeParse(value);
        if (!m.success) return bad(n, 'is a mark that is missing something or has something extra');
        if ((m.data.changed === null) !== (m.data.changes === 0)) return bad(n, 'says a mark was changed in one place and not in another');
        mark = {
          sid: m.data.sid, first: m.data.first, note: m.data.note, changed: m.data.changed, changes: m.data.changes,
          flag: m.data.flag, goldWhenMarked: m.data.gold_when_marked, rowHash: m.data.row_hash,
        };
      }
      if (file.marks.some((old) => old.sid === mark.sid)) return bad(n, `marks ${mark.sid} a second time`);
      file.marks.push(mark);
    } else return bad(n, 'is neither a sample nor a mark');
  }
  return file;
}

/** One JSON object per line, in a fixed key order, so a change shows as a one-line diff. Always written in the current format. */
export function serializeOwnerMarks(file: OwnerMarksFile): string {
  const lines: unknown[] = [{ type: 'header', format: OWNER_MARKS_FORMAT, version: OWNER_MARKS_VERSION }];
  for (const s of file.samples) lines.push({ type: 'sample', id: s.id, seed: s.seed, created_at: s.createdAt, sids: s.sids });
  for (const m of file.marks) {
    lines.push({
      type: 'mark', sid: m.sid, first: { grade: m.first.grade, at: m.first.at }, note: m.note,
      changed: m.changed ? { grade: m.changed.grade, at: m.changed.at, note: m.changed.note } : null, changes: m.changes,
      flag: m.flag ? { at: m.flag.at, note: m.flag.note } : null, gold_when_marked: m.goldWhenMarked, row_hash: m.rowHash,
    });
  }
  return lines.map((line) => JSON.stringify(line)).join('\n') + '\n';
}

/** A note is one line: line breaks become spaces, and it is cut at the limit. */
export const tidyNote = (note: string | null | undefined): string => (note ?? '').replace(/\s+/g, ' ').trim().slice(0, OWNER_NOTE_MAX);

export const currentSample = (file: OwnerMarksFile): OwnerSample | null => file.samples.at(-1) ?? null;

/**
 * Records a mark. The first mark on an answer is the blind one and is never replaced. A later,
 * different grade is kept beside it as a change. Sending the grade an answer already has does nothing.
 */
export function withMark(file: OwnerMarksFile, input: { sid: string; grade: OwnerGrade; note?: string | null; at: string; row: MarkableRow }): OwnerMarksFile {
  const note = tidyNote(input.note);
  const old = file.marks.find((m) => m.sid === input.sid);
  if (!old) {
    const mark: OwnerMark = {
      sid: input.sid, first: { grade: input.grade, at: input.at }, note, changed: null, changes: 0, flag: null,
      goldWhenMarked: input.row.row.gold_grade, rowHash: input.row.hash,
    };
    return { samples: file.samples, marks: [...file.marks, mark] };
  }
  if (currentGrade(old) === input.grade) return file;
  // A flag says "I differ from the gold grade and think it is wrong". It cannot outlive the difference.
  const keepFlag = standing(input.grade) && input.grade !== input.row.row.gold_grade;
  const next: OwnerMark = { ...old, changed: { grade: input.grade, at: input.at, note }, changes: old.changes + 1, flag: keepFlag ? old.flag : null };
  return { samples: file.samples, marks: file.marks.map((m) => (m === old ? next : m)) };
}

/** Can this answer be flagged? Only once it is marked with a grade that differs from the gold grade. */
export const canFlag = (mark: OwnerMark | undefined, gold: AuditGrade): boolean => !!mark && standing(currentGrade(mark)) && currentGrade(mark) !== gold;

export function withFlag(file: OwnerMarksFile, input: { sid: string; flagged: boolean; note?: string | null; at: string }): OwnerMarksFile {
  const old = file.marks.find((m) => m.sid === input.sid);
  if (!old) throw new OwnerMarksError('That answer has not been marked yet.');
  if (!input.flagged && !old.flag) return file;
  const next: OwnerMark = { ...old, flag: input.flagged ? { at: old.flag?.at ?? input.at, note: tidyNote(input.note) } : null };
  return { samples: file.samples, marks: file.marks.map((m) => (m === old ? next : m)) };
}

/** Starts a new sample from the answers that have no mark yet. Returns null when there are none left. */
export function withNewSample(file: OwnerMarksFile, rows: readonly MarkableRow[], options: { size?: number; at: string }): OwnerMarksFile | null {
  const id = (currentSample(file)?.id ?? 0) + 1;
  const sids = chooseOwnerSample(rows, { size: options.size, seed: id, exclude: new Set(file.marks.map((m) => m.sid)) });
  if (sids.length === 0) return null;
  return { samples: [...file.samples, { id, seed: id, createdAt: options.at, sids }], marks: file.marks };
}

// ---- What the page is sent ----

export interface OwnerMarkItemDto extends MarkingView {
  sid: string;
  set: GoldSetName;
  /** Null until the answer is marked. */
  mark: { first: OwnerGrade; current: OwnerGrade; note: string; changes: number; flagged: boolean; flagNote: string; canFlag: boolean } | null;
  /** Null until the answer is marked: the mark is blind. */
  reveal: {
    gold: AuditGrade;
    rationale: string;
    caseType: string;
    /** The gold set's own note that this grade is arguable, when it has one. */
    disputed: string | null;
    /** The app's final grade in each run of the set's last real audit; empty when the answer was not in one. */
    grader: GivenGrade[];
    /** The row's text has changed since it was marked, so the mark is left out of the figures. */
    stale: boolean;
  } | null;
}

export interface OwnerMarksStateDto {
  available: true;
  /** Where the marks are kept, as the owner would find it. */
  marksFile: string;
  sampleSize: number;
  /** Answers in the gold sets, and how many of them have no mark yet. */
  goldAnswers: number;
  unmarked: number;
  sample: { id: number; items: OwnerMarkItemDto[]; marked: number; finished: boolean } | null;
  /** Over every mark in the file, not only this sample. Only marked answers are counted, so nothing here gives an unmarked one away. */
  summary: { marked: number; cantJudge: number; counted: number; agree: number; differ: number; flagged: number };
}
export interface OwnerMarksUnavailableDto { available: false; reason: 'no_gold' | 'damaged'; message: string }
export type OwnerMarksDto = OwnerMarksStateDto | OwnerMarksUnavailableDto;

const disputeText = (row: GoldRow): string | null => {
  if (!isDisputed(row)) return null;
  if (typeof row.disputed === 'string') return row.disputed;
  const d = row.disputed as { was?: unknown; now?: unknown } | null;
  return typeof d?.was === 'string' && typeof d.now === 'string' ? `The gold set says this grade is arguable: it was first written as “${d.was}” and later changed to “${d.now}”.` : 'The gold set says this grade is arguable.';
};

/** Builds the page's view. The gold grade, its reason and the kind of case are added only to answers that already have a mark. */
export function ownerMarksState(file: OwnerMarksFile, rows: readonly MarkableRow[], marksFile: string): OwnerMarksStateDto {
  const bySid = new Map(rows.map((r) => [r.row.sid, r]));
  const marks = new Map(file.marks.map((m) => [m.sid, m]));
  const sample = currentSample(file);
  const items: OwnerMarkItemDto[] = [];
  for (const id of sample?.sids ?? []) {
    const r = bySid.get(id);
    // An answer taken out of the gold set since the sample was drawn is passed over.
    if (!r) continue;
    const mark = marks.get(id);
    items.push({
      sid: id, set: r.set, ...markingView(r.row),
      mark: mark ? {
        first: mark.first.grade, current: currentGrade(mark), note: mark.note, changes: mark.changes,
        flagged: mark.flag !== null, flagNote: mark.flag?.note ?? '', canFlag: canFlag(mark, r.row.gold_grade),
      } : null,
      reveal: mark ? {
        gold: r.row.gold_grade, rationale: r.row.rationale, caseType: r.row.case_type, disputed: disputeText(r.row),
        grader: r.graderGrades, stale: mark.rowHash !== null && mark.rowHash !== r.hash,
      } : null,
    });
  }
  const c = compareOwnerMarks(file, rows, null);
  const marked = items.filter((i) => i.mark).length;
  return {
    available: true, marksFile, sampleSize: OWNER_SAMPLE_SIZE, goldAnswers: rows.length, unmarked: rows.filter((r) => !marks.has(r.row.sid)).length,
    sample: sample ? { id: sample.id, items, marked, finished: items.length > 0 && marked === items.length } : null,
    summary: { marked: c.marked, cantJudge: c.cantJudge, counted: c.counted, agree: c.ownerVsGold.exact, differ: c.counted - c.ownerVsGold.exact, flagged: c.flagged.length },
  };
}

// ---- The three comparisons ----

/** How two sets of grades on the same answers line up. "Higher" always means the first-named gave the higher grade. */
export interface StepCounts {
  /** Distinct answers behind the pairs. */
  answers: number;
  /** Pairs compared. More than `answers` when an answer was graded in several runs. */
  pairs: number;
  exact: number;
  oneHigher: number;
  oneLower: number;
  twoHigher: number;
  twoLower: number;
  /** The audit's own quadratic weighted kappa; null when it cannot be worked out (every pair on one grade, or no pairs). */
  kappa: number | null;
  /** Too few answers for kappa to mean much. */
  tooSmall: boolean;
}

/** `second` is what `first` is measured against. */
export function compareGrades(pairs: readonly { first: AuditGrade; second: AuditGrade }[], answers: number): StepCounts {
  const steps = pairs.map((p) => ORDER[p.first] - ORDER[p.second]);
  const n = (d: number) => steps.filter((s) => s === d).length;
  return {
    answers, pairs: pairs.length, exact: n(0), oneHigher: n(1), oneLower: n(-1), twoHigher: n(2), twoLower: n(-2),
    kappa: quadraticWeightedKappa(pairs.map((p) => ({ gold: p.second, given: p.first }))),
    tooSmall: answers < OWNER_KAPPA_MIN,
  };
}

export interface OwnerDifference {
  sid: string;
  set: GoldSetName;
  caseType: string;
  owner: AuditGrade;
  gold: AuditGrade;
  note: string;
  flagged: boolean;
  /** What the owner wrote when flagging, if anything. */
  flagNote: string;
  disputed: boolean;
  grader: GivenGrade[];
}

export interface OwnerComparison {
  /** Every mark in the file. */
  marked: number;
  /** First mark was "I can't judge this one": counted here, left out below. */
  cantJudge: number;
  /** Marked answers no longer in the gold sets: left out. */
  missing: string[];
  /** Marked answers whose text has changed since: left out. */
  stale: string[];
  /** Answers the figures below are worked out on. */
  counted: number;
  ownerVsGold: StepCounts;
  bySet: { set: GoldSetName; marked: number; cantJudge: number; counted: number; agree: number }[];
  /** Null when no audit was given, the audit is a mock one, or the gold set has changed since it was run. */
  grader: { answers: number; skipped: number; vsOwner: StepCounts; vsGold: StepCounts } | null;
  mockAudit: boolean;
  /** The gold file is not the one the audit graded, so its judgments may be of other text and are not used. */
  auditOutOfDate: boolean;
  /** Counted answers that were picked as hard (the grader moved them, or the gold set calls them arguable), and how many of those differ. The sample leans on these on purpose. */
  hard: { counted: number; differ: number };
  /** Every counted answer where the owner's blind mark is not the gold grade. */
  differences: OwnerDifference[];
  /** Marks changed after the gold grade was shown. The first mark is still the one counted. */
  changed: { sid: string; first: OwnerGrade; now: OwnerGrade }[];
  flagged: string[];
  /** Counted answers whose gold grade is not what it was when they were marked. */
  goldChanged: { sid: string; was: AuditGrade; now: AuditGrade }[];
}

/**
 * Compares the owner's blind marks with the gold grades and, where an audit is given, with the
 * grades the app gave in that audit. Every comparison uses the first mark, never a changed one.
 *
 * An audit's judgments are joined to answers by id alone, and a saved audit keeps no answer text.
 * So the caller must say when the gold file is no longer the one the audit graded
 * (`auditOutOfDate`): the judgments could then be of other text, and are not used.
 */
export function compareOwnerMarks(
  file: OwnerMarksFile,
  rows: readonly MarkableRow[],
  audit: Pick<GraderAudit, 'engine' | 'items' | 'runs'> | null,
  options: { auditOutOfDate?: boolean } = {},
): OwnerComparison {
  const bySid = new Map(rows.map((r) => [r.row.sid, r]));
  const counted: { mark: OwnerMark; row: MarkableRow; owner: AuditGrade }[] = [];
  const missing: string[] = [];
  const stale: string[] = [];
  let cantJudge = 0;
  const bySet = GOLD_SETS.map((set) => ({ set, marked: 0, cantJudge: 0, counted: 0, agree: 0 }));
  for (const mark of file.marks) {
    const row = bySid.get(mark.sid);
    if (!row) { missing.push(mark.sid); continue; }
    const tally = bySet.find((s) => s.set === row.set)!;
    tally.marked++;
    if (mark.rowHash !== null && mark.rowHash !== row.hash) { stale.push(mark.sid); continue; }
    const owner = mark.first.grade;
    if (!standing(owner)) { cantJudge++; tally.cantJudge++; continue; }
    counted.push({ mark, row, owner });
    tally.counted++;
    if (owner === row.row.gold_grade) tally.agree++;
  }

  const auditOutOfDate = audit?.engine === 'claude_code' && options.auditOutOfDate === true;
  const real = audit?.engine === 'claude_code' && !auditOutOfDate ? audit : null;
  const isHard = (c: { row: MarkableRow }) => c.row.moved > 0 || c.row.disputed;
  let grader: OwnerComparison['grader'] = null;
  const audited = new Map<string, AuditGrade[]>();
  if (real) {
    const inAudit = new Set(real.items.map((i) => i.sid));
    let skipped = 0;
    for (const run of real.runs) for (const j of run.judgments) {
      if (!inAudit.has(j.sid) || !counted.some((c) => c.row.row.sid === j.sid)) continue;
      // A failed or ungradable judgment has no grade to compare.
      if (j.status !== 'graded' || !standing(j.finalGrade)) { skipped++; continue; }
      audited.set(j.sid, [...(audited.get(j.sid) ?? []), j.finalGrade]);
    }
    const both = counted.filter((c) => audited.has(c.row.row.sid));
    grader = {
      answers: both.length, skipped,
      vsOwner: compareGrades(both.flatMap((c) => audited.get(c.row.row.sid)!.map((g) => ({ first: g, second: c.owner }))), both.length),
      vsGold: compareGrades(both.flatMap((c) => audited.get(c.row.row.sid)!.map((g) => ({ first: g, second: c.row.row.gold_grade }))), both.length),
    };
  }

  return {
    marked: file.marks.length, cantJudge, missing, stale, counted: counted.length,
    ownerVsGold: compareGrades(counted.map((c) => ({ first: c.owner, second: c.row.row.gold_grade })), counted.length),
    bySet, grader, mockAudit: audit?.engine === 'mock', auditOutOfDate,
    hard: { counted: counted.filter(isHard).length, differ: counted.filter((c) => isHard(c) && c.owner !== c.row.row.gold_grade).length },
    differences: counted.filter((c) => c.owner !== c.row.row.gold_grade).map((c) => ({
      sid: c.row.row.sid, set: c.row.set, caseType: c.row.row.case_type, owner: c.owner, gold: c.row.row.gold_grade,
      note: c.mark.note, flagged: c.mark.flag !== null, flagNote: c.mark.flag?.note ?? '', disputed: c.row.disputed,
      // The grades of the audit being reported, and of no other. An audit that was given but cannot be
      // used (a mock one, or one of an older gold file) leaves this empty; only with no audit given at
      // all do the grades joined to the row, from its set's last real audit, stand in.
      grader: real ? (audited.get(c.row.row.sid) ?? []) : audit === null ? c.row.graderGrades : [],
    })),
    changed: file.marks.filter((m) => m.changed !== null).map((m) => ({ sid: m.sid, first: m.first.grade, now: currentGrade(m) })),
    flagged: file.marks.filter((m) => m.flag !== null).map((m) => m.sid),
    goldChanged: counted.filter((c) => c.mark.goldWhenMarked !== null && c.mark.goldWhenMarked !== c.row.row.gold_grade)
      .map((c) => ({ sid: c.row.row.sid, was: c.mark.goldWhenMarked!, now: c.row.row.gold_grade })),
  };
}

// ---- The report section ----

const cell = (value: string) => value.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const kappaCell = (c: StepCounts): string => {
  if (c.pairs === 0) return 'none to compare';
  const figure = c.kappa === null ? 'undefined' : c.kappa.toFixed(3);
  return c.tooSmall ? `${figure} (${c.answers} answers: too few to mean much)` : `${figure} (${c.answers} answers)`;
};
const stepRow = (label: string, c: StepCounts): string =>
  `| ${label} | ${c.answers} | ${c.pairs} | ${c.exact} | ${c.oneHigher} | ${c.oneLower} | ${c.twoHigher} | ${c.twoLower} | ${kappaCell(c)} |`;
const list = (sids: readonly string[]): string => sids.map(cell).join(', ');
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const OWNER_SECTION_TITLE = 'The owner’s own marks';

/**
 * The audit report's section on the owner's marks, and one line for the top of the report.
 * `comparison` is null when the marks file holds no marks; `problem` is set when it could not be read.
 * Nothing here changes the audit's verdict.
 */
export function ownerReportPart(comparison: OwnerComparison | null, problem: string | null = null): OwnerReportPart {
  const intro = [
    `## ${OWNER_SECTION_TITLE}`, '',
    'The verdict in this report rests on the gold grades, and a model wrote those. This section is the check on them: the owner marks a sample of the gold answers by hand, without seeing the gold grade or the grader’s grade (Settings, “Check the grader by hand”). The marks are kept in `evals/marks/owner-marks.jsonl`. Nothing in this section changes the verdict.', '',
  ];
  if (problem) {
    return {
      headline: 'The verdict rests on the gold grades. The owner’s marks could not be read, so nothing here says how far those can be trusted.',
      section: [...intro, `**The marks file could not be read, and was left as it is.** ${problem}`, ''],
    };
  }
  if (!comparison || comparison.marked === 0) {
    return {
      headline: 'The verdict rests on the gold grades. The owner has not marked any answers by hand yet, so nothing here says how far those can be trusted.',
      section: [...intro, '**No answers have been marked yet.** Until some are, the gold grades are a model’s word, and the agreement above is partly a model agreeing with a model.', ''],
    };
  }
  const c = comparison;
  const o = c.ownerVsGold;
  const lines = [...intro];
  const left: string[] = [];
  if (c.cantJudge) left.push(`${c.cantJudge} marked “I can’t judge this one”`);
  if (c.stale.length) left.push(`${c.stale.length} whose text has changed since it was marked (${list(c.stale)})`);
  if (c.missing.length) left.push(`${c.missing.length} no longer in the gold sets (${list(c.missing)})`);
  lines.push(`The owner has marked ${s(c.marked, 'answer')} by hand. ${left.length ? `Left out of the figures below: ${left.join('; ')}. ` : ''}**${s(c.counted, 'answer')} ${c.counted === 1 ? 'is' : 'are'} counted.** Each figure uses the owner’s first mark, made before the gold grade was shown.`, '');
  if (c.counted === 0) {
    lines.push('No counted answers, so there is nothing to compare yet.', '');
    return { headline: 'The verdict rests on the gold grades. The owner has marked answers, but none that can be counted yet.', section: lines };
  }

  lines.push('| Comparison | Answers | Pairs | Same grade | One step higher | One step lower | Two steps higher | Two steps lower | Weighted kappa |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    stepRow('Owner against gold', o));
  if (c.grader && c.grader.answers > 0) lines.push(stepRow('Grader against owner', c.grader.vsOwner), stepRow('Grader against gold, same answers', c.grader.vsGold));
  lines.push('', '“Higher” means the first one named gave the higher grade: in the first row, the owner marked higher than the gold grade. The grades run Not yet (lapsed), Partly there (partial), Got it (recalled), so two steps is Not yet against Got it. Weighted kappa is the same measure as QWK above.', '');
  if (c.mockAudit) lines.push('This is a mock audit, so its grades say nothing about the grader and are not compared with the owner’s marks.', '');
  else if (c.auditOutOfDate) lines.push('The gold set has changed since this audit was run. A saved audit keeps no answer text, so its grades could be for answers as they used to be, and they are not compared with the owner’s marks. Run the audit again to compare the grader with the owner.', '');
  else if (!c.grader) lines.push('No audit was given, so the grader is not compared here.', '');
  else if (c.grader.answers === 0) lines.push('This audit graded none of the answers the owner has counted marks on, so the grader cannot be compared with the owner here.', '');
  else {
    lines.push(`The grader rows use this audit’s final grades on the ${s(c.grader.answers, 'answer')} that both it and the owner graded: one pair for each run.${c.grader.skipped ? ` ${s(c.grader.skipped, 'judgment')} had no grade (failed or ungradable) and ${c.grader.skipped === 1 ? 'is' : 'are'} left out.` : ''}`, '');
  }

  const share = `${o.exact} of ${o.answers}`;
  const off = o.answers - o.exact;
  if (o.tooSmall) lines.push(`**Too few answers to lean on.** The owner and the gold grade agree on ${share}, but with fewer than ${OWNER_KAPPA_MIN} counted answers one answer moves kappa by a tenth or more. Read the counts, not the kappa, and mark more before trusting either.`, '');
  else if (off === 0) lines.push(`**The gold grades held up on this sample.** The owner and the gold grade agree on all ${o.answers} counted answers. This is a sample, not the whole of the gold sets.`, '');
  else lines.push(`**The owner and the gold grade agree on ${share} counted answers and differ on ${off}.** ${o.twoHigher + o.twoLower > 0 ? `${s(o.twoHigher + o.twoLower, 'difference')} ${o.twoHigher + o.twoLower === 1 ? 'is' : 'are'} two steps apart, which is more than a matter of judgment. ` : ''}Each difference is listed below.`, '');
  // The sample is picked, not drawn at random: no share of it stands for the gold sets as a whole.
  const amongHard = off === 0 ? '' : ` ${c.hard.differ} of the ${s(off, 'difference')} ${c.hard.differ === 1 ? 'is' : 'are'} among them.`;
  lines.push(`**This is not a fair draw from the gold sets, so these counts are not an estimate of how many gold grades are wrong overall.** The sample is picked to lean on the hardest answers and to hold the same number of each grade from each set. ${c.hard.counted} of the ${s(o.answers, 'counted answer')} ${c.hard.counted === 1 ? 'is one' : 'are ones'} the grader moved in a real audit or the gold set itself calls arguable.${amongHard}`, '');
  if (c.grader && c.grader.answers > 0 && c.grader.vsOwner.tooSmall) lines.push(`The grader is compared with the owner on only ${s(c.grader.answers, 'answer')}, which is too few for its kappa to mean much.`, '');

  lines.push('### By gold set', '', '| Gold set | Marked | Can’t judge | Counted | Same as gold |', '| --- | ---: | ---: | ---: | ---: |');
  for (const set of c.bySet) lines.push(`| ${set.set} | ${set.marked} | ${set.cantJudge} | ${set.counted} | ${set.agree} |`);
  lines.push('', '### Where the owner and the gold grade differ', '',
    'Each of these is either a wrong gold row or a real difference of judgment, and is worth reading. A flag is the owner saying “the gold grade looks wrong”. It changes nothing by itself: changing a gold row is an edit of the gold set, reviewed like any other.', '',
    '| sid | Gold set | Case type | Owner | Gold | Grader, each run | Flagged | Disputed in the gold set | Owner’s note |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const d of c.differences) lines.push(`| ${cell(d.sid)} | ${d.set} | ${cell(d.caseType)} | ${d.owner} | ${d.gold} | ${d.grader.join(', ') || 'not audited'} | ${d.flagged ? 'yes' : 'no'} | ${d.disputed ? 'yes' : 'no'} | ${cell([d.note, d.flagNote && `On the flag: ${d.flagNote}`].filter(Boolean).join(' '))} |`);
  if (!c.differences.length) lines.push('| None | | | | | | | | |');
  lines.push('');
  if (c.flagged.length) lines.push(`Flagged as “the gold grade looks wrong”: ${list(c.flagged)}.`, '');
  if (c.changed.length) lines.push(`Marks the owner changed after the gold grade was shown (the first mark is still the one counted): ${c.changed.map((m) => `${cell(m.sid)} (${m.first} to ${m.now})`).join(', ')}.`, '');
  if (c.goldChanged.length) lines.push(`Gold grades that were changed after the owner marked the answer (the figures use the gold grade as it is now): ${c.goldChanged.map((g) => `${cell(g.sid)} (${g.was} to ${g.now})`).join(', ')}.`, '');
  return {
    headline: `The verdict rests on the gold grades. The owner has marked ${s(c.counted, 'answer')} by hand and agrees with the gold grade on ${o.exact}${o.tooSmall ? `; that is too few to lean on (fewer than ${OWNER_KAPPA_MIN})` : ''}. See “${OWNER_SECTION_TITLE}” below.`,
    section: lines,
  };
}
