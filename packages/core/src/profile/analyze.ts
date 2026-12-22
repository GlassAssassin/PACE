// `profile.analyze` (prompt 01): a model words the summary and the playbook from what code has
// already worked out. It never sets a status, and it may not overrule what the learner said about
// themselves or invent a measurement that was not taken.
import { z } from 'zod';
import { desc, eq, experiments, learnerProfiles, profiles, traitNotes, type IntakeJson, type TraitJson } from '@pace/db';
import type { AiTask, DbLike } from '../tasks/types';
import { adaptationViews, teachingChoices } from './adaptations';
import { settle, type ExperimentReadout } from './experiments';
import { STATED_FORMATS as FORMATS, statedFormats } from './intake';
import { mismatchCandidates } from './mismatch';
import type { AssessmentMetrics } from './metrics';
import { currentTraits, DEFAULT_PRIMARY_FORMATS, PROFILE_DEFAULTS, sessionCap, TRAITS, type ProfileRow } from './traits';

const line = (max: number) => z.string().min(1).max(max);
const entry = <V extends z.ZodType>(value: V) =>
  z.object({
    value,
    plain_language: line(700),
    evidence_refs: z.array(line(120)).max(8),
    judgment_note: z.string().max(700),
    confounds: z.array(line(300)).max(8),
    needs_evidence: z.boolean(),
  });

export const profileAnalyzeOutput = z.object({
  traits: z.strictObject({
    working_memory: entry(z.object({ recommended_chunk_size: z.number().int().min(2).max(7) })),
    format_mix: entry(z.object({ primary: z.array(z.enum(FORMATS)).min(1).max(4), keep_for_engagement: z.array(z.enum(FORMATS)).max(4) })),
    feedback_style: entry(z.object({ style: z.enum(['hint_ladder', 'worked_solution', 'direct_correction']), tone: z.enum(['encouraging', 'neutral', 'blunt']) })),
    session_shape: entry(z.object({ session_minutes: z.number().int().min(5).max(60), break_every_minutes: z.number().int().min(5).max(60) })),
    motivation: entry(z.object({ drivers: z.array(line(200)).max(8), goal_orientation: z.enum(['mastery', 'performance', 'mixed']), momentum_lines: z.boolean() })),
    structure_preference: entry(z.object({ style: z.enum(['guided', 'balanced', 'exploratory']), big_picture_first: z.boolean() })),
  }),
  playbook: z.object({
    directives: z.array(z.object({ text: line(300), based_on: z.array(line(120)).min(1).max(6) })).min(5).max(12),
    accommodation_notes: z.array(line(300)).max(8),
  }),
  summary_for_learner_md: z.string().min(200).max(2600),
  mismatch_messages: z.array(z.object({ candidate_id: line(40), message_md: line(1200), teaching_implication: line(600) })).max(6),
  changes_from_previous: z.array(z.object({ trait_id: line(40), summary: line(600) })).max(12),
  warnings: z.array(line(800)).max(10),
});
export type ProfileAnalyzeOutput = z.infer<typeof profileAnalyzeOutput>;
type ModelTrait = keyof ProfileAnalyzeOutput['traits'];
export const MODEL_TRAITS: ModelTrait[] = ['working_memory', 'format_mix', 'feedback_style', 'session_shape', 'motivation', 'structure_preference'];

export interface ProfileAnalyzeInput {
  parts_completed: string[];
  intake: IntakeJson & { format_scores: Record<string, number>; stated_favorites: string[] };
  /** Null until the memory activities have been done. */
  metrics: unknown;
  /** `session_minutes_cap` is the longest session the learner's own answers allow. */
  defaults: Omit<typeof PROFILE_DEFAULTS, 'sequencing' | 'feedback_style'> & { sequencing: string; feedback_style: string; chunk_size_now: number; chunk_size_measured: boolean; session_minutes_cap: number; primary_formats: string[] };
  accommodations: string[];
  mismatch_candidates: { id: string; trait_id: string; stated: string; observed: string }[];
  /** Changes the learner has applied from their own results. They are in effect; the summary and playbook must agree with them. */
  applied_changes: string[];
  previous_profile: null;
  /** What the learner wrote under "That's not right". Evidence to weigh, never an instruction to change a measured value. */
  learner_notes: { trait_id: string; note: string }[];
  learner: { age_range: string; instruction_language: string };
}

