// "Need more information", written for the learner (spec/07 §7.7; the task `profile.probe`).
//
// The first kind of check (`checks.ts`) is made of reviews that were due anyway. This one is written: two short
// matched practice problems on concepts the learner already knows, each followed by a question answered from
// memory. It is for the one teaching question that ordinary lessons answer badly: what helps after a miss, hints one
// step at a time or the worked solution. In a lesson that help is met only when a practice answer is wrong, so a
// learner who rarely misses gives the question almost nothing to go on. Here the two problems are on concepts the
// learner is shakiest on, and the check counts only when both were missed, so that both kinds of help were really met.
//
// Two more designs of the same size ask the other two teaching questions (Part 2m). Each practices two concepts the
// learner slipped on at their last review. First both problems, answered once each and met cold, with nothing said
// about how they went. Then, for each concept, a short explanation and a question from memory. What differs between
// the two concepts is the explanation and nothing else: the example first or the rule first (`sequencing_pair`), or
// in words or as a picture (`format_pair`). Such a check counts only when both problems were missed, and that is
// known before either explanation is shown: nothing that happens after the toss takes effect decides what counts.
//
// This file is the part with no database in it: the rules for when, the choice of the two concepts, the shape of
// what the model writes, the checks on it, and its conversion to what the lesson player takes.
import { z } from 'zod';
import type { KnowledgeKind, ProbeDesignJson, SessionMode, TraitId } from '@pace/db';
import { assetSchema, exerciseSchema, itemKey, nodeKeyRef, type Asset, type Exercise } from '../content/exercise';
import { gradeDeterministic } from '../grading/deterministic';
import { disallowedLinks } from '../content/links';
import { answerStrings, checkAssets, checkKey, checkRubric, hintLeaks, hintNamesOption } from '../lessons/checks';
import type { LessonOutput } from '../lessons/schema';
import { CHECK_RULES } from './checks';
import { assignArm, EXPERIMENTS } from './experiments';

const DAY = 86_400_000;

export const PROBE_RULES = {
  /** The whole check, by the writer's own estimate (spec/07 §7.7: under three minutes). */
  seconds: 180,
  /** A concept can be used once its first "from memory" answer in a lesson is this old. */
  learnedMs: DAY,
  /**
   * "Not settling from normal lessons": the learner has been studying for at least `slowDays` days, and the teaching
   * question their lessons are settling now has had fewer than `slowOutcomes` results in the last `slowDays` days.
   */
  slowDays: 14,
  slowOutcomes: 4,
  /** A check that could not be written is not tried again for this many days. */
  retryDays: 7,
  /** Writings of one check before it is given up: the first, and one more after a review said to write it again. */
  builds: 2,
  /** The practice problem must be one code grades, so the only AI calls in a check are the two answers from memory. */
  practiceTypes: ['short_answer', 'mcq'] as const,
  /** AI calls that must be left today before a check is offered: its two answers from memory, each read twice at most. */
  gradingCalls: 4,
  /**
   * The designs with an explanation. The learner cannot carry on from one until it has been in front of them for
   * this long: one passed at once was not read, and how it was put cannot then have mattered. Every explanation of
   * every such check is held this long, so it is a floor on what everyone gets and never a reason to leave a result
   * out. Even a short explanation takes longer than this to read.
   */
  readMs: 5_000,
  /** The sizes of an explanation's parts, in characters: long enough to say something, short enough to read in half a minute. */
  teach: { rule: [40, 600], example: [60, 800], text: [150, 1200], caption: [20, 300] },
  /** Two explanations that are compared may differ in length by this factor at most. */
  teachRatio: 1.6,
  /**
   * A practice problem of a design with an explanation is asked the way a lesson asks for a first try, and its
   * working is shown as a short note at the end. Both have their sizes, in characters, and a choice its count.
   */
  cold: { prompt: 600, option: 400, options: 6, solution: 600 },
} as const;

/** The teaching questions a written check can be for, and the traits they settle. */
export type ProbeExperiment = ProbeDesignJson['experiment'];
export const PROBE_TRAITS: readonly TraitId[] = (Object.keys(EXPERIMENTS) as ProbeExperiment[]).map((id) => EXPERIMENTS[id].trait);

/** Where the teaching question a check is for stands, and how fast lessons are settling things. */
export interface ProbeQuestion {
  /** The question the check is for has its verdict. */
  settled: boolean;
  /** When the learner's first concept was learned. Null when none has been. */
  studyingSince: number | null;
  /** Results counted in the last `slowDays` days for the question lessons are settling now, whichever that is. */
  recentOutcomes: number;
}

