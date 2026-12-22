// `profile.explain` (prompt 03; spec/07 §7.8): a model words each suggested change in plain language.
// Code has already decided what is suggested, from what to what, and on what evidence; the model
// only explains it, from facts code wrote. Its words are checked before they are kept, and a
// suggestion is always shown with code's own wording until then, and for good if the check fails.
import { z } from 'zod';
import { adaptations, and, asc, eq, inArray, type AdaptationWording } from '@pace/db';
import type { AiTask, DbLike, TaskContext } from '../tasks/types';
import { changeEffect, changeTitle, wordingKey, type AdaptationRow } from './adaptations';
import { activeProfile } from './traits';
import { CERTAIN, matches, numberIssues, OTHERS, plain, PRESSURE, RATING, words } from './wordChecks';

export { wordingKey };

const line = (max: number) => z.string().trim().min(1).max(max);

export const profileExplainOutput = z.object({
  explanations: z
    .array(
      z.object({
        proposal_id: line(20),
        headline: line(120),
        what_changes_md: line(400),
        why_md: line(600),
        why_am_i_seeing_this: line(240),
        undo_note: line(200),
      }),
    )
    .max(3),
  // Read and dropped: an earlier version of the prompt asked for a lead-in, and nothing shows one.
  learner_note_md: z.string().max(400).default(''),
  warnings: z.array(line(800)).max(10).default([]),
});
export type ProfileExplainOutput = z.infer<typeof profileExplainOutput>;

const explainProposal = z.object({
  proposal_id: z.string(),
  trait_id: z.enum(['sequencing', 'feedback_style', 'format_mix', 'session_shape', 'retention']),
  field: z.enum(['sequencing', 'feedback_condition', 'primary_format', 'session_minutes', 'review_timing']),
  /** What is done now, and what is suggested, in the words the page uses. */
  from: z.string(),
  to: z.string(),
  verdict: z.object({
    kind: z.enum(['experiment', 'fit', 'behavior_rule']),
    label: z.enum(['suggestive', 'passed']),
    /** Sentences code wrote from what it measured, with the counts. The only numbers the model may use. */
    facts: z.array(z.string()),
    /** What kind of evidence this is, and how far it goes. */
    basis: z.string(),
  }),
});
export type ExplainProposal = z.infer<typeof explainProposal>;
export interface ProfileExplainInput {
  proposals: ExplainProposal[];
  learner: { tone: string };
}

/**
 * What one call is for, fixed when it is queued and kept with its job: the suggestions by id, each
 * with what it was written for, and exactly what the model is sent about them. A reply is checked
 * against this, never against the suggestions as they have become since.
 */
export const explainJobParams = z.object({
  rows: z.array(z.object({ id: z.string(), key: z.string() })).min(1).max(3),
  proposals: z.array(explainProposal).min(1).max(3),
});
export type ExplainJobParams = z.infer<typeof explainJobParams>;

const TRAIT: Record<AdaptationRow['field'], ExplainProposal['trait_id']> = {
  sequencing: 'sequencing',
  feedback_condition: 'feedback_style',
  primary_format: 'format_mix',
  session_minutes: 'session_shape',
  review_timing: 'retention',
};

const VERDICT: Record<AdaptationRow['basis']['kind'], Pick<ExplainProposal['verdict'], 'kind' | 'label' | 'basis'>> = {
  experiment: { kind: 'experiment', label: 'suggestive', basis: 'A comparison inside the learner’s own lessons, with ideas dealt to each way at random. An early result from a small number of ideas, not proof.' },
  session_shape: { kind: 'behavior_rule', label: 'suggestive', basis: 'A pattern in the learner’s own study sessions. It shows what happened late in sessions, not why.' },
  schedule_fit: { kind: 'fit', label: 'passed', basis: 'Review timing fitted to the learner’s own reviews and checked on reviews it had not seen. It did better on those; it is still an estimate.' },
};

/** The model's words for this suggestion, if it has written them for the suggestion as it stands. */
export function wordingOf(row: AdaptationRow): Extract<AdaptationWording, { state: 'written' }> | null {
  return row.wording?.state === 'written' && row.wording.for === wordingKey(row) ? row.wording : null;
}

/**
 * After this long, words that were asked for and never came are asked for again: the engine could
 * not be reached, or the job was cancelled. Only when no job for them is still queued, running or
 * waiting for a limit; the caller checks that.
 */