export function getProfileVersion(db: DbLike, id: string): ProfileRow {
  const row = db.select().from(learnerProfiles).where(eq(learnerProfiles.id, id)).get();
  if (!row) throw new Error('That profile no longer exists.');
  return row;
}

export function profileAnalyzeInput(db: DbLike, row: ProfileRow): ProfileAnalyzeInput {
  const person = db.select().from(profiles).where(eq(profiles.id, row.profileId)).get();
  const stated = statedFormats(row.intake);
  const metrics = row.metrics as AssessmentMetrics | null;
  const measured = row.traits.working_memory.status === 'settled' || row.traits.working_memory.status === 'early_hint';
  const choices = teachingChoices(db, row.profileId);
  return {
    parts_completed: ['intake', ...(measured ? ['memory'] : []), ...(metrics?.pairs_cycle1.value != null ? ['pairs'] : []), ...(metrics?.pairs_delayed_later.value != null ? ['delayed'] : [])],
    intake: { ...row.intake, format_scores: stated.scores, stated_favorites: stated.favorites },
    metrics: row.metrics ?? null,
    defaults: {
      ...PROFILE_DEFAULTS,
      // An applied change outranks the starting value.
      sequencing: choices.sequencing,
      feedback_style: choices.feedback_condition,
      chunk_size_now: Number(row.traits.working_memory.value.recommended_chunk_size ?? PROFILE_DEFAULTS.chunk_size),
      chunk_size_measured: measured,
      session_minutes_cap: sessionCap(row.intake),
      primary_formats: choices.primary_format ? [choices.primary_format, ...DEFAULT_PRIMARY_FORMATS.filter((f) => f !== choices.primary_format)] : [...DEFAULT_PRIMARY_FORMATS],
    },
    accommodations: row.intake.accommodations,
    mismatch_candidates: mismatchCandidates(db, row).map(({ id, trait_id, stated, observed }) => ({ id, trait_id, stated, observed })),
    applied_changes: adaptationViews(db, row.profileId).filter((a) => a.status === 'applied').map((a) => a.title),
    previous_profile: null,
    learner_notes: db.select().from(traitNotes).where(eq(traitNotes.profileId, row.profileId)).orderBy(desc(traitNotes.createdAt)).limit(10).all().map((n) => ({ trait_id: n.traitId, note: n.note })),
    learner: { age_range: person?.ageRange ?? 'unknown', instruction_language: person?.instructionLanguage ?? 'English' },
  };
}

/**
 * What a summary is written with: which traits code has settled, and each experiment's verdict. When this
 * changes (a trait settles, or stops being settled), the summary is out of date (spec/07 §7.9).
 */
export function summaryBasis(db: DbLike, row: ProfileRow): string {
  const { traits } = currentTraits(db, row);
  const settled = TRAITS.filter((t) => traits[t.id].status === 'settled').map((t) => t.id).sort();
  const verdicts = db
    .select()
    .from(experiments)
    .where(eq(experiments.profileId, row.profileId))
    .all()
    .filter((e) => e.status === 'settled' && e.readout)
    .map((e) => `${e.experiment}=${settle(e.readout as ExperimentReadout).value}`)
    .sort();
  return `${settled.join(',')}|${verdicts.join(',')}`;
}

/**
 * True when a trait has settled, or a verdict has arrived, that the summary was not written with. A trait that
 * stops being settled is no reason to write it again: one that hovers at its threshold would cost a call each time.
 */