/** Is a written check worth having at all? Decided before anything is written. */
export function probeWanted(q: ProbeQuestion, now: number): boolean {
  if (q.settled || q.studyingSince === null) return false;
  // "Slow" needs a real stretch of study to be measured over: nothing is written for someone in their first two weeks.
  if (now - q.studyingSince < PROBE_RULES.slowDays * DAY) return false;
  return q.recentOutcomes < PROBE_RULES.slowOutcomes;
}

export type ProbeBlock = 'no_profile' | 'quick_session' | 'focus_profile' | 'one_a_day' | 'three_a_week' | 'skipped';

export interface ProbeOfferFacts {
  hasProfile: boolean;
  mode: SessionMode;
  focusProfile: boolean;
  /** Every check offered before, of either kind: when, how it ended, and whether that was earlier today. */
  history: { traitId: TraitId; outcome: 'started' | 'skipped'; at: number; today: boolean }[];
  now: number;
}

/** Why a ready check is not offered in this session; null when it may be. The limits are shared with the other kind. */
export function probeBlocked(f: ProbeOfferFacts): ProbeBlock | null {
  if (!f.hasProfile) return 'no_profile';
  if (f.mode === 'quick') return 'quick_session';
  if (f.focusProfile) return 'focus_profile';
  if (f.history.some((h) => h.today)) return 'one_a_day';
  if (f.history.filter((h) => h.outcome === 'started' && f.now - h.at < 7 * DAY).length >= CHECK_RULES.perWeek) return 'three_a_week';
  // A skip holds for every design of the written check: nothing on the offer says which teaching question a check
  // is for, so to the learner they are one thing, and "not now" must not be answered with another one the next day.
  if (f.history.some((h) => h.outcome === 'skipped' && PROBE_TRAITS.includes(h.traitId) && f.now - h.at < CHECK_RULES.skipDays * DAY)) return 'skipped';
  return null;
}

/** A learned concept a check could practice. */
export interface PairCandidate {
  nodeKey: string;
  kind: KnowledgeKind;
  /** The level it belongs to: two concepts are matched only within one. */
  levelId: string;
  estMinutes: number;
  /** When its first "from memory" answer in a lesson was graded. */
  learnedAt: number;
  order: number;
  /**
   * It has had a graded review. Until then its first review is still to come, and that review is what the lessons'
   * own teaching questions are settled from: a check must not practice a concept just before it.
   */
  reviewed: boolean;
  /** Its latest graded review was not a full recall. A problem on such a concept is one the learner may well miss. */
  shaky: boolean;
  /** Still part of the course: not retired by a change to the plan. */
  live: boolean;
  /** The course map gives it a visual shape, so it can honestly be explained as a picture. Absent means no. */
  visual?: boolean;
}

/** What a design asks of its two concepts beyond the rules every check has. */
export interface PairNeeds {
  /** Both slipped at their last review. */
  shaky?: boolean;
  /** Both have a visual shape in the course map. */
  visual?: boolean;
}

/**
 * The help after a miss is met on any concept the learner may miss, so that design only prefers the shaky ones.
 * The two designs with an explanation count only when both problems are missed, and a concept recalled in full at
 * its last review will rarely be: such a check would be written, reviewed and graded for nothing. So they are
 * written only on two concepts that slipped. A picture is only asked for where the course map says one fits, which
 * is the rule lessons use for the same question.
 */
export const PAIR_NEEDS: Record<ProbeExperiment, PairNeeds> = { feedback: {}, sequencing: { shaky: true }, format: { shaky: true, visual: true } };

/** True when `a` comes before `b`, comparing field by field. */
function lower(a: readonly number[], b: readonly number[]): boolean {
  const k = a.findIndex((x, i) => x !== b[i]);
  return k !== -1 && a[k]! < b[k]!;
}

/**
 * The two concepts a check practices: still in the course, learned at least a day ago, reviewed at least once, never
 * used by a check before, and of the same kind and level. A fact has no solution to work through, so only procedures
 * and concepts are used. Of the pairs that match, the one with the most shaky concepts, then procedures, then the
 * closest in size, then the ones learned longest ago. Null when no two match. The same candidates always give the
 * same pair.
 */
