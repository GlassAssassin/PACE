// `course.map` (prompt 05), in its two modes. One task ID, two typed tasks: the outline first,
// then one level at a time, so no single output gets too large (DECISIONS §2.2).
import { and, asc, courseMaps, desc, eq, levels, nodes, skills, stamp, units, type CourseMapStatus, type Tx } from '@pace/db';
import { MASTERY_POLICIES, currentCapabilities, type Capabilities } from '../catalog';
import { planLessons } from '../lessons/plan';
import type { Grounding } from '../material/select';
import { levelGrounding, markPassagesUsed, materialRevision, outlineGrounding } from '../material/store';
import { sessionMinutesInEffect } from '../profile/sessionShapeStore';
import { planGapLessons } from '../placement/gapStore';
import { assumedId } from '../placement/gaps';
import { getSkill, latestReport, learnerContext, skillBrief, skillRevision, type ReportRow } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import { checkLevel, checkOutline, type LevelCheckContext } from './checks';
import { EXAM_MIN_COMPONENT, EXAM_MIN_OVERALL, levelOutput, outlineOutput, type LevelOutput, type OutlineOutput } from './schemas';

export type MapRow = typeof courseMaps.$inferSelect;
export type LevelRow = typeof levels.$inferSelect;
export type UnitRow = typeof units.$inferSelect;
export type NodeRow = typeof nodes.$inferSelect;

/** The newest map of a skill with one of these statuses. */
export function latestMap(db: DbLike, skillId: string, statuses: CourseMapStatus[]): MapRow | undefined {
  return db
    .select()
    .from(courseMaps)
    .where(eq(courseMaps.skillId, skillId))
    .orderBy(desc(courseMaps.version))
    .all()
    .find((m) => statuses.includes(m.status));
}

/** The map the learner is looking at: the approved one, or else the newest draft. */
export const currentMap = (db: DbLike, skillId: string): MapRow | undefined =>
  latestMap(db, skillId, ['approved']) ?? latestMap(db, skillId, ['draft']);

export function mapLevels(db: DbLike, mapId: string): LevelRow[] {
  return db.select().from(levels).where(eq(levels.mapId, mapId)).orderBy(asc(levels.order)).all();
}

/** What the architect is told about the teachability result. The tier is the one in effect. */
function teachabilityBrief(report: ReportRow) {
  const r = report.report;
  return {
    tier: report.tier,
    scope_limits: report.tierNotes,
    in_scope: r.in_scope,
    out_of_scope: r.out_of_scope,
    ceiling: r.ceiling,
    addons_used: r.addons_used,
    capability_gaps: r.capability_gaps,
    knowledge_kinds_expected: r.knowledge_kinds_expected,
    safety_notes: r.safety_notes,
  };
}

function teachableReport(db: DbLike, skillId: string): ReportRow {
  const report = latestReport(db, skillId);
  if (!report) throw new Error('The teachability check has not finished for this skill.');
  if (report.tier === 'not_suitable') throw new Error('This skill was declined, so it has no course.');
  return report;
}

export interface OutlineInput {
  mode: 'outline';
  skill: ReturnType<typeof skillBrief>;
  teachability: ReturnType<typeof teachabilityBrief>;
  learner: ReturnType<typeof learnerContext>;
  capabilities: Capabilities;
  self_assessment: null;
  mastery_policies: string[];
  user_feedback: string | null;
  /** The outline the feedback is about, when the learner asked for changes. */
  previous_outline: OutlineOutput | null;
  /** The learner's own material for this skill, when they added any: what it holds and as much of its text as fits. Null otherwise. */
  grounding: Grounding | null;
}

const feedbackOf = (params: Record<string, unknown> | undefined): string | null =>
  typeof params?.feedback === 'string' && params.feedback.trim() ? params.feedback.trim() : null;

