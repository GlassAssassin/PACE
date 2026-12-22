// "Procedures, extended" (Phase 3): what the lesson player needs from the database to set a
// "which method fits?" step. The rules are in packages/core (`procedures/mixed.ts`); this file only reads.
import type { ConfusableSibling, LessonOutput, VariantTemplate } from '@pace/core';
import { and, contentVersions, eq, inArray, lessons, nodes, type Db } from '@pace/db';

type NodeRow = typeof nodes.$inferSelect;

/** A node counts as taught once a graded answer has started it (`refreshMastery`): never from the map alone. */
const TAUGHT: readonly NodeRow['state'][] = ['learning', 'mastered', 'decaying'];

/** A node's variant template: the course map's, or the one its own published lesson brought for it. */
function templateOf(db: Db, node: NodeRow): VariantTemplate | null {
  if (node.practice?.variant_template) return node.practice.variant_template;
  const lesson = db
    .select()
    .from(lessons)
    .where(eq(lessons.skillId, node.skillId))
    .all()
    .find((l) => l.currentVersionId && l.nodeKeys.includes(node.nodeKey));
  const version = lesson?.currentVersionId ? db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId)).get() : undefined;
  return (version?.body as LessonOutput | undefined)?.variant_templates?.find((t) => t.node_id === node.nodeKey)?.template ?? null;
}

/**
 * The procedures a node says it is easily confused with (`practice.discriminates_from`), each with
 * its template and whether the learner has been taught it. Undefined when the node lists none.
 */
export function confusableSiblings(db: Db, node: NodeRow | undefined): ConfusableSibling[] | undefined {
  const keys = node?.kind === 'procedure' ? (node.practice?.discriminates_from ?? []) : [];
  if (!node || keys.length === 0) return undefined;
  const rows = db.select().from(nodes).where(and(eq(nodes.skillId, node.skillId), inArray(nodes.nodeKey, keys))).all();
  return keys.map((key) => {
    const sibling = rows.find((n) => n.nodeKey === key);
    return {
      key,
      title: sibling?.title ?? key,
      template: sibling?.kind === 'procedure' ? templateOf(db, sibling) : null,
      taught: !!sibling && TAUGHT.includes(sibling.state),
    };
  });
}