export const WRITING_GIVE_UP_MS = 3_600_000;

/** The checks read English. A learner taught in another language keeps the app's own wording, and no call is made. */
export const explainsIn = (instructionLanguage: string): boolean => /^english\b/i.test(instructionLanguage.trim());

/** Suggestions still waiting for the learner that have no words of the model's, and none on the way or refused. */
export function proposalsToWord(db: DbLike, profileId: string, now: number): AdaptationRow[] {
  return openProposals(db, profileId).filter((row) => {
    const w = row.wording;
    if (!w || w.for !== wordingKey(row)) return true;
    return w.state === 'writing' && now - w.at > WRITING_GIVE_UP_MS;
  });
}

const openProposals = (db: DbLike, profileId: string): AdaptationRow[] =>
  db.select().from(adaptations).where(and(eq(adaptations.profileId, profileId), eq(adaptations.status, 'proposed'))).orderBy(asc(adaptations.createdAt), asc(adaptations.id)).all();

/**
 * Marks the suggestions that need words as being written, and returns what the one job for them is
 * to carry; null when none needs any. Call it only when no such job is under way for this profile.
 */
export function markForWording(db: DbLike, profileId: string, now: number): ExplainJobParams | null {
  const rows = proposalsToWord(db, profileId, now).slice(0, 3);
  if (rows.length === 0) return null;
  for (const row of rows) db.update(adaptations).set({ wording: { state: 'writing', for: wordingKey(row), at: now } }).where(eq(adaptations.id, row.id)).run();
  return {
    rows: rows.map((row) => ({ id: row.id, key: wordingKey(row) })),
    proposals: rows.map((row, i) => {
      const to = changeTitle(row.field, row.toValue);
      const from = changeTitle(row.field, row.fromValue);
      return {
        proposal_id: `p${i + 1}`,
        trait_id: TRAIT[row.field],
        field: row.field,
        // A newer fit of the same kind replacing the one in use has the same name; say which is which.
        from: from === to ? `${from} (as worked out earlier)` : from,
        to,
        verdict: { ...VERDICT[row.basis.kind], facts: [row.basis.line, changeEffect(row.field)] },
      };
    }),
  };
}

/** The suggestions of a job that still wait for its words: still open, still marked for this job's wording, and unchanged since. */
export function awaitingWords(db: DbLike, rows: ExplainJobParams['rows']): AdaptationRow[] {
  const found = db.select().from(adaptations).where(inArray(adaptations.id, rows.map((r) => r.id))).all();
  return rows.flatMap((r) => {
    const row = found.find((f) => f.id === r.id);
    return row && row.status === 'proposed' && row.wording?.state === 'writing' && row.wording.for === r.key && wordingKey(row) === r.key ? [row] : [];
  });
}

/** The model's words were refused by the checks: code's wording stays for these, and they are not asked for again. */
export function refuseWording(db: DbLike, rows: ExplainJobParams['rows']): void {
  for (const row of awaitingWords(db, rows)) db.update(adaptations).set({ wording: { state: 'refused', for: wordingKey(row) } }).where(eq(adaptations.id, row.id)).run();
}

const jobOf = (ctx: TaskContext): ExplainJobParams => explainJobParams.parse(ctx.params);