export const courseOutlineTask: AiTask<OutlineInput, OutlineOutput> = {
  id: 'course.map',
  promptFile: '05_course_architect.md',
  tier: 'deep',
  schemaVersion: 1,
  // Material added or removed while the outline is being written makes the result stale: the course is planned from what is there now.
  getRevision: (db, ctx) => skillRevision(db, ctx.ref.id) + materialRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const skill = getSkill(db, ctx.ref.id);
    const feedback = feedbackOf(ctx.params);
    const previous = feedback ? latestMap(db, skill.id, ['draft']) : undefined;
    return {
      mode: 'outline',
      skill: skillBrief(skill),
      teachability: teachabilityBrief(teachableReport(db, skill.id)),
      learner: learnerContext(db, skill.profileId),
      capabilities: currentCapabilities(),
      self_assessment: null,
      mastery_policies: Object.keys(MASTERY_POLICIES),
      user_feedback: feedback,
      previous_outline: previous ? (previous.outline as OutlineOutput) : null,
      grounding: outlineGrounding(db, skill.id),
    };
  },
  outputSchema: outlineOutput,
  // Judged against what this call was given. (Material added or removed meanwhile makes the result stale at the commit.)
  postValidate: (db, ctx, out, input) => checkOutline(out, { material: (input ? input.grounding : outlineGrounding(db, ctx.ref.id)) !== null }),
  onResult(tx, ctx, given, meta) {
    const skill = getSkill(tx, ctx.ref.id);
    const grounding = outlineGrounding(tx, skill.id);
    // A unit says what it rests on only in a course planned from material. Without any, the mark means nothing and is not kept.
    const out: OutlineOutput = grounding ? given : { ...given, levels: given.levels.map((l) => ({ ...l, units: l.units.map(({ basis: _basis, ...u }) => u) })) };
    markPassagesUsed(tx, skill.id, grounding, meta.now);
    const versions = tx.select({ v: courseMaps.version }).from(courseMaps).where(eq(courseMaps.skillId, skill.id)).all();
    const version = Math.max(0, ...versions.map((r) => r.v)) + 1;
    tx.update(courseMaps)
      .set({ status: 'superseded', updatedAt: meta.now })
      .where(and(eq(courseMaps.skillId, skill.id), eq(courseMaps.status, 'draft')))
      .run();

    const map = stamp(meta.now);
    tx.insert(courseMaps)
      .values({
        ...map,
        skillId: skill.id,
        version,
        status: 'draft',
        title: out.title,
        outline: out,
        framework: out.framework,
        startLevelKey: out.start_level_id,
        ownerFeedback: feedbackOf(ctx.params),
        taskInstanceId: meta.instanceId,
      })
      .run();
    out.levels.forEach((l, order) => {
      const level = stamp(meta.now);
      tx.insert(levels)
        .values({
          ...level,
          mapId: map.id,
          skillId: skill.id,
          levelKey: l.id,
          order,
          name: l.name,
          frameworkEquivalent: l.framework_equivalent,
          canDo: l.can_do,
          estHours: l.est_hours,
          hoursBasis: l.hours_basis,
          inScopeNote: l.in_scope_note,
          mapState: 'outline',
        })
        .run();
      l.units.forEach((u, unitOrder) => {
        tx.insert(units)
          .values({
            ...stamp(meta.now),
            levelId: level.id,
            skillId: skill.id,
            unitKey: u.id,
            order: unitOrder,
            title: u.title,
            summary: u.summary,
            type: u.type,
            strands: u.strands,
          })
          .run();
      });
    });
    tx.update(skills).set({ status: 'review_map', updatedAt: meta.now }).where(eq(skills.id, skill.id)).run();
  },
};