export function choosePair(candidates: PairCandidate[], used: ReadonlySet<string>, now: number, needs: PairNeeds = {}): [PairCandidate, PairCandidate] | null {
  const pool = candidates
    .filter((c) => c.kind !== 'fact' && c.live && c.reviewed && !used.has(c.nodeKey) && now - c.learnedAt >= PROBE_RULES.learnedMs)
    .filter((c) => (!needs.shaky || c.shaky) && (!needs.visual || c.visual === true));
  let best: { pair: [PairCandidate, PairCandidate]; score: number[] } | null = null;
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const [a, b] = pool[i]!.order <= pool[j]!.order ? [pool[i]!, pool[j]!] : [pool[j]!, pool[i]!];
      if (a.kind !== b.kind || a.levelId !== b.levelId) continue;
      // Smaller is better, field by field.
      const score = [2 - Number(a.shaky) - Number(b.shaky), a.kind === 'procedure' ? 0 : 1, Math.abs(a.estMinutes - b.estMinutes), a.learnedAt + b.learnedAt, a.order * 10_000 + b.order];
      if (!best || lower(score, best.score)) best = { pair: [a, b], score };
    }
  }
  return best?.pair ?? null;
}

/** A check's two results are compared with each other and with nothing else. */
export const probeStratum = (probeId: string): string => `probe:${probeId}`;

/**
 * Which concept is practiced with which help: the two places of one block, seeded by the check's own id. So each
 * check is a fair coin of its own, and the experiment's test shuffles the labels inside that pair and nowhere else.
 */
export function designFor(pair: readonly [string, string], probeId: string): Extract<ProbeDesignJson, { kind: 'feedback_pair' }> {
  const arm = (i: number) => assignArm('feedback', probeId, probeStratum(probeId), i) as 'hint_ladder' | 'worked_solution';
  return { kind: 'feedback_pair', experiment: 'feedback', arms: pair.map((node_id, i) => ({ arm_id: `a${i + 1}`, node_id, condition: arm(i) })) };
}

const DESIGN_KIND = { feedback: 'feedback_pair', sequencing: 'sequencing_pair', format: 'format_pair' } as const;

/** The same toss for any of the three questions: the two concepts get the question's two ways, one each, by a fair coin. */
export function designOf(experiment: ProbeExperiment, pair: readonly [string, string], probeId: string): ProbeDesignJson {
  if (experiment === 'feedback') return designFor(pair, probeId);
  const arms = pair.map((node_id, i) => ({ arm_id: `a${i + 1}`, node_id, condition: assignArm(experiment, probeId, probeStratum(probeId), i) }));
  return { kind: DESIGN_KIND[experiment], experiment, arms } as ProbeDesignJson;
}

/** True for the designs that show a short explanation between the problem and the question from memory. */
export const hasExplanation = (design: Pick<ProbeDesignJson, 'kind'>): boolean => design.kind !== 'feedback_pair';

// ---- What the model writes ----

/**
 * The short explanation of one concept, in the designs that have one. `sequencing_pair`: `rule_md` and `example_md`,
 * two parts that each stand alone, which the app puts in the order of the arm. `format_pair`: `content_md`, and for
 * the arm shown as a picture one `mermaid` or `svg` asset, with `content_md` as its short caption.
 */
export const probeTeach = z.object({
  rule_md: z.string().min(1).max(2000).optional(),
  example_md: z.string().min(1).max(2000).optional(),
  content_md: z.string().min(1).max(3000).optional(),
  assets: z.array(assetSchema).max(4).optional(),
});
export type ProbeTeach = z.infer<typeof probeTeach>;

const probeSegment = z.object({
  arm_id: itemKey,
  node_id: nodeKeyRef,
  condition: z.string().min(1).max(40),
  exercise_ids: z.array(itemKey).min(1).max(4),
  est_seconds: z.number().min(5).max(600),
  /** Only in the designs with an explanation. A `feedback_pair` check has no teaching text, and any written is not kept. */
  teach: probeTeach.nullable().optional(),
});

export const probeOutput = z.object({
  learner_intro_md: z.string().min(1).max(400),
  segments: z.array(probeSegment).min(1).max(4),
  exercises: z.array(exerciseSchema).min(1).max(8),
  uncertain_items: z.array(z.object({ ref: z.string().min(1).max(60), note: z.string().min(1).max(800) })).max(10).default([]),
  warnings: z.array(z.string().min(1).max(800)).max(10).default([]),
});
export type ProbeOutput = z.infer<typeof probeOutput>;

export const PROBE_INTRO_START = 'Need more information:';
/**
 * Words that would tell the learner what is being looked at. Only what could hardly be about the subject itself:
 * an introduction to a check on loop conditions or on comparing fractions has to be able to say so.
 */
const NAMES_IT = /\b(experiments?|hint ladders?|worked solutions?|personality traits?|learning styles?|being tested|test of you)\b/i;