export function basisStale(stored: string, current: string): boolean {
  const [was = '', verdictsWas = ''] = stored.split('|');
  const [now = '', verdictsNow = ''] = current.split('|');
  const had = new Set(was.split(','));
  return verdictsWas !== verdictsNow || now.split(',').filter(Boolean).some((id) => !had.has(id));
}

/** What to record when a summary is written: everything it has ever been written with, and the verdicts now. */
export function mergeBasis(stored: string | null, current: string): string {
  const [was = ''] = (stored ?? '').split('|');
  const [now = '', verdicts = ''] = current.split('|');
  return `${[...new Set([...was.split(','), ...now.split(',')].filter(Boolean))].sort().join(',')}|${verdicts}`;
}

/**
 * A statement may rest on any part of the input, named by its key path. `traits.` is allowed as well: the model
 * may point at a trait it has just worded. Real runs cited `applied_changes`, `mismatch_candidates` and
 * `parts_completed`; refusing those cost a second call each time.
 */
const isRef = (ref: string, input: ProfileAnalyzeInput): boolean => ['traits', ...Object.keys(input)].some((key) => ref === key || ref.startsWith(`${key}.`) || ref.startsWith(`${key}[`));
const words = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** What the model may not decide: anything the learner told us, and any measure that was not taken. */
export function checkProfileAnalysis(out: ProfileAnalyzeOutput, input: ProfileAnalyzeInput): string[] {
  const issues: string[] = [];
  const t = out.traits;
  const said = input.intake;
  if (t.feedback_style.value.tone !== said.tone) issues.push(`traits.feedback_style.value.tone: the learner chose "${said.tone}"`);
  if (t.motivation.value.goal_orientation !== said.goal_orientation) issues.push(`traits.motivation.value.goal_orientation: the learner chose "${said.goal_orientation}"`);
  if (t.motivation.value.momentum_lines !== said.momentum_lines) issues.push(`traits.motivation.value.momentum_lines: the learner chose ${said.momentum_lines}`);
  if (t.structure_preference.value.style !== said.structure) issues.push(`traits.structure_preference.value.style: the learner chose "${said.structure}"`);
  if (t.structure_preference.value.big_picture_first !== said.big_picture_first) issues.push(`traits.structure_preference.value.big_picture_first: the learner chose ${said.big_picture_first}`);
  // Sessions end before the point the learner said they lose focus, and inside their day (and the Focus profile's limit).
  const cap = input.defaults.session_minutes_cap;
  if (t.session_shape.value.session_minutes > cap) issues.push(`traits.session_shape.value.session_minutes: at most ${cap}, from the learner's time, focus span and accommodations`);
  if (t.session_shape.value.break_every_minutes > cap) issues.push(`traits.session_shape.value.break_every_minutes: at most ${cap}, the learner's focus span`);
  // No experiment has run yet, so the safe defaults stand (spec/07 §7.2): hints one step at a time, and a mixed format.
  if (t.feedback_style.value.style !== input.defaults.feedback_style) issues.push(`traits.feedback_style.value.style: "${input.defaults.feedback_style}" until the learner's lessons show otherwise`);
  const primary = [...t.format_mix.value.primary].sort().join();
  if (primary !== [...input.defaults.primary_formats].sort().join()) issues.push(`traits.format_mix.value.primary: lead with the balanced mix (${input.defaults.primary_formats.join(', ')}); there is no measured format data yet`);
  if (!input.defaults.chunk_size_measured) {
    // Missing parts are not low performance (prompt 01, rule 3): the default stands until something is measured.
    if (t.working_memory.value.recommended_chunk_size !== input.defaults.chunk_size_now) issues.push(`traits.working_memory.value.recommended_chunk_size: nothing was measured yet; use the default, ${input.defaults.chunk_size_now}`);
    if (!t.working_memory.needs_evidence) issues.push('traits.working_memory.needs_evidence: must be true until the memory activities are done');
  } else if (Math.abs(t.working_memory.value.recommended_chunk_size - input.defaults.chunk_size_now) > 1) {
    // The model may weigh confounds, but it interprets the measures; it does not replace them.
    issues.push(`traits.working_memory.value.recommended_chunk_size: the measures give ${input.defaults.chunk_size_now}; stay within 1 of it`);
  }
  // On day 1 there is no measured format data, so a stated favorite is kept for enjoyment, not promoted.
  for (const f of t.format_mix.value.keep_for_engagement) if (!said.stated_favorites.includes(f)) issues.push(`traits.format_mix.value.keep_for_engagement: "${f}" is not one of the learner's stated favorites (${said.stated_favorites.join(', ') || 'none'})`);
  for (const [id, value] of Object.entries(t)) {
    for (const ref of value.evidence_refs) if (!isRef(ref, input)) issues.push(`traits.${id}.evidence_refs: "${ref}" is not a key path in the input`);
  }
  for (const [i, d] of out.playbook.directives.entries()) {
    for (const ref of d.based_on) if (!isRef(ref, input)) issues.push(`playbook.directives[${i}].based_on: "${ref}" is not a key path in the input`);
  }
  if (out.mismatch_messages.length !== input.mismatch_candidates.length) issues.push(`mismatch_messages: write one for each of the ${input.mismatch_candidates.length} mismatch candidates and no others`);
  for (const m of out.mismatch_messages) if (!input.mismatch_candidates.some((c) => c.id === m.candidate_id)) issues.push(`mismatch_messages: "${m.candidate_id}" is not the id of a mismatch candidate`);
  if (out.changes_from_previous.length > 0) issues.push('changes_from_previous: must be empty, there is no previous profile');
  const count = words(out.summary_for_learner_md);
  if (count < 120 || count > 220) issues.push(`summary_for_learner_md: ${count} words; write 120 to 200`);
  return issues.slice(0, 20);
}