interface LevelSetup {
  map: MapRow;
  level: LevelRow;
  unitRows: UnitRow[];
  earlierNodes: Pick<NodeRow, 'nodeKey' | 'title' | 'claim' | 'strand' | 'levelId'>[];
  unmappedEarlier: LevelRow[];
  levelKeyById: Map<string, string>;
  /** True for a level beneath the one the course started at: it is mapped only because a gap asked for it. */
  belowStart: boolean;
  /** What the levels above take for granted about this one. Only such a level, mapped late, has any. */
  assumedHere: { id: string; assumed_by_level: string; strand: string; statement: string }[];
  check: LevelCheckContext;
}

const nodeNumber = (key: string): number => Number(key.slice(1)) || 0;

/** Everything the level task needs to know about where a level sits in the course. */
function levelSetup(db: DbLike, skillId: string, levelKey: string): LevelSetup {
  const map = latestMap(db, skillId, ['approved']);
  if (!map) throw new Error('The course outline has not been approved yet.');
  const all = mapLevels(db, map.id);
  const level = all.find((l) => l.levelKey === levelKey);
  if (!level) throw new Error(`The course has no level "${levelKey}".`);
  const unitRows = db.select().from(units).where(eq(units.levelId, level.id)).orderBy(asc(units.order)).all();
  const allNodes = db
    .select({ nodeKey: nodes.nodeKey, title: nodes.title, claim: nodes.claim, strand: nodes.strand, levelId: nodes.levelId })
    .from(nodes)
    .where(eq(nodes.skillId, skillId))
    .all();
  const earlier = all.filter((l) => l.order < level.order);
  const mappedEarlierIds = new Set(earlier.filter((l) => l.mapState === 'mapped').map((l) => l.id));
  const earlierNodes = allNodes.filter((n) => mappedEarlierIds.has(n.levelId));
  const taken = allNodes.filter((n) => n.levelId !== level.id).map((n) => n.nodeKey);
  const unmappedEarlier = earlier.filter((l) => l.mapState === 'outline');
  const start = all.find((l) => l.levelKey === map.startLevelKey) ?? all[0];
  const assumedHere = all
    .filter((l) => l.order > level.order && l.mapState === 'mapped')
    .flatMap((l) => (l.assumedPrerequisites ?? []).map((a, index) => ({ a, id: assumedId(l.levelKey, index), by: l.levelKey })))
    .filter((x) => x.a.level_id === levelKey)
    .map((x) => ({ id: x.id, assumed_by_level: x.by, strand: x.a.strand, statement: x.a.description_md }));
  return {
    map,
    level,
    unitRows,
    earlierNodes,
    unmappedEarlier,
    levelKeyById: new Map(all.map((l) => [l.id, l.levelKey])),
    belowStart: !!start && level.order < start.order,
    assumedHere,
    check: {
      levelKey,
      units: unitRows.map((u) => ({ key: u.unitKey, type: u.type })),
      strandIds: map.outline.strands.map((s) => s.id),
      earlierNodeKeys: earlierNodes.map((n) => n.nodeKey),
      takenNodeKeys: taken,
      unmappedEarlierLevelKeys: unmappedEarlier.map((l) => l.levelKey),
      assumedHere: assumedHere.map((a) => a.id),
      nextNodeNumber: Math.max(0, ...taken.map(nodeNumber)) + 1,
      capabilities: currentCapabilities(),
    },
  };
}

export interface LevelInput {
  mode: 'level';
  skill: ReturnType<typeof skillBrief>;
  teachability: ReturnType<typeof teachabilityBrief>;
  learner: ReturnType<typeof learnerContext>;
  capabilities: Capabilities;
  outline: MapRow['outline'];
  level_id: string;
  earlier_nodes: { id: string; title: string; claim: string; strand: string; level_id: string }[];
  unmapped_earlier_levels: { level_id: string; name: string; can_do: string[]; unit_titles: string[] }[];
  /**
   * Only when this level is mapped after the levels above it: what those levels take for granted
   * about this one. The architect says which of the new nodes teach each (`covers_assumed`).
   */
  assumed_here?: { id: string; assumed_by_level: string; strand: string; statement: string }[];
  placement: null;
  next_node_number: number;
  mastery_policies: string[];
  user_feedback: null;
  /** The learner's own material, when they added any: the passages about this level's units. Null otherwise. */
  grounding: Grounding | null;
}