/** The checks Zod can't express. An empty list means the check can be stored. */
export function checkProbe(out: ProbeOutput, design: ProbeDesignJson): string[] {
  const issues: string[] = [];
  if (!out.learner_intro_md.startsWith(PROBE_INTRO_START)) issues.push(`learner_intro_md: must start with "${PROBE_INTRO_START}"`);
  const named = NAMES_IT.exec(out.learner_intro_md);
  if (named) issues.push(`learner_intro_md: leave out "${named[0]}"; say only that it is a quick check which also counts as practice`);
  if (out.segments.length !== design.arms.length) issues.push(`segments: expected ${design.arms.length}, one per arm in the design's order, found ${out.segments.length}`);

  const links = disallowedLinks(out);
  if (links.length > 0) issues.push(`links: only allowlisted sites may be linked; remove ${links.slice(0, 3).join(', ')}`);

  const byId = new Map(out.exercises.map((e) => [e.id, e]));
  if (byId.size !== out.exercises.length) issues.push('exercises: every exercise needs its own id');
  const usedIds: string[] = [];
  const practice: Exercise[] = [];
  const checks: Exercise[] = [];
  const taught = hasExplanation(design);
  /** The question from memory of each arm, by its place in the design. */
  const recallOf: (Exercise | undefined)[] = [];
  for (const [i, arm] of design.arms.entries()) {
    const seg = out.segments[i];
    const at = `segments.${i}`;
    if (!seg) continue;
    if (seg.arm_id !== arm.arm_id || seg.node_id !== arm.node_id || seg.condition !== arm.condition) {
      issues.push(`${at}: must copy the design's arm exactly (arm_id "${arm.arm_id}", node_id "${arm.node_id}", condition "${arm.condition}")`);
    }
    if (seg.exercise_ids.length !== 2) {
      issues.push(`${at}.exercise_ids: a ${design.kind} arm has exactly two: the practice problem, then the question from memory`);
      continue;
    }
    usedIds.push(...seg.exercise_ids);
    const [p, c] = seg.exercise_ids.map((id) => byId.get(id));
    recallOf[i] = c;
    for (const [id, e] of [[seg.exercise_ids[0]!, p], [seg.exercise_ids[1]!, c]] as const) {
      if (!e) issues.push(`${at}.exercise_ids: there is no exercise "${id}"`);
      else if (e.node_id !== arm.node_id) issues.push(`exercises.${id}.node_id: must be "${arm.node_id}", the concept of its arm`);
    }
    if (p) {
      const pat = `exercises.${p.id}`;
      practice.push(p);
      if (!(PROBE_RULES.practiceTypes as readonly string[]).includes(p.type)) issues.push(`${pat}.type: the practice problem must be one of ${PROBE_RULES.practiceTypes.join(', ')}`);
      // With an explanation to follow, the problem is answered once and nothing is said about it until the end of
      // the check: a hint, or its working, would be a second kind of help between the problem and the explanation.
      if (taught) {
        if (p.hints.length > 0) issues.push(`${pat}.hints: in a ${design.kind} check the practice problem has none; it is answered once, and its working is shown at the end`);
        // It is asked the way a lesson asks for a first try, which shows words and a list of choices and nothing else.
        if (p.assets.length > 0) issues.push(`${pat}.assets: in a ${design.kind} check the practice problem has none; put what it needs into its prompt`);
        if (p.prompt_md.length > PROBE_RULES.cold.prompt) issues.push(`${pat}.prompt_md: at most ${PROBE_RULES.cold.prompt} characters in a ${design.kind} check; this is ${p.prompt_md.length}`);
        if (p.explanation_md.length > PROBE_RULES.cold.solution) issues.push(`${pat}.explanation_md: at most ${PROBE_RULES.cold.solution} characters in a ${design.kind} check; this is ${p.explanation_md.length}`);
        if (p.type === 'mcq') {
          const texts = p.options.map((o) => o.text_md.trim());
          if (texts.length > PROBE_RULES.cold.options) issues.push(`${pat}.options: at most ${PROBE_RULES.cold.options} in a ${design.kind} check`);
          if (texts.some((t) => t.length > PROBE_RULES.cold.option)) issues.push(`${pat}.options: each at most ${PROBE_RULES.cold.option} characters in a ${design.kind} check`);
          // The learner's choice comes back as its words, so two options with the same words could not be told apart.
          if (new Set(texts).size !== texts.length) issues.push(`${pat}.options: no two options may have the same words`);
        }
      }
      // Both arms carry both kinds of help, so the content never says which arm it is: the app shows one of them.
      else if (p.hints.length !== 4 || p.hints.some((h, k) => h.rung !== `H${k + 1}`)) issues.push(`${pat}.hints: needs exactly four rungs, H1 to H4 in order`);
      if (p.explanation_md.trim().length < 30) issues.push(`${pat}.explanation_md: needs the worked solution, step by step`);
      checkKey(pat, p, issues);
      checkAssets(`${pat}.assets`, p.assets, issues);
      const answers = answerStrings(p);
      for (const [k, h] of p.hints.slice(0, 3).entries()) if (answers.some((a) => hintLeaks(h.text_md, a))) issues.push(`${pat}.hints.${k}: gives the answer away; only the last rung may`);
      if (p.type === 'mcq' && p.hints.slice(0, 3).some((h) => hintNamesOption(h.text_md, p.answer.option_ids))) issues.push(`${pat}.hints: names the correct option before the last rung`);
    }
    if (c) {
      const cat = `exercises.${c.id}`;
      checks.push(c);
      if (c.type !== 'free_recall') issues.push(`${cat}.type: the question from memory must be free_recall`);
      if (c.hints.length > 0) issues.push(`${cat}.hints: a question from memory has none`);
      checkRubric(cat, c.rubric, issues);
      checkAssets(`${cat}.assets`, c.assets, issues);
    }
  }
  const unused = out.exercises.filter((e) => !usedIds.includes(e.id)).map((e) => e.id);
  if (unused.length > 0) issues.push(`exercises: ${unused.join(', ')} are in no segment`);
  if (new Set(usedIds).size !== usedIds.length) issues.push('segments: an exercise is used twice');

  // Matched: what is compared must differ in the help given and in nothing else the checks can see.
  if (practice.length === 2) {
    if (practice[0]!.type !== practice[1]!.type) issues.push('exercises: the two practice problems must be of the same type');
    if (practice[0]!.difficulty !== practice[1]!.difficulty) issues.push('exercises: the two practice problems must have the same difficulty');
  }
  if (checks.length === 2 && checks[0]!.difficulty !== checks[1]!.difficulty) issues.push('exercises: the two questions from memory must have the same difficulty');
  // Two rubrics of different sizes are not graded alike: a longer one is harder to satisfy in full.
  if (checks.length === 2 && checks[0]!.rubric.length > 0 && checks[1]!.rubric.length > 0) {
    const points = (e: Exercise) => e.rubric.reduce((sum, row) => sum + row.points, 0);
    if (checks[0]!.rubric.length !== checks[1]!.rubric.length || points(checks[0]!) !== points(checks[1]!)) issues.push('exercises: the two questions from memory must have rubrics of the same size: the same number of criteria and the same points in all');
  }
  if (taught) checkTeach(out, design, recallOf, issues);
  const seconds = out.segments.reduce((sum, s) => sum + s.est_seconds, 0);
  if (seconds > PROBE_RULES.seconds) issues.push(`segments: est_seconds add up to ${Math.round(seconds)}; the whole check must fit in ${PROBE_RULES.seconds}`);
  return issues.slice(0, 25);
}

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The explanations of the two designs that have one. Code can check their form: the parts the design needs and no
 * others, each of a size that can be read in half a minute, the two alike in length, a real picture where a picture
 * was assigned, and no model answer copied into the explanation that comes before its question. Whether the two say
 * as much as each other, and whether a part leans on the other, is the reviewer's to judge.
 */
