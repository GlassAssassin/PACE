// The AI tasks of placement (spec/09 §9.4): write one question per outline cell (prompt 06),
// have a second, blind call answer them so a wrong key is caught (prompt 11, solve mode), and
// explain the result code worked out (prompt 07). The walk itself is code (`walk.ts`).
import { and, asc, attempts, contentVersions, courseMaps, eq, inArray, placementSessions, receipts, type CourseOutlineJson, type PlacementResultJson, type Tx } from '@pace/db';
import { DEVICE_KEY, readDevice } from '../audio/devices';
import type { AudioType } from '../audio/schema';
import { bestDiff, wholePhraseHeard } from '../audio/speech';
import { currentCapabilities } from '../catalog';
import { checkSolveOutput, compareKeys, lessonSolveItems, verifyOutput, type KeyComparison, type SolveItem, type VerifyOutput } from '../content/verify';
import { productionText } from '../grading/receipts';
import { strokeCatalogFor, type StrokeCatalogEntry } from '../handwriting/checks';
import type { LessonOutput } from '../lessons/schema';
import { judgeMarks } from '../media/marks';
import { CANVAS_WIDTH, type Stroke } from '../media/strokes';
import { getSkill, latestReport, learnerContext, skillRevision, type LearnerContext } from '../skills/context';
import type { AiTask, DbLike } from '../tasks/types';
import {
  checkPlacementItems,
  checkPlacementSummary,
  doingOf,
  outlineCells,
  PLACEMENT_TYPES,
  placementItemsOutput,
  placementSummaryOutput,
  type PlacementBody,
  type PlacementCell,
  type PlacementItem,
  type PlacementItemsOutput,
  type PlacementSummaryOutput,
} from './items';
import { courseSoundTypes, NO_OFFER, placementOffer, placementOfferSchema, type PlacementOffer } from './sound';

export type PlacementRow = typeof placementSessions.$inferSelect;

export function getPlacement(db: DbLike, id: string): PlacementRow {
  const row = db.select().from(placementSessions).where(eq(placementSessions.id, id)).get();
  if (!row) throw new Error('That placement no longer exists.');
  return row;
}

export function placementOutline(db: DbLike, session: PlacementRow): CourseOutlineJson {
  const map = db.select().from(courseMaps).where(eq(courseMaps.id, session.mapId)).get();
  if (!map) throw new Error('The course outline for this placement no longer exists.');
  return map.outline;
}

/** A question with the content version it was published in. */
export type PublishedPlacementItem = PlacementItem & { versionId: string };

/**
 * The questions a placement may ask so far. They are written in batches, each its own content
 * version, and a batch counts only once its keys have passed the blind solve.
 */
export function placementItems(db: DbLike, session: PlacementRow): PublishedPlacementItem[] {
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.ownerId, session.id), eq(contentVersions.kind, 'placement'), eq(contentVersions.status, 'published')))
    .orderBy(asc(contentVersions.version))
    .all()
    .flatMap((version) => (version.body as PlacementBody).items.map((item) => ({ ...item, versionId: version.id })));
}

/** Every cell a batch has been written for, whether or not its keys are checked yet. */
export function placementTargetsWritten(db: DbLike, session: PlacementRow): string[] {
  return db
    .select()
    .from(contentVersions)
    .where(and(eq(contentVersions.ownerId, session.id), eq(contentVersions.kind, 'placement')))
    .all()
    .flatMap((version) => [...(version.body as PlacementBody).items.map((i) => i.target_id), ...((version.checks as { targets?: string[] } | null)?.targets ?? [])]);
}

/** The questions of a placement, or none before they are written. */
export function placementBody(db: DbLike, session: PlacementRow): PlacementBody {
  return { items: placementItems(db, session) };
}

/** A late result is dropped once the placement has moved on, or its skill has changed or gone. */
const revisionWhile = (db: DbLike, id: string, ...statuses: PlacementRow['status'][]): number => {
  const session = db.select().from(placementSessions).where(eq(placementSessions.id, id)).get();
  return session && statuses.includes(session.status) ? skillRevision(db, session.skillId) : -1;
};

const cellIdsOf = (params: Record<string, unknown> | undefined): string[] => (Array.isArray(params?.cellIds) ? (params.cellIds as unknown[]).filter((x): x is string => typeof x === 'string') : []);

/** What this placement may ask by doing, as it was worked out when the questions were ordered. Anything unreadable means typed questions only. */
export function offerOf(params: Record<string, unknown> | undefined): PlacementOffer {
  const parsed = placementOfferSchema.safeParse(params?.offer);
  return parsed.success ? parsed.data : NO_OFFER;
}

