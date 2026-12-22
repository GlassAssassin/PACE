// How a unit's quick check is mentioned on the course page and on Today: one line, no marks.
import { standsBeside, type UnitCheckLineDto, type UnitCheckRow } from '@pace/core';
import { and, eq, inArray, levels, nodes, unitChecks, units, type Db, type skills } from '@pace/db';
import { gapsOfCheck } from './levelGaps';

type SkillRow = typeof skills.$inferSelect;

export const titlesOf = (db: Db, skillId: string): Map<string, string> => new Map(db.select({ key: nodes.nodeKey, title: nodes.title }).from(nodes).where(eq(nodes.skillId, skillId)).all().map((n) => [n.key, n.title]));

export function lineOf(db: Db, check: UnitCheckRow, skill: Pick<SkillRow, 'id' | 'title'>): UnitCheckLineDto {
  const unit = db.select().from(units).where(eq(units.id, check.unitId)).get();
  const level = unit ? db.select({ key: levels.levelKey }).from(levels).where(eq(levels.id, unit.levelId)).get() : undefined;
  const titles = check.result?.known.length ? titlesOf(db, check.skillId) : new Map<string, string>();
  return {
    id: check.id,
    skillId: skill.id,
    skillTitle: skill.title,
    levelKey: level?.key ?? '',
    unitKey: unit?.unitKey ?? '',
    unitTitle: unit?.title ?? '',
    status: check.status,
    questions: check.targets.length,
    answered: check.answers.length,
    known: (check.result?.known ?? []).map((k) => titles.get(k) ?? k),
    atStart: standsBeside(db, check),
    gaps: check.result?.below?.gaps.length ? gapsOfCheck(db, check.id) : [],
  };
}

/** The checks of one course that the course page mentions: those being written, those on offer and those that were taken. */
export function unitCheckLines(db: Db, skill: Pick<SkillRow, 'id' | 'title'>): UnitCheckLineDto[] {
  return db
    .select()
    .from(unitChecks)
    .where(and(eq(unitChecks.skillId, skill.id), inArray(unitChecks.status, ['preparing', 'ready', 'done'])))
    .all()
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((check) => lineOf(db, check, skill));
}