const levelKeyOf = (params: Record<string, unknown> | undefined): string => {
  if (typeof params?.levelKey !== 'string' || !params.levelKey) throw new Error('No level was named for this run.');
  return params.levelKey;
};

function unitTitles(db: DbLike, levelId: string): string[] {
  return db.select({ title: units.title }).from(units).where(eq(units.levelId, levelId)).orderBy(asc(units.order)).all().map((u) => u.title);
}

/** What a level is about, as questions to find its passages by: one for each unit, and one for what the level ends in. */
function levelQueries(s: LevelSetup): string[] {
  return [...s.unitRows.map((u) => `${u.title}. ${u.summary}`), `${s.level.name}. ${s.level.canDo.join(' ')}`];
}

export const courseLevelTask: AiTask<LevelInput, LevelOutput> = {
  id: 'course.map',
  promptFile: '05_course_architect.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => skillRevision(db, ctx.ref.id) + materialRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const skill = getSkill(db, ctx.ref.id);
    const s = levelSetup(db, skill.id, levelKeyOf(ctx.params));
    return {
      mode: 'level',
      skill: skillBrief(skill),
      teachability: teachabilityBrief(teachableReport(db, skill.id)),
      learner: learnerContext(db, skill.profileId),
      capabilities: s.check.capabilities,
      outline: s.map.outline,
      level_id: s.level.levelKey,
      earlier_nodes: s.earlierNodes.map((n) => ({
        id: n.nodeKey,
        title: n.title,
        claim: n.claim,
        strand: n.strand,
        level_id: s.levelKeyById.get(n.levelId) ?? '',
      })),
      unmapped_earlier_levels: s.unmappedEarlier.map((l) => ({
        level_id: l.levelKey,
        name: l.name,
        can_do: l.canDo,
        unit_titles: unitTitles(db, l.id),
      })),
      ...(s.assumedHere.length > 0 ? { assumed_here: s.assumedHere } : {}),
      placement: null,
      next_node_number: s.check.nextNodeNumber,
      mastery_policies: Object.keys(MASTERY_POLICIES),
      user_feedback: null,
      grounding: levelGrounding(db, skill.id, levelQueries(s)),
    };
  },
  outputSchema: levelOutput,
  postValidate: (db, ctx, out, input) => {
    const s = levelSetup(db, ctx.ref.id, levelKeyOf(ctx.params));
    // The passages this call was given, not the ones that would be chosen now.
    const material = input ? input.grounding : levelGrounding(db, ctx.ref.id, levelQueries(s));
    return checkLevel(out, material ? { ...s.check, sourceIds: material.passages.map((p) => p.source_id) } : s.check);
  },
  onResult(tx, ctx, out, meta) {
    const skill = getSkill(tx, ctx.ref.id);
    const s = levelSetup(tx, skill.id, levelKeyOf(ctx.params));
    // The same passages the planner was given: nothing about the material has changed since, or this result would be stale.
    const material = levelGrounding(tx, skill.id, levelQueries(s));
    writeLevel(tx, skill.id, s, out, meta.now, material !== null);
    markPassagesUsed(tx, skill.id, material, meta.now);
    if (s.belowStart) {
      // A level beneath the start is mapped because a unit's check found a gap in it (spec/09 §9.3, item 3). The learner
      // was placed above it, so none of it is planned; only the concepts the waiting gaps need get lessons.
      planGapLessons(tx, skill.id, meta.now);
      return;
    }
    // The level's concepts are grouped into lessons straight away; each lesson is written just in time.
    // A lesson fits one session (spec/09): the day's minutes for this skill, or the learner's session length if that is shorter.
    planLessons(tx, skill.id, s.level.id, Math.min(skill.dailyMinutes, sessionMinutesInEffect(tx, skill.profileId) ?? skill.dailyMinutes), meta.now);
    // The course can start as soon as its starting level has nodes.
    if (skill.status === 'mapping' && s.level.levelKey === s.map.startLevelKey) {
      tx.update(skills).set({ status: 'active', updatedAt: meta.now }).where(eq(skills.id, skill.id)).run();
    }
  },
};