const addonsUsed = (db: DbLike, skillId: string): string[] => latestReport(db, skillId)?.report.addons_used ?? [];

/** The sound forms this skill's course could be asked in, whatever the device: the build runs them and the course uses their add-on. */
export function placementSoundTypes(db: DbLike, skillId: string): AudioType[] {
  return courseSoundTypes(currentCapabilities().exercise_types, addonsUsed(db, skillId));
}

/**
 * What a placement for this skill may ask by doing, on the device the learner is using now. With
 * no device named, or one that never reported in, no sound form is offered.
 */
export function placementOfferFor(db: DbLike, skillId: string, deviceKey: string | null | undefined): PlacementOffer {
  const device = deviceKey && DEVICE_KEY.test(deviceKey) ? readDevice(db, deviceKey) : null;
  return placementOffer({ buildTypes: currentCapabilities().exercise_types, addonsUsed: addonsUsed(db, skillId), device });
}

/** What the model is told about the forms it may use beside a typed question. */
export interface DoingCatalog {
  /** The only types a `doing` exercise may have in this placement. */
  types: readonly string[];
  /** What the learner's device can recognize and speak right now. */
  device: { speech_to_text_languages: string[]; online_speech_to_text_allowed: boolean; voice_languages: string[] };
  /** Only when a character to write is among `types`: the type's fields and rules, and the scripts whose stroke data is installed. */
  stroke_catalog?: StrokeCatalogEntry[];
}

/**
 * What the model is asked to write a question for: a cell of the outline (stage A), one mapped
 * concept (a unit's quick check), or a statement about an earlier level that a level takes for
 * granted (a unit's quick check; `statement` holds it, and the rest describes that earlier level).
 */
export interface TargetInput {
  target_id: string;
  kind: 'cell' | 'node' | 'assumed';
  level_id: string;
  strand: string;
  title: string;
  can_do: string[];
  unit_titles: string[];
  node_kind: string | null;
  claim: string | null;
  probe: string | null;
  rubric: unknown[] | null;
  /** Only for an `assumed` target: what the learner is taken to be able to do already. */
  statement?: string;
}

const targetOf = (cell: PlacementCell): TargetInput => ({
  target_id: cell.cellId,
  kind: 'cell',
  level_id: cell.levelKey,
  strand: cell.strand,
  title: `${cell.strandLabel} at ${cell.levelName}`,
  can_do: cell.canDo,
  unit_titles: cell.unitTitles,
  node_kind: null,
  claim: null,
  probe: null,
  rubric: null,
});

export interface PlacementItemsInput {
  skill: { title: string; domain: string | null; framework: CourseOutlineJson['framework']; strands: CourseOutlineJson['strands'] };
  targets: TargetInput[];
  items_per_target: 1;
  exercise_catalog: { exercise_types: readonly string[]; expression_language: unknown };
  /** The forms a question may also be asked in by doing it (prompt 06, rule 10). Null when there are none: every question is then typed. */
  doing_catalog: DoingCatalog | null;
  learner: LearnerContext;
  grounding: null;
}

/**
 * Writes one question for each cell named in `params.cellIds`. The job that calls it gathers the
 * batches and stores them together, so this task stores nothing itself.
 */
export const placementItemsTask: AiTask<PlacementItemsInput, PlacementItemsOutput> = {
  id: 'placement.items',
  promptFile: '06_placement_items.md',
  tier: 'standard',
  schemaVersion: 1,
  // Later batches are written while the walk is already under way.
  getRevision: (db, ctx) => revisionWhile(db, ctx.ref.id, 'preparing', 'walking'),
  buildInput(db, ctx) {
    const session = getPlacement(db, ctx.ref.id);
    const skill = getSkill(db, session.skillId);
    const outline = placementOutline(db, session);
    const wanted = cellIdsOf(ctx.params);
    const offer = offerOf(ctx.params);
    return {
      skill: { title: skill.title, domain: skill.domain, framework: outline.framework, strands: outline.strands },
      targets: outlineCells(outline).filter((c) => wanted.includes(c.cellId)).map(targetOf),
      items_per_target: 1,
      exercise_catalog: { exercise_types: PLACEMENT_TYPES, expression_language: currentCapabilities().expression_language },
      doing_catalog:
        offer.types.length > 0
          ? {
              types: offer.types,
              device: { speech_to_text_languages: offer.speech_languages, online_speech_to_text_allowed: offer.online_speech, voice_languages: offer.voice_languages },
              ...(offer.types.includes('handwriting_stroke') ? { stroke_catalog: strokeCatalogFor('placement', offer.types) } : {}),
            }
          : null,
      learner: learnerContext(db, session.profileId),
      grounding: null,
    };
  },
  outputSchema: placementItemsOutput,
  postValidate: (_db, ctx, out) => checkPlacementItems(out, cellIdsOf(ctx.params), offerOf(ctx.params)),
  onResult: () => {},
};