function checkTeach(out: ProbeOutput, design: ProbeDesignJson, recallOf: (Exercise | undefined)[], issues: string[]): void {
  const within = (at: string, text: string, [min, max]: readonly [number, number], what: string): void => {
    const n = text.trim().length;
    if (n < min || n > max) issues.push(`${at}: ${what} must be ${min} to ${max} characters long; this is ${n}`);
  };
  const lengths: number[] = [];
  for (const [i, arm] of design.arms.entries()) {
    const seg = out.segments[i];
    if (!seg) continue;
    const at = `segments.${i}.teach`;
    const teach = seg.teach;
    if (!teach) {
      issues.push(`${at}: a ${design.kind} arm needs its short explanation`);
      continue;
    }
    const assets = teach.assets ?? [];
    let shown: string;
    if (design.kind === 'sequencing_pair') {
      if (!teach.rule_md || !teach.example_md) {
        issues.push(`${at}: needs both rule_md and example_md; the app shows them in the order of the arm`);
        continue;
      }
      if (teach.content_md !== undefined || assets.length > 0) issues.push(`${at}: a sequencing_pair explanation is rule_md and example_md and nothing else`);
      within(`${at}.rule_md`, teach.rule_md, PROBE_RULES.teach.rule, 'the rule');
      within(`${at}.example_md`, teach.example_md, PROBE_RULES.teach.example, 'the example');
      lengths.push(teach.rule_md.trim().length + teach.example_md.trim().length);
      shown = `${teach.rule_md} ${teach.example_md}`;
    } else {
      if (!teach.content_md) {
        issues.push(`${at}: needs content_md`);
        continue;
      }
      if (teach.rule_md !== undefined || teach.example_md !== undefined) issues.push(`${at}: a format_pair explanation is content_md, with one picture on the arm shown as a picture, and nothing else`);
      if (arm.condition === 'visual') {
        // The same rule a lesson's visual explanation has, less the staff of music: a picture that is drawn.
        if (assets.length !== 1 || (assets[0]!.kind !== 'mermaid' && assets[0]!.kind !== 'svg')) issues.push(`${at}.assets: the arm shown as a picture needs exactly one mermaid or svg asset`);
        // A long caption would make it an explanation in words with a decoration beside it.
        within(`${at}.content_md`, teach.content_md, PROBE_RULES.teach.caption, 'the caption of the picture');
        checkAssets(at, assets, issues);
      } else {
        if (assets.length > 0) issues.push(`${at}.assets: the arm explained in words has none`);
        within(`${at}.content_md`, teach.content_md, PROBE_RULES.teach.text, 'the explanation in words');
      }
      shown = [teach.content_md, ...assets.flatMap((a) => [a.content, a.alt_text ?? ''])].join(' ');
    }
    // The explanation is read just before the question from memory. If it holds that question's answer, the answer
    // is copied, not recalled, and the grade says nothing about how the explanation was put.
    const recall = recallOf[i];
    if (recall?.type === 'free_recall') {
      const model = squash(recall.answer.model_answer_md);
      if (model.length >= 25 && squash(shown).includes(model)) issues.push(`${at}: holds the model answer of the question from memory that follows it, word for word; that question must ask for the idea in a case the explanation does not use`);
    }
  }
  if (lengths.length === 2) {
    const [shorter, longer] = [Math.min(...lengths), Math.max(...lengths)];
    if (longer > shorter * PROBE_RULES.teachRatio) issues.push(`segments: the two explanations must be about the same length; one is ${longer} characters and the other ${shorter}`);
  }
}

