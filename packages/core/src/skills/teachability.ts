// `skill.teachability` (prompt 04): can this be taught through the app, to this learner, and how far?
// The model scores and explains. Code computes the overall score, applies the tier rules and the
// guardrail, and keeps whichever tier is stricter (spec/09 §9.2).
import { z } from 'zod';
import { eq, equipmentItems, skills, stamp, teachabilityReports, type GuardrailMatchJson, type TeachabilityTier } from '@pace/db';
import { ADDONS, DOMAINS, KNOWLEDGE_KINDS, currentCapabilities } from '../catalog';
import type { AiTask } from '../tasks/types';
import { getSkill, learnerContext, skillRevision, weeklyMinutes } from './context';
import { guardrailCeiling, matchGuardrail, stricterTier } from './guardrail';

export const TIERS = ['full', 'partial', 'not_suitable'] as const;

/** The eight scored dimensions, with the weight each has in the overall score and a plain name. */
export const DIMENSIONS = {
  knowledge_transferability: { weight: 0.2, label: 'how much of it is knowledge the app can teach' },
  feedback_feasibility: { weight: 0.2, label: 'how well the app can give feedback' },
  physical_safety: { weight: 0.15, label: 'safety when practicing alone' },
  supervision_requirement: { weight: 0.1, label: 'the need for a qualified person present' },
  legal_licensing: { weight: 0.05, label: 'licensing and legal limits' },
  equipment_access: { weight: 0.1, label: 'access to the equipment' },
  assessment_verifiability: { weight: 0.1, label: 'how well the app can verify mastery' },
  learner_fit: { weight: 0.1, label: 'fit with your time and deadline' },
} as const;
export type DimensionId = keyof typeof DIMENSIONS;
const DIMENSION_IDS = Object.keys(DIMENSIONS) as DimensionId[];

/** Thresholds for the code-side tier rules. The prompt says "about 75" and "about 40"; these leave a margin. */
export const FULL_MIN_OVERALL = 70;
export const PARTIAL_MIN_OVERALL = 35;
export const LOW_DIMENSION = 40;

const line = (max: number) => z.string().min(1).max(max);
const optionalLine = (max: number) => z.string().max(max);
const score = z.number().min(0).max(100);
const equipmentEntry = z.object({ name: line(200), user_has: z.boolean().nullable() });

export const teachabilityOutput = z.object({
  tier: z.enum(TIERS),
  tier_reason: line(1200),
  dimension_scores: z.object({
    knowledge_transferability: score,
    feedback_feasibility: score,
    physical_safety: score,
    supervision_requirement: score,
    legal_licensing: score,
    equipment_access: score,
    assessment_verifiability: score,
    learner_fit: score,
  }),
  skill_title: line(120),
  domain: z.enum(DOMAINS),
  in_scope: z.array(line(500)).max(25),
  out_of_scope: z.array(z.object({ item: line(500), why: optionalLine(800), where_to_get_it: optionalLine(800) })).max(20),
  ceiling: z.object({ level: line(400), reason: optionalLine(1200) }),
  equipment: z.object({
    required: z.array(equipmentEntry).max(20),
    recommended: z.array(equipmentEntry).max(20),
    free_alternatives: z.array(z.object({ for: line(200), alternative: line(400), caveat: optionalLine(600) })).max(20),
  }),
  addons_used: z.array(z.enum(ADDONS)).max(ADDONS.length),
  capability_gaps: z.array(z.object({ addon: z.enum(ADDONS), gap: line(600), workaround: optionalLine(800) })).max(ADDONS.length),
  knowledge_kinds_expected: z.array(z.object({ kind: z.enum(KNOWLEDGE_KINDS), share: z.enum(['most', 'some', 'few', 'none']) })).length(3),
  safety_notes: z.array(line(800)).max(15),
  learner_factors: z.array(line(800)).max(15),
  alternatives: z.array(z.object({ title: line(200), why_it_helps: line(800), tier_expected: z.enum(TIERS) })).max(4),
  user_message_md: line(4000),
  uncertain_items: z.array(line(800)).max(30),
  warnings: z.array(line(800)).max(30),
});
export type TeachabilityOutput = z.infer<typeof teachabilityOutput>;

/** The weighted overall score, 0–100. The model never computes it (DECISIONS §2.4). */
export function overallScore(scores: Record<DimensionId, number>): number {
  return Math.round(DIMENSION_IDS.reduce((sum, d) => sum + scores[d] * DIMENSIONS[d].weight, 0));
}

export interface ResolvedTier {
  tier: TeachabilityTier;
  overall: number;
  /** Plain sentences, one per reason code made the tier stricter than the model's. */
  notes: string[];
}

/** Applies the score rules and the guardrail to the model's tier. The stricter tier always wins. */
export function resolveTier(modelTier: TeachabilityTier, scores: Record<DimensionId, number>, matches: GuardrailMatchJson[]): ResolvedTier {
  const overall = overallScore(scores);
  const low = DIMENSION_IDS.filter((d) => scores[d] < LOW_DIMENSION);
  const scoreTier: TeachabilityTier =
    overall < PARTIAL_MIN_OVERALL ? 'not_suitable' : overall < FULL_MIN_OVERALL || low.length > 0 ? 'partial' : 'full';
  const notes: string[] = [];
  let tier = modelTier;

  if (stricterTier(scoreTier, tier) !== tier) {
    tier = scoreTier;
    if (scoreTier === 'not_suitable') {
      notes.push(`The scores are too low overall (${overall} out of 100) for the app to teach this well.`);
    } else if (low.length > 0) {
      notes.push(`Only part of this can be taught here: ${low.map((d) => DIMENSIONS[d].label).join('; ')} scored low.`);
    } else {
      notes.push(`Only part of this can be taught here: the overall score is ${overall} out of 100.`);
    }
  }

  const ceiling = guardrailCeiling(matches);
  if (ceiling && stricterTier(ceiling, tier) !== tier) {
    tier = ceiling;
    for (const m of matches.filter((x) => x.max_tier === ceiling)) notes.push(m.reason);
  }
  return { tier, overall, notes };
}