/** The typed questions in the shape the lesson's key check reads. */
const typedOnly = (body: PlacementBody): LessonOutput => ({ exercises: body.items.map((i) => i.exercise), review_items: [] }) as unknown as LessonOutput;

const firstLine = (answer: string): string => answer.split('\n').find((l) => l.trim())?.trim() ?? '';

/**
 * Two doing forms have a key a second reader can contradict, and placement has no review pass to
 * catch it: the phrase to be said from memory, and where on a picture the marks go. The solver is
 * asked for the words, and for the places as coordinates read from the picture's own source. The
 * other forms hold their own key in what the learner is shown or played, so there is nothing to solve.
 * A character to write has no key in the question at all: its strokes come from the installed stroke
 * data, which code has already checked holds every character asked for.
 */
function doingSolveItems(body: PlacementBody): SolveItem[] {
  return body.items.flatMap((item): SolveItem[] => {
    const d = doingOf(item);
    if (d?.type === 'speak_phrase') {
      return [{ item_id: d.id, type: 'short_answer', prompt_md: d.prompt_md, assets: d.assets, answer_format: `The learner answers this aloud. Reply with the exact words they should say, in the language "${d.answer.language}", on one line and nothing else.` }];
    }
    if (d?.type === 'draw_canvas' && d.answer.kind === 'mark') {
      const picture = [
        d.prompt_md,
        `The picture to mark is ${CANVAS_WIDTH} units wide and ${d.canvas.height} units tall. x is measured from its left edge and y down from its top edge.`,
        d.canvas.background_alt?.trim() ? `In words: ${d.canvas.background_alt.trim()}` : '',
        `Its SVG source:\n\n~~~svg\n${d.canvas.background_svg ?? ''}\n~~~`,
      ];
      const places = d.answer.targets.length;
      return [
        {
          item_id: d.id,
          type: 'short_answer',
          prompt_md: picture.filter(Boolean).join('\n\n'),
          assets: d.assets,
          answer_format: `The learner answers this by marking the picture in ${places === 1 ? '1 place' : `${places} places`}. Reply with one line for each place, as "x, y" in the picture's own units, and nothing else. For example: 500, 300`,
        },
      ];
    }
    return [];
  });
}

/** The questions as the blind solver sees them: no keys, rubrics or explanations. */
export const solveItems = (body: PlacementBody): SolveItem[] => [...lessonSolveItems(typedOnly(body)), ...doingSolveItems(body)];

/** A place the solver named, as the smallest mark there can be: one point. */
const pointMark = (x: number, y: number): Stroke => ({ device: 'keyboard', points: [[x, y, 0, 0.5]] });

/**
 * Code's comparison of the solver's answers with the keys. Typed questions are compared as a
 * lesson's are. A phrase matches when the solver's words are the phrase (or one of its accepted
 * wordings); places match when they would be graded right by the rule a learner's marks are graded by.
 */