/** What is stored as the check's content: the lesson player's own shape, plus what only a check has. */
export type ProbeBody = LessonOutput & {
  probe: {
    intro_md: string;
    /** The practice problem of each arm, by `arm_id`. */
    practice: Record<string, string>;
    /** The question from memory of each arm, whose grade is that arm's result. */
    checks: Record<string, string>;
    /**
     * Only in the designs with an explanation: each arm's explanation as the engine wrote it, by `arm_id`. What the
     * learner is shown is the `resolve` segment made from it; this copy is for the review's corrections.
     */
    teach?: Record<string, ProbeTeach>;
  };
};

const practiceStep = (armId: string, exerciseId: string): string => `${armId}p.${exerciseId}`;
/** In a design with an explanation: the step that asks an arm's practice problem, the step that shows its explanation, and the closing note with the problem's working. */
export const coldStep = (armId: string): string => `${armId}q`;
export const teachStep = (armId: string): string => `${armId}t`;
const endStep = (armId: string): string => `${armId}e`;

/** The practice problems a design with an explanation may ask: one code can mark from the words that come back. */
type ColdProblem = Extract<Exercise, { type: 'mcq' | 'short_answer' }>;
const isCold = (e: { type: string } | undefined): e is ColdProblem => e?.type === 'mcq' || e?.type === 'short_answer';
/** The right answer to such a problem, in words. */
const coldKey = (e: ColdProblem): string => (e.type === 'mcq' ? (e.options.find((o) => e.answer.option_ids.includes(o.id))?.text_md ?? '') : e.answer.canonical);

/**
 * Was a first try at a practice problem right? The learner's choice comes back as the words of the option they
 * picked, or as what they typed. Words that are no option's are a wrong answer, never an error.
 */
export function coldAnswerRight(e: ColdProblem, text: string): boolean {
  if (e.type === 'short_answer') return gradeDeterministic(e, { type: 'short_answer', text }).correct;
  const picked = e.options.find((o) => o.text_md.trim() === text.trim());
  return picked !== undefined && e.answer.option_ids.includes(picked.id);
}

/**
 * An arm's explanation as the learner sees it. The order, or the form, is put on here by code from the design: the
 * engine writes the parts and has no say in which way around they go.
 */