const UNDO = /\b(?:undo|undone|undoing|reversible|reversed|revert(?:ed|ing)?|switch(?:ed)? (?:it |this )?back|chang(?:e|ed) (?:it |this )?back|turn(?:ed)? (?:it |this )?(?:back )?off|go(?:ing)? back to)\b/gi;
/** The same for "undo", read more narrowly: only a plain "cannot be undone", "not reversible", "no way to undo". */
const NOT_UNDONE = /(?:\bcannot|\bcan't|\bcan not|\bnot|\bnever|\bno way to|\bunable to|\bimpossible to)(?:\s+(?:be|easily|ever))?\s*$/i;

/**
 * What the model may not do with a suggestion: add to it, leave one out, use a number code did not
 * give it, press the learner, state an early result as certain, rate the learner or set them beside
 * other people. It goes by wording, in English, so it is a net and not a proof: the app's own line
 * of what it recorded is always shown with the model's words.
 */
export function checkExplanations(out: ProfileExplainOutput, input: ProfileExplainInput): string[] {
  const issues: string[] = [];
  if (out.explanations.length !== input.proposals.length) issues.push(`explanations: write exactly one for each of the ${input.proposals.length} proposals, in the order given`);
  out.explanations.forEach((e, i) => {
    const p = input.proposals[i];
    const at = `explanations[${i}]`;
    if (!p) return;
    if (e.proposal_id !== p.proposal_id) issues.push(`${at}.proposal_id: must be "${p.proposal_id}", copied from the input`);
    if (words(e.headline) > 8) issues.push(`${at}.headline: ${words(e.headline)} words; at most 8`);
    if (words(e.why_am_i_seeing_this) > 25) issues.push(`${at}.why_am_i_seeing_this: ${words(e.why_am_i_seeing_this)} words; at most 25`);
    // Each field is read apart from the next, so that nothing is found across two of them.
    const said = [e.headline, e.what_changes_md, e.why_md, e.why_am_i_seeing_this, e.undo_note].map(plain).join(' | ');
    const given = [p.from, p.to, ...p.verdict.facts].map(plain).join(' | ');
    for (const issue of numberIssues(said, given, 'verdict.facts')) issues.push(`${at}: ${issue}`);
    const pressure = matches(PRESSURE, said).plain[0];
    if (pressure) issues.push(`${at}: "${pressure}" presses the learner; say what would change and leave the choice to them`);
    const certain = matches(CERTAIN, said).plain[0];
    if (certain) issues.push(`${at}: "${certain}" states the result as certain; it is ${p.verdict.label === 'passed' ? 'an estimate' : 'an early result'}, so use hedged words`);
    const rating = said.match(RATING)?.[0];
    if (rating) issues.push(`${at}: "${rating}" rates the learner; explain what would change in their lessons, not how they did`);
    const others = said.match(OTHERS)?.[0];
    if (others) issues.push(`${at}: "${others}" sets the learner beside other people; speak only of their own lessons and results`);
    const undo = matches(UNDO, plain(e.undo_note), NOT_UNDONE);
    if (undo.negated.length > 0) issues.push(`${at}.undo_note: it says the change cannot be undone; every change here can be`);
    else if (undo.plain.length === 0) issues.push(`${at}.undo_note: must say that the change can be undone`);
  });
  return issues.slice(0, 20);
}

export const profileExplainTask: AiTask<ProfileExplainInput, ProfileExplainOutput> = {
  id: 'profile.explain',
  promptFile: '03_profile_refiner.md',
  tier: 'standard',
  schemaVersion: 1,
  // What the call is about is fixed in its job, so no reply is ever "stale"; `onResult` leaves out a suggestion that has changed.
  getRevision: () => 0,
  buildInput: (db, ctx) => ({
    proposals: jobOf(ctx).proposals,
    // Nothing else about the learner is needed to explain a suggestion.
    learner: { tone: activeProfile(db, ctx.ref.id)?.intake.tone ?? 'neutral' },
  }),
  outputSchema: profileExplainOutput,
  // Against what was sent. The suggestions may have been answered or replaced while the model wrote. When every one of
  // them has been, nothing is waiting for these words: the reply is not checked, so no repair call is made for it, and
  // `onResult` stores none of it. (A reply that cannot be read at all is still repaired by the runner before this.)
  postValidate: (db, ctx, out) => (awaitingWords(db, jobOf(ctx).rows).length === 0 ? [] : checkExplanations(out, { proposals: jobOf(ctx).proposals, learner: { tone: 'neutral' } })),
  onResult(tx, ctx, out) {
    const { rows } = jobOf(ctx);
    // A reply let through unchecked, because nobody was waiting for it, is never stored: not even if one of its
    // suggestions were to be waiting again by now.
    if (checkExplanations(out, { proposals: jobOf(ctx).proposals, learner: { tone: 'neutral' } }).length > 0) return;
    const waiting = new Set(awaitingWords(tx, rows).map((row) => row.id));
    out.explanations.forEach((e, i) => {
      const row = rows[i];
      // Answered, taken back or changed since it was asked about: its words are dropped.
      if (!row || !waiting.has(row.id)) return;
      const wording: AdaptationWording = { state: 'written', for: row.key, headline: e.headline, what_changes_md: e.what_changes_md, why_md: e.why_md, why_seeing: e.why_am_i_seeing_this, undo_note: e.undo_note };
      tx.update(adaptations).set({ wording }).where(eq(adaptations.id, row.id)).run();
    });
  },
};