export function comparePlacementKeys(body: PlacementBody, resolutions: { item_id: string; my_answer_md: string }[]): KeyComparison[] {
  const doing = new Map(body.items.flatMap((i) => (doingOf(i) ? [[doingOf(i)!.id, doingOf(i)!] as const] : [])));
  return compareKeys(typedOnly(body), resolutions).map((c, index) => {
    const d = doing.get(c.item_id);
    const answer = resolutions[index]!.my_answer_md;
    if (d?.type === 'speak_phrase') {
      const said = firstLine(answer);
      if (!said) return { item_id: c.item_id, agreement: 'needs_judgment' };
      return { item_id: c.item_id, agreement: wholePhraseHeard(bestDiff([d.answer.phrase, ...d.accept], said).diff) ? 'match' : 'mismatch' };
    }
    if (d?.type === 'draw_canvas' && d.answer.kind === 'mark') {
      const points = [...answer.matchAll(/(\d+(?:\.\d+)?)\s*[,;]\s*(\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
      const inside = points.filter(([x, y]) => x <= CANVAS_WIDTH && y <= d.canvas.height);
      if (inside.length === 0 || inside.length !== points.length) return { item_id: c.item_id, agreement: 'needs_judgment' };
      return { item_id: c.item_id, agreement: judgeMarks(d.answer.targets, inside.map(([x, y]) => pointMark(x, y))).grade === 'recalled' ? 'match' : 'mismatch' };
    }
    return c;
  });
}

export interface PlacementSolveInput {
  content_kind: 'placement_items';
  mode: 'solve';
  skill_title: string;
  framework_equivalent: string;
  solve_items: SolveItem[];
}

/** Which questions a blind solver's answer contradicts. Only a clear mismatch counts. */
export function mismatchedItems(body: PlacementBody, comparison: KeyComparison[]): string[] {
  const wrong = new Set(comparison.filter((c) => c.agreement === 'mismatch').map((c) => c.item_id));
  return body.items.filter((i) => wrong.has(i.exercise.id)).map((i) => i.id);
}

/** Which questions keep their typed form only, because the solver contradicted what was to be said or marked. */
export function mismatchedDoing(body: PlacementBody, comparison: KeyComparison[]): string[] {
  const wrong = new Set(comparison.filter((c) => c.agreement === 'mismatch').map((c) => c.item_id));
  return body.items.filter((i) => i.doing && wrong.has(i.doing.id)).map((i) => i.id);
}

/**
 * A second, blind call answers every question without its key. A question whose key the solver
 * contradicts is dropped, so its cell is simply not asked. `ctx.ref` is the content version.
 */
export const placementSolveTask: AiTask<PlacementSolveInput, VerifyOutput> = {
  id: 'content.verify',
  promptFile: '11_content_verifier.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return version && version.status === 'checked' ? skillRevision(db, version.skillId) : -1;
  },
  buildInput(db, ctx) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) throw new Error('Those placement questions no longer exist.');
    return {
      content_kind: 'placement_items',
      mode: 'solve',
      skill_title: getSkill(db, version.skillId).title,
      framework_equivalent: '',
      solve_items: solveItems(version.body as PlacementBody),
    };
  },
  outputSchema: verifyOutput,
  postValidate(db, ctx, out) {
    const version = db.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    return version ? checkSolveOutput(out, solveItems(version.body as PlacementBody)) : [];
  },
  onResult(tx, ctx, out, meta) {
    const version = tx.select().from(contentVersions).where(eq(contentVersions.id, ctx.ref.id)).get();
    if (!version) return;
    const body = version.body as PlacementBody;
    const comparison = comparePlacementKeys(body, out.resolutions);
    const dropped = mismatchedItems(body, comparison);
    // A contradicted phrase or mark does not cost the cell its question: the typed one is still asked.
    const typedOnlyNow = mismatchedDoing(body, comparison).filter((id) => !dropped.includes(id));
    const notes = [
      dropped.length ? `Dropped ${dropped.length} question(s) whose key a blind solver contradicted.` : '',
      typedOnlyNow.length ? `${typedOnlyNow.length} question(s) will be asked in writing only: a blind solver contradicted what was to be said or marked.` : '',
    ].filter(Boolean);
    tx.update(contentVersions)
      .set({
        // Only questions whose key survived the blind solve are published.
        body: { items: body.items.filter((i) => !dropped.includes(i.id)).map((i) => (typedOnlyNow.includes(i.id) ? { ...i, doing: null } : i)) } satisfies PlacementBody,
        status: 'published',
        verification: { ...version.verification, solve: { resolutions: out.resolutions, comparison }, rejected: notes.length ? notes.join(' ') : null },
        updatedAt: meta.now,
      })
      .where(eq(contentVersions.id, version.id))
      .run();
  },
};

/** Stores one batch of questions as a content version, ready for the blind solve. */
export function storePlacementItems(tx: Tx, session: PlacementRow, items: PlacementBody['items'], now: number, newId: () => string): string {
  const id = newId();
  tx.insert(contentVersions)
    .values({
      id,
      createdAt: now,
      updatedAt: now,
      skillId: session.skillId,
      kind: 'placement',
      ownerId: session.id,
      version: 1 + tx.select({ v: contentVersions.version }).from(contentVersions).where(eq(contentVersions.ownerId, session.id)).all().length,
      status: 'checked',
      body: { items } satisfies PlacementBody,
      // The cells this batch was written for, so a dropped question is not asked for again.
      checks: { targets: items.map((i) => i.target_id) },
      verification: { run: 1, generation: 0, patchedFrom: null, solve: null, review: null, rejected: null },
    })
    .run();
  // The session remembers its first batch; later ones are found through their owner.
  if (!session.contentVersionId) tx.update(placementSessions).set({ contentVersionId: id, updatedAt: now }).where(eq(placementSessions.id, session.id)).run();
  return id;
}