export const profileAnalyzeTask: AiTask<ProfileAnalyzeInput, ProfileAnalyzeOutput> = {
  id: 'profile.analyze',
  promptFile: '01_profile_analyzer.md',
  tier: 'deep',
  schemaVersion: 1,
  // Wanted only while this version is still waiting for its summary.
  getRevision: (db, ctx) => (db.select({ status: learnerProfiles.status }).from(learnerProfiles).where(eq(learnerProfiles.id, ctx.ref.id)).get()?.status === 'analyzing' ? 0 : -1),
  buildInput: (db, ctx) => profileAnalyzeInput(db, getProfileVersion(db, ctx.ref.id)),
  outputSchema: profileAnalyzeOutput,
  postValidate: (db, ctx, out) => checkProfileAnalysis(out, profileAnalyzeInput(db, getProfileVersion(db, ctx.ref.id))),
  onResult(tx, ctx, out, meta) {
    const row = getProfileVersion(tx, ctx.ref.id);
    const traits = { ...row.traits };
    for (const id of MODEL_TRAITS) {
      const said = out.traits[id];
      // The model words these six; how settled each one is stays with code.
      traits[id] = { ...traits[id], value: said.value, plain_language: said.plain_language, evidence_refs: said.evidence_refs, needs_evidence: traits[id].status !== 'settled' } satisfies TraitJson;
    }
    // What the learner ticked stays exactly as ticked; the model's wording of it is kept beside it.
    traits.motivation = { ...traits.motivation, value: { ...out.traits.motivation.value, drivers: row.intake.drivers, in_words: out.traits.motivation.value.drivers } };
    tx.update(learnerProfiles)
      .set({ traits, playbook: out.playbook, summaryMd: out.summary_for_learner_md, mismatches: out.mismatch_messages, status: 'active', error: null, updatedAt: meta.now })
      .where(eq(learnerProfiles.id, row.id))
      .run();
    tx.update(profiles).set({ revision: (tx.select({ r: profiles.revision }).from(profiles).where(eq(profiles.id, row.profileId)).get()?.r ?? 0) + 1, updatedAt: meta.now }).where(eq(profiles.id, row.profileId)).run();
  },
};