export function explanationShown(design: ProbeDesignJson, armIndex: number, teach: ProbeTeach): { format: 'text' | 'visual'; content_md: string; assets: Asset[] } {
  const condition = design.arms[armIndex]?.condition;
  if (design.kind === 'sequencing_pair') {
    const parts = condition === 'example_first' ? [teach.example_md, teach.rule_md] : [teach.rule_md, teach.example_md];
    return { format: 'text', content_md: parts.map((p) => (p ?? '').trim()).join('\n\n'), assets: [] };
  }
  const content_md = (teach.content_md ?? '').trim();
  return condition === 'visual' ? { format: 'visual', content_md, assets: teach.assets ?? [] } : { format: 'text', content_md, assets: [] };
}

/**
 * A check as the lesson player takes it: per concept the practice problem and then the question from memory. There
 * is no reminder first: the problem is met cold, as a review is. The player already gives hints one at a time or the
 * worked solution after a miss, by the plan it is handed, so nothing about the help is in the content.
 */
export function probeAsLesson(out: ProbeOutput, design: ProbeDesignJson): ProbeBody {
  const segments: LessonOutput['segments'] = [];
  const practice: Record<string, string> = {};
  const checks: Record<string, string> = {};
  const taught = hasExplanation(design);
  const teach: Record<string, ProbeTeach> = {};
  // A design with an explanation is played in three stretches: both problems, then each explanation with its
  // question from memory, then how the problems work out.
  const cold: LessonOutput['segments'] = [];
  const closing: LessonOutput['segments'] = [];
  for (const [i, arm] of design.arms.entries()) {
    const seg = out.segments[i]!;
    const minutes = seg.est_seconds / 60;
    const [practiceId, checkId] = seg.exercise_ids as [string, string];
    practice[arm.arm_id] = practiceId;
    checks[arm.arm_id] = checkId;
    if (!taught) {
      segments.push(
        { node_id: arm.node_id, id: `${arm.arm_id}p`, est_minutes: minutes * 0.5, kind: 'practice', exercise_ids: [practiceId], ladder: null },
        { node_id: arm.node_id, id: `${arm.arm_id}v`, est_minutes: minutes * 0.5, kind: 'verify', exercise_ids: [checkId] },
      );
      continue;
    }
    teach[arm.arm_id] = seg.teach ?? {};
    const problem = out.exercises.find((e) => e.id === practiceId);
    if (!isCold(problem)) continue;
    // The problem is asked the way a lesson asks for a first try: one answer, and no word on whether it was right.
    // Both problems come before either explanation, so that whether the check counts (both were missed) is settled
    // before anything the toss decided is shown. The problem stays among the exercises, where the blind solver and
    // the reviewer check its key; no practice step shows it, so its key and its working stay on the server.
    cold.push({ node_id: arm.node_id, id: coldStep(arm.arm_id), est_minutes: minutes * 0.3, kind: 'predict', prompt_md: problem.prompt_md, response_kind: problem.type === 'mcq' ? 'choice' : 'free_text', choices: problem.type === 'mcq' ? problem.options.map((o) => o.text_md.trim()) : [] });
    // The explanation is one step of the lesson player's own: it has no other way of putting it, no memory hook and no widget.
    segments.push(
      { node_id: arm.node_id, id: teachStep(arm.arm_id), est_minutes: minutes * 0.3, kind: 'resolve', ...explanationShown(design, i, teach[arm.arm_id]!), tts_script: null, memory_hook_md: null, alt_explanations: [], sources: [] },
      { node_id: arm.node_id, id: `${arm.arm_id}v`, est_minutes: minutes * 0.4, kind: 'verify', exercise_ids: [checkId] },
    );
    // How the problem works out is shown last, when both answers from memory are in: shown any earlier it would be
    // a worked example in front of an explanation whose whole point may be that the rule comes first.
    closing.push({ node_id: arm.node_id, id: endStep(arm.arm_id), est_minutes: 0, kind: 'close', content_md: [`> ${problem.prompt_md.trim().replace(/\n/g, '\n> ')}`, `**${coldKey(problem).trim()}**`, problem.explanation_md.trim()].join('\n\n') });
  }
  if (taught) segments.splice(0, segments.length, ...cold, ...segments, ...closing);
  return {
    lesson_id: 'check',
    title: 'A quick check',
    segments,
    exercises: out.exercises,
    review_items: [],
    variant_templates: [],
    search_suggestions: [],
    safety_notes: [],
    uncertain_items: out.uncertain_items,
    warnings: out.warnings,
    probe: { intro_md: out.learner_intro_md, practice, checks, ...(taught ? { teach } : {}) },
  };
}