export interface PlacementSummaryInput {
  skill: { title: string; framework: CourseOutlineJson['framework']; strands: CourseOutlineJson['strands'] };
  strands: { strand: string; status: string; level_id: string | null }[];
  targets: { target_id: string; kind: 'cell'; node_id: null; title: string; strand: string; level_id: string; outcome: string; receipt_ids: string[] }[];
  receipts: { id: string; target_id: string; answer: string; grade: string; misconceptions: string[]; confidence: number | null }[];
  recommended_start: { level_id: string; unit_id: null };
  self_assessment: { ratings: { statement: string; level_id: string; rating: string }[]; calibration_direction: string };
  learner: LearnerContext;
  stopped_early: boolean;
}

function summaryInput(db: DbLike, session: PlacementRow): PlacementSummaryInput {
  const result = session.result as PlacementResultJson | null;
  if (!result) throw new Error('This placement has no result yet.');
  const skill = getSkill(db, session.skillId);
  const outline = placementOutline(db, session);
  const cells = new Map(outlineCells(outline).map((c) => [c.cellId, c]));
  // An answer nothing could be measured from is no evidence either way, so the write-up is not told of it:
  // the typed question that stood in for it is the cell's answer.
  const counted = session.answers.filter((a) => a.outcome !== 'unmeasured');
  const receiptIds = counted.map((a) => a.receiptId).filter((id): id is string => !!id);
  const rows = receiptIds.length ? db.select().from(receipts).where(inArray(receipts.id, receiptIds)).all() : [];
  const answerRows = rows.length ? db.select().from(attempts).where(inArray(attempts.id, rows.map((r) => r.attemptId))).all() : [];
  return {
    skill: { title: skill.title, framework: outline.framework, strands: outline.strands },
    strands: result.strands.map((s) => ({ strand: s.strand, status: s.status, level_id: ['placed', 'floor', 'ceiling'].includes(s.status) ? s.levelKey : null })),
    targets: counted.map((a) => {
      const cell = cells.get(a.cellId);
      return { target_id: a.cellId, kind: 'cell', node_id: null, title: cell ? `${cell.strandLabel} at ${cell.levelName}` : a.cellId, strand: cell?.strand ?? '', level_id: cell?.levelKey ?? '', outcome: a.outcome, receipt_ids: a.receiptId ? [a.receiptId] : [] };
    }),
    receipts: rows.map((r) => ({
      id: r.id,
      target_id: r.nodeKey,
      answer: productionText(answerRows.find((a) => a.id === r.attemptId)?.response).slice(0, 1500) || r.production.slice(0, 1500),
      grade: r.grade,
      misconceptions: r.misconceptions,
      confidence: r.confidence,
    })),
    recommended_start: { level_id: result.startLevelKey, unit_id: null },
    self_assessment: {
      ratings: outline.levels.flatMap((level) => level.can_do.map((statement, i) => ({ statement, level_id: level.id, rating: session.ratings[`${level.id}#${i}`] ?? 'not_yet' }))),
      calibration_direction: result.calibration,
    },
    learner: learnerContext(db, session.profileId),
    stopped_early: result.stoppedEarly,
  };
}

/** Explains the result code worked out. It has no field that could change a level or a status. */
export const placementSummaryTask: AiTask<PlacementSummaryInput, PlacementSummaryOutput> = {
  id: 'placement.summary',
  promptFile: '07_placement_summary.md',
  tier: 'standard',
  schemaVersion: 1,
  getRevision: (db, ctx) => revisionWhile(db, ctx.ref.id, 'summarizing'),
  buildInput: (db, ctx) => summaryInput(db, getPlacement(db, ctx.ref.id)),
  outputSchema: placementSummaryOutput,
  postValidate(db, ctx, out) {
    const input = summaryInput(db, getPlacement(db, ctx.ref.id));
    return checkPlacementSummary(out, {
      strands: input.strands.map((s) => s.strand),
      targets: input.targets.map((t) => t.target_id),
      receipts: input.receipts.map((r) => r.id),
      calibration: input.self_assessment.calibration_direction,
    });
  },
  onResult(tx, ctx, out, meta) {
    tx.update(placementSessions).set({ summary: out, status: 'done', endedAt: meta.now, updatedAt: meta.now }).where(eq(placementSessions.id, ctx.ref.id)).run();
  },
};
