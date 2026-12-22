// Pieces of task input that several tasks share: who the learner is and what they asked for.
import { eq, profiles, skills, teachabilityReports, desc } from '@pace/db';
import { adaptationViews } from '../profile/adaptations';
import { activeProfile, currentTraits } from '../profile/traits';
import type { DbLike } from '../tasks/types';

export type SkillRow = typeof skills.$inferSelect;
export type ReportRow = typeof teachabilityReports.$inferSelect;

export function getSkill(db: DbLike, skillId: string): SkillRow {
  const row = db.select().from(skills).where(eq(skills.id, skillId)).get();
  if (!row) throw new Error('That skill no longer exists.');
  return row;
}

/** The skill's revision, or -1 once it has been deleted, so a late result is rejected as stale. */
export function skillRevision(db: DbLike, skillId: string): number {
  return db.select({ revision: skills.revision }).from(skills).where(eq(skills.id, skillId)).get()?.revision ?? -1;
}

export function latestReport(db: DbLike, skillId: string): ReportRow | undefined {
  return db
    .select()
    .from(teachabilityReports)
    .where(eq(teachabilityReports.skillId, skillId))
    .orderBy(desc(teachabilityReports.createdAt), desc(teachabilityReports.id))
    .get();
}

export const weeklyMinutes = (skill: Pick<SkillRow, 'dailyMinutes' | 'daysPerWeek'>): number => skill.dailyMinutes * skill.daysPerWeek;

export interface LearnerContext {
  age_range: string;
  accommodations: string[];
  /** Empty until the learner has done part 1 of the assessment. Tasks must not guess traits. */
  playbook_directives: string[];
  /** Each trait's teaching value and how settled it is, as code has it. */
  traits: Record<string, { value: Record<string, unknown>; status: string }>;
  profile_status: 'not_assessed' | 'assessed';
}

export function learnerContext(db: DbLike, profileId: string | null): LearnerContext {
  const profile = profileId ? db.select().from(profiles).where(eq(profiles.id, profileId)).get() : undefined;
  const s = profile?.settings ?? {};
  const accommodations = [
    s.extendedTime ? 'extended_time' : null,
    s.dyslexiaFont ? 'dyslexia_friendly_font' : null,
    s.reducedMotion ? 'reduced_motion' : null,
    s.textScale && s.textScale > 1 ? 'larger_text' : null,
  ].filter((a): a is string => a !== null);
  const learned = activeProfile(db, profileId);
  if (!learned) return { age_range: profile?.ageRange ?? 'unknown', accommodations, playbook_directives: [], traits: {}, profile_status: 'not_assessed' };
  const { traits } = currentTraits(db, learned);
  return {
    age_range: profile?.ageRange ?? 'unknown',
    accommodations: [...new Set([...accommodations, ...learned.intake.accommodations])],
    // A change the learner applied comes first and outranks the playbook's own wording, which was written before it.
    playbook_directives: [
      ...adaptationViews(db, learned.profileId).filter((a) => a.status === 'applied').map((a) => `${a.title}. The learner chose this; it replaces any rule below that says otherwise.`),
      ...learned.playbook.directives.map((d) => d.text),
      ...learned.playbook.accommodation_notes,
    ],
    traits: Object.fromEntries(Object.entries(traits).map(([id, t]) => [id, { value: t.value, status: t.status }])),
    profile_status: 'assessed',
  };
}

/** What every course task is told about the skill. */
export function skillBrief(skill: SkillRow) {
  return {
    title: skill.title,
    domain: skill.domain,
    request_text: skill.requestText,
    goal: skill.goal,
    target_level: skill.targetLevel,
    deadline: skill.deadline,
    weekly_minutes: weeklyMinutes(skill),
    prior_experience: skill.priorExperience,
  };
}
