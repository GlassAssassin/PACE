// A skill's material as the tasks read it from the database (Phase 6, part 6c). A skill with no material gives
// null everywhere here, and every task's input is then exactly what it was before material existed.
import { and, asc, eq, inArray, isNull, materialPassages, skillMaterials, skills, type GroundingPointerJson, type Tx } from '@pace/db';
import type { DbLike } from '../tasks/types';
import type { GroundingCheck } from './checks';
import { lessonGroundingOf, levelGroundingOf, outlineGroundingOf, type Grounding, type PassageRow } from './select';

export type MaterialRow = typeof skillMaterials.$inferSelect;
export type MaterialPassageRow = typeof materialPassages.$inferSelect;

/** How often a skill's material has changed. It only grows; 0 for a skill that never had any, or is gone. */
export function materialRevision(db: DbLike, skillId: string): number {
  return db.select({ r: skills.materialRevision }).from(skills).where(eq(skills.id, skillId)).get()?.r ?? 0;
}

export function skillMaterialRows(db: DbLike, skillId: string): MaterialRow[] {
  return db.select().from(skillMaterials).where(eq(skillMaterials.skillId, skillId)).orderBy(asc(skillMaterials.createdAt), asc(skillMaterials.id)).all();
}

/** Every passage of a skill's material, in reading order: material by material, as they were added. */
export function skillPassages(db: DbLike, skillId: string): PassageRow[] {
  const materials = skillMaterialRows(db, skillId);
  if (materials.length === 0) return [];
  const rows = db.select().from(materialPassages).where(eq(materialPassages.skillId, skillId)).orderBy(asc(materialPassages.ordinal)).all();
  return materials.flatMap((m) =>
    rows.filter((r) => r.materialId === m.id).map((r) => ({ key: r.key, materialKey: m.key, materialTitle: m.title, label: r.label, text: r.text })),
  );
}

export const outlineGrounding = (db: DbLike, skillId: string): Grounding | null => outlineGroundingOf(skillPassages(db, skillId));
export const levelGrounding = (db: DbLike, skillId: string, queries: readonly string[]): Grounding | null => levelGroundingOf(skillPassages(db, skillId), queries);
export const lessonGrounding = (db: DbLike, skillId: string, queries: readonly string[], named: readonly string[] = []): Grounding | null =>
  lessonGroundingOf(skillPassages(db, skillId), queries, named);

/** The passages a call was given, as a lesson's record keeps them: the id, and the words a pointer is shown in. */
export function pointersOf(grounding: Grounding): GroundingPointerJson[] {
  const title = new Map(grounding.materials.map((m) => [m.id, m.title]));
  return grounding.passages.map((p) => ({ id: p.source_id, material: title.get(p.material_id) ?? '', label: p.where }));
}

/** What the lesson checks need: the ids a pointer may use, and the text of the passages for the check on long quotes. */
export const groundingCheckOf = (grounding: Grounding): GroundingCheck => ({
  ids: grounding.passages.map((p) => p.source_id),
  passages: grounding.passages.map((p) => ({ key: p.source_id, text: p.text })),
});

/**
 * The material a stored lesson was written from, for its review and for checks on a corrected version. Built from
 * the record kept with the version, so it is the same list whatever has been added since. A passage that has
 * been removed is no longer given to anyone; a pointer to it stays a valid pointer.
 */
export function groundingOfRecord(db: DbLike, skillId: string, record: readonly GroundingPointerJson[]): { grounding: Grounding; check: GroundingCheck } {
  const all = skillPassages(db, skillId);
  const wanted = new Set(record.map((r) => r.id));
  const here = all.filter((p) => wanted.has(p.key));
  const materials = [...new Map(here.map((p) => [p.materialKey, { id: p.materialKey, title: p.materialTitle, passages: all.filter((x) => x.materialKey === p.materialKey).length }])).values()];
  return {
    grounding: {
      kind: 'learner_material',
      materials,
      passages: here.map((p) => ({ source_id: p.key, material_id: p.materialKey, where: p.label, text: p.text })),
      complete: false,
      not_from_material: 'model_knowledge',
    },
    check: { ids: record.map((r) => r.id), passages: here.map((p) => ({ key: p.key, text: p.text })) },
  };
}

/** Records that a stored course plan or lesson was given these passages. The first time is the one kept. */
export function markPassagesUsed(tx: Tx, skillId: string, grounding: Grounding | null, now: number): void {
  const keys = grounding?.passages.map((p) => p.source_id) ?? [];
  // SQLite takes a few hundred values in one statement comfortably; a call never carries more passages than that.
  for (let i = 0; i < keys.length; i += 200) {
    tx.update(materialPassages)
      .set({ usedAt: now, updatedAt: now })
      .where(and(eq(materialPassages.skillId, skillId), inArray(materialPassages.key, keys.slice(i, i + 200)), isNull(materialPassages.usedAt)))
      .run();
  }
}