/** The model's own shape again, from what is stored: so the same checks can be run on a writing the reviewer has corrected. */
export function probeOutputOf(body: ProbeBody, design: ProbeDesignJson): ProbeOutput {
  return {
    learner_intro_md: body.probe.intro_md,
    segments: design.arms.map((arm) => ({
      ...arm,
      exercise_ids: [body.probe.practice[arm.arm_id] ?? '', body.probe.checks[arm.arm_id] ?? ''],
      est_seconds: Math.round(body.segments.filter((s) => s.id.startsWith(arm.arm_id)).reduce((sum, s) => sum + s.est_minutes, 0) * 60),
      ...(body.probe.teach ? { teach: body.probe.teach[arm.arm_id] ?? null } : {}),
    })),
    exercises: body.exercises as ProbeOutput['exercises'],
    uncertain_items: body.uncertain_items,
    warnings: body.warnings,
  };
}

/**
 * Were both kinds of help really met? Only when the first answer to each practice problem was wrong: the help comes
 * after a miss and at no other time. A check where either problem was got right at once, or the answer was asked
 * for before any try, compares nothing and is practice only.
 */
export function bothHelpsMet(body: ProbeBody, design: ProbeDesignJson, steps: Record<string, unknown>): boolean {
  return design.arms.every((arm) => {
    const state = steps[practiceStep(arm.arm_id, body.probe.practice[arm.arm_id] ?? '')] as { attempts?: { correct?: boolean | null; skipped?: boolean }[] } | undefined;
    const first = state?.attempts?.[0];
    return first !== undefined && first.correct === false && first.skipped !== true;
  });
}

/**
 * Did both explanations really have something to do? Only when the first try at each practice problem was wrong.
 * An explanation can only help with what the learner did not have: after a problem got right at once, the question
 * from memory measures what they already knew, and the way the explanation was put had nothing to act on. Such a
 * pair would be two results that say nothing, and they would still count toward the fifteen each way a verdict
 * needs, pushing it toward "no difference". "I have no idea" is a miss: it says plainly that the learner did not
 * have it.
 *
 * This is the whole rule, on purpose. Both problems are answered before either explanation is shown, so what is
 * counted is decided before the toss can have had any effect. Leaving a result out for something that happens
 * afterwards (how long an explanation was looked at, whether the learner stopped part way) would pick the pairs by
 * what the two ways of explaining did, and a comparison of what is left would no longer be the fair one the coin
 * set up. So nothing after the problems decides what counts: every explanation is held on screen for `readMs`
 * for everyone (`recapHoldMs`), and a check finished later counts like one finished at once.
 */
export function bothRecapsNeeded(body: ProbeBody, design: ProbeDesignJson, steps: Record<string, unknown>): boolean {
  if (!hasExplanation(design)) return false;
  return design.arms.every((arm) => {
    const state = steps[coldStep(arm.arm_id)] as { attempts?: { text?: string; noIdea?: boolean }[] } | undefined;
    const first = state?.attempts?.[0];
    const problem = body.exercises.find((e) => e.id === body.probe.practice[arm.arm_id]);
    if (first === undefined || !isCold(problem)) return false;
    return first.noIdea === true || !coldAnswerRight(problem, first.text ?? '');
  });
}

/** What a check keeps of a sitting: the lesson player's steps and, in the designs with an explanation, when each explanation was last put on screen. */
export interface ProbeState {
  steps?: Record<string, unknown>;
  /** By step id, by the server's own clock: the last time that explanation was sent to the page as the step to take. */
  shown?: Record<string, number>;
}

/**
 * How much longer an explanation must stay before the learner can carry on from it: `readMs` from when it was last
 * put on screen. One that was never recorded as shown is held for the whole of it. This is a floor on how long an
 * explanation was there, the same for everyone; it is not proof that it was read, and no result is left out by it.
 */
export function recapHoldMs(shownAt: number | undefined, now: number): number {
  return shownAt === undefined ? PROBE_RULES.readMs : Math.max(0, PROBE_RULES.readMs - (now - shownAt));
}

/**
 * Was the condition that makes a check's comparison fair really met? Each design has its own (`bothHelpsMet`,
 * `bothRecapsNeeded`). A check where it was not is practice only: nothing of it enters a teaching question.
 */
export function comparisonMet(body: ProbeBody, design: ProbeDesignJson, state: ProbeState): boolean {
  return hasExplanation(design) ? bothRecapsNeeded(body, design, state.steps ?? {}) : bothHelpsMet(body, design, state.steps ?? {});
}

/** A grade as the experiment counts it. Null for an answer that could not be graded: the pair is then not counted. */
export const outcomeOf = (grade: string): number | null => (grade === 'recalled' ? 1 : grade === 'partial' ? 0.5 : grade === 'ungradable' ? null : 0);