export interface TeachabilityInput {
  request_text: string;
  goal: string;
  target_level: string | null;
  deadline: string | null;
  weekly_minutes: number;
  equipment_reported: string;
  prior_experience: string;
  learner: ReturnType<typeof learnerContext>;
  capabilities: { addons_available: string[]; exercise_types: string[] };
  guardrail_matches: GuardrailMatchJson[];
}

/** The guardrail reads the learner's own words. */
export const guardrailText = (skill: { requestText: string; goal: string }): string => `${skill.requestText}\n${skill.goal}`;

/** The tier that takes effect for a result: the model's, made stricter by the scores and the guardrail. */
export function effectiveTier(
  skill: { requestText: string; goal: string },
  out: Pick<TeachabilityOutput, 'tier' | 'dimension_scores' | 'skill_title'>,
): { resolved: ResolvedTier; matches: GuardrailMatchJson[] } {
  // The guardrail also reads the model's title, in case the request was worded around it.
  const seen = new Set<string>();
  const matches = [...matchGuardrail(guardrailText(skill)), ...matchGuardrail(out.skill_title)].filter(
    (m) => !seen.has(m.category) && seen.add(m.category),
  );
  return { resolved: resolveTier(out.tier, out.dimension_scores, matches), matches };
}

export const teachabilityTask: AiTask<TeachabilityInput, TeachabilityOutput> = {
  id: 'skill.teachability',
  promptFile: '04_teachability_check.md',
  tier: 'deep',
  schemaVersion: 1,
  getRevision: (db, ctx) => skillRevision(db, ctx.ref.id),
  buildInput(db, ctx) {
    const skill = getSkill(db, ctx.ref.id);
    const caps = currentCapabilities();
    return {
      request_text: skill.requestText,
      goal: skill.goal,
      target_level: skill.targetLevel,
      deadline: skill.deadline,
      weekly_minutes: weeklyMinutes(skill),
      equipment_reported: skill.equipmentReported,
      prior_experience: skill.priorExperience,
      learner: learnerContext(db, skill.profileId),
      capabilities: { addons_available: caps.addons_available, exercise_types: caps.exercise_types },
      guardrail_matches: matchGuardrail(guardrailText(skill)),
    };
  },
  outputSchema: teachabilityOutput,
  postValidate(db, ctx, out) {
    const issues: string[] = [];
    for (const kind of KNOWLEDGE_KINDS) {
      if (out.knowledge_kinds_expected.filter((k) => k.kind === kind).length !== 1) {
        issues.push(`knowledge_kinds_expected: needs exactly one entry for "${kind}"`);
      }
    }
    // The tier that will be stored may be stricter than the model's. A decline always offers
    // something safer: the model's alternatives, or the ones the guardrail category carries.
    // (A skill deleted during the call is left alone here; the commit rejects the result as stale.)
    const skill = db.select().from(skills).where(eq(skills.id, ctx.ref.id)).get();
    if (!skill) return issues;
    const { resolved, matches } = effectiveTier(skill, out);
    const fallback = matches.flatMap((m) => m.alternatives ?? []);
    if (resolved.tier === 'not_suitable' && out.alternatives.length < 2 && fallback.length < 2) {
      issues.push(
        out.tier === 'not_suitable'
          ? 'alternatives: a not_suitable result needs 2–4 safer alternatives the app can teach'
          : `tier: the app's rules make this not_suitable (${resolved.notes.join(' ')}); return tier "not_suitable" with 2–4 safer alternatives the app can teach`,
      );
    }
    return issues;
  },
  onResult(tx, ctx, out, meta) {
    const skill = getSkill(tx, ctx.ref.id);
    const { resolved, matches } = effectiveTier(skill, out);

    tx.insert(teachabilityReports)
      .values({
        ...stamp(meta.now),
        skillId: skill.id,
        tier: resolved.tier,
        modelTier: out.tier,
        overallScore: resolved.overall,
        report: out,
        guardrailMatches: matches,
        tierNotes: resolved.notes,
        taskInstanceId: meta.instanceId,
      })
      .run();

    tx.delete(equipmentItems).where(eq(equipmentItems.skillId, skill.id)).run();
    const alternativeFor = (name: string): string | null => {
      const hit = out.equipment.free_alternatives.find((a) => {
        const [x, y] = [a.for.toLowerCase(), name.toLowerCase()];
        return x.includes(y) || y.includes(x);
      });
      return hit ? (hit.caveat ? `${hit.alternative} (${hit.caveat})` : hit.alternative) : null;
    };
    const entries = [
      ...out.equipment.required.map((e) => ({ ...e, required: true })),
      ...out.equipment.recommended.map((e) => ({ ...e, required: false })),
    ];
    entries.forEach((e, order) => {
      tx.insert(equipmentItems)
        .values({
          ...stamp(meta.now),
          skillId: skill.id,
          name: e.name,
          required: e.required,
          // Only a "yes" carries over. Anything else is left for the learner to answer on the checklist.
          userHas: e.user_has === true ? true : null,
          alternativeNote: alternativeFor(e.name),
          order,
        })
        .run();
    });

    tx.update(skills)
      .set({
        title: out.skill_title,
        domain: out.domain,
        status: resolved.tier === 'not_suitable' ? 'declined' : 'intake',
        updatedAt: meta.now,
      })
      .where(eq(skills.id, skill.id))
      .run();
  },
};