function writeLevel(tx: Tx, skillId: string, s: LevelSetup, out: LevelOutput, now: number, fromMaterial: boolean): void {
  tx.delete(nodes).where(eq(nodes.levelId, s.level.id)).run();
  const unitId = new Map(s.unitRows.map((u) => [u.unitKey, u.id]));
  out.nodes.forEach((n, order) => {
    tx.insert(nodes)
      .values({
        ...stamp(now),
        skillId,
        levelId: s.level.id,
        unitId: unitId.get(n.unit_id)!,
        nodeKey: n.id,
        order,
        title: n.title,
        kind: n.kind,
        claim: n.claim,
        probe: n.probe,
        rubric: n.rubric,
        transferProbe: n.transfer_probe,
        transferItem: n.transfer_item ?? null,
        edges: n.edges,
        threshold: n.threshold,
        strand: n.strand,
        viz: n.viz,
        contrast: n.contrast,
        // Only procedures carry a practice block (DECISIONS §2.6).
        practice: n.kind === 'procedure' ? n.practice : null,
        masteryPolicy: MASTERY_POLICIES[n.mastery_policy]!,
        estMinutes: Math.round(n.est_minutes),
        exerciseTypes: n.exercise_types,
        toolsRequired: n.tools_required,
        misconceptionsAddressed: n.misconceptions_addressed,
        // What the node rests on is kept only in a course planned from material (the checks have made sure of every name).
        sources: fromMaterial ? (n.sources ?? []) : null,
        // Beneath the start, every concept is set aside as it is written: the learner was placed above this level.
        // A gap brings back the few it needs (`planGapLessons`).
        ...(s.belowStart ? { state: 'retired' as const, retired: { reason: 'below_start', at: now } } : { state: 'untouched' as const }),
      })
      .run();
  });
  tx.update(levels)
    .set({
      mapState: 'mapped',
      mappedAt: now,
      // A level beneath the start has no exam and no project: the learner is not taking the level, only what a gap needs of it.
      exam: s.belowStart
        ? null
        : {
            ...out.exam,
            // The model may raise the pass marks, never lower them.
            pass_policy: {
              min_overall: Math.max(EXAM_MIN_OVERALL, out.exam.pass_policy.min_overall),
              min_component: Math.max(EXAM_MIN_COMPONENT, out.exam.pass_policy.min_component),
            },
          },
      // The capstone covers the whole level; code fills in the list rather than trusting it.
      capstone: s.belowStart ? null : { ...out.capstone, node_ids: out.nodes.map((n) => n.id) },
      assumedPrerequisites: out.assumed_prerequisites,
      assumedCover: s.assumedHere.length > 0 ? (out.covers_assumed ?? []) : null,
      mapNotes: { uncertain_items: out.uncertain_items, warnings: out.warnings },
      updatedAt: now,
    })
    .where(eq(levels.id, s.level.id))
    .run();
}

/** The levels to detail next: the starting level and the one after it, if they aren't mapped yet. */
export function levelsToMap(db: DbLike, skillId: string): string[] {
  const map = latestMap(db, skillId, ['approved']);
  if (!map) return [];
  const all = mapLevels(db, map.id);
  const start = all.find((l) => l.levelKey === map.startLevelKey) ?? all[0];
  if (!start) return [];
  return all.filter((l) => l.order >= start.order && l.order <= start.order + 1 && l.mapState === 'outline').map((l) => l.levelKey);
}
