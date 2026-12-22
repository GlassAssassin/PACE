// What code checks on every course map before it is stored (spec/09 §9.3). Zod has already checked
// the shape; these are the rules it can't express: references, uniqueness, the prerequisite graph.
import type { Capabilities } from '../catalog';
import { MODEL_KNOWLEDGE } from '../material/limits';
import { checkNodeTransferItem } from '../transfer/form';
import { ANSWER_KINDS, checkTemplate, type AnswerKind } from '../variants/template';
import type { LevelOutput, OutlineOutput } from './schemas';

/** A repair call only needs the first problems; the rest usually follow from them. */
const MAX_ISSUES = 25;

const duplicates = (items: string[]): string[] => [...new Set(items.filter((x, i) => items.indexOf(x) !== i))];

export function checkOutline(out: OutlineOutput, opts: { material?: boolean } = {}): string[] {
  const issues: string[] = [];
  // A course planned from the learner's own material says of every unit whether it rests on it (spec/09 §9.12).
  if (opts.material) {
    for (const level of out.levels) {
      for (const unit of level.units) {
        if (!unit.basis) issues.push(`levels.${level.id}.units.${unit.id}.basis: say "material" or "general_knowledge"`);
      }
    }
  }
  const strandIds = out.strands.map((s) => s.id);
  const levelIds = out.levels.map((l) => l.id);
  for (const d of duplicates(strandIds)) issues.push(`strands: the id "${d}" is used twice`);
  for (const d of duplicates(levelIds)) issues.push(`levels: the id "${d}" is used twice`);
  if (!levelIds.includes(out.start_level_id)) issues.push(`start_level_id: "${out.start_level_id}" is not one of the levels`);

  for (const level of out.levels) {
    for (const d of duplicates(level.units.map((u) => u.id))) issues.push(`levels.${level.id}.units: the id "${d}" is used twice`);
    for (const unit of level.units) {
      for (const s of unit.strands) {
        if (!strandIds.includes(s)) issues.push(`levels.${level.id}.units.${unit.id}.strands: "${s}" is not one of the strands`);
      }
    }
  }
  for (const g of out.out_of_scope_guidance) {
    if (!levelIds.includes(g.at_level)) issues.push(`out_of_scope_guidance: at_level "${g.at_level}" is not one of the levels`);
  }
  return issues.slice(0, MAX_ISSUES);
}

export interface LevelCheckContext {
  levelKey: string;
  /** This level's units, in order. */
  units: { key: string; type: string }[];
  strandIds: string[];
  /** Nodes in earlier, already mapped levels. A node here may be required or referred to. */
  earlierNodeKeys: string[];
  /** Every node key the skill already uses outside this level. New nodes may not reuse them. */
  takenNodeKeys: string[];
  /** Earlier levels that were never mapped; only these may appear in assumed_prerequisites. */
  unmappedEarlierLevelKeys: string[];
  /** Ids of the statements later levels take for granted about this level. Each needs its nodes named in covers_assumed. Empty for most levels. */
  assumedHere?: string[];
  nextNodeNumber: number;
  capabilities: Capabilities;
  /**
   * Only when the level is planned from the learner's own material: the `source_id` of every passage the planner
   * was given. Each node must then say what it rests on, with these and nothing else.
   */
  sourceIds?: readonly string[];
}

/** Finds one cycle in a "requires" graph, as a list of node keys, or null. */
export function findCycle(requires: Map<string, string[]>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (key: string): string[] | null => {
    if (state.get(key) === 'done') return null;
    if (state.get(key) === 'visiting') return [...path.slice(path.indexOf(key)), key];
    state.set(key, 'visiting');
    path.push(key);
    for (const next of requires.get(key) ?? []) {
      if (!requires.has(next)) continue;
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(key, 'done');
    return null;
  };
  for (const key of requires.keys()) {
    const cycle = visit(key);
    if (cycle) return cycle;
  }
  return null;
}

export function checkLevel(out: LevelOutput, c: LevelCheckContext): string[] {
  const issues: string[] = [];
  if (out.level_id !== c.levelKey) issues.push(`level_id: expected "${c.levelKey}"`);

  const ownKeys = out.nodes.map((n) => n.id);
  const own = new Set(ownKeys);
  const earlier = new Set(c.earlierNodeKeys);
  const known = (id: string) => own.has(id) || earlier.has(id);
  const unitOrder = new Map(c.units.map((u, i) => [u.key, i]));
  const supportedKinds = ANSWER_KINDS.filter((k) => c.capabilities.variant_answer_kinds.includes(k)) as AnswerKind[];

  for (const d of duplicates(ownKeys)) issues.push(`nodes: the id "${d}" is used twice`);
  if (c.sourceIds) {
    const given = new Set<string>([...c.sourceIds, MODEL_KNOWLEDGE]);
    for (const n of out.nodes) {
      if (!n.sources || n.sources.length === 0) issues.push(`nodes.${n.id}.sources: name the source_id of each passage this node was written from, or "${MODEL_KNOWLEDGE}"`);
      for (const s of n.sources ?? []) if (!given.has(s)) issues.push(`nodes.${n.id}.sources: "${s.slice(0, 40)}" is not a source_id of a passage in grounding`);
    }
  }
  for (const id of ownKeys) {
    if (c.takenNodeKeys.includes(id)) issues.push(`nodes.${id}: this id is already used elsewhere in the course; number new nodes from n${c.nextNodeNumber}`);
  }

  for (const n of out.nodes) {
    const at = `nodes.${n.id}`;
    if (n.level_id !== c.levelKey) issues.push(`${at}.level_id: expected "${c.levelKey}"`);
    if (!unitOrder.has(n.unit_id)) issues.push(`${at}.unit_id: "${n.unit_id}" is not a unit of this level (${c.units.map((u) => u.key).join(', ')})`);
    if (!c.strandIds.includes(n.strand)) issues.push(`${at}.strand: "${n.strand}" is not one of the strands (${c.strandIds.join(', ')})`);

    const cores = n.rubric.filter((r) => r.core).length;
    if (cores !== 1) issues.push(`${at}.rubric: exactly one criterion must be core, found ${cores}`);
    for (const d of duplicates(n.rubric.map((r) => r.id))) issues.push(`${at}.rubric: the id "${d}" is used twice`);

    for (const field of ['requires', 'contrasts_with', 'analogous_to'] as const) {
      for (const ref of n.edges[field]) {
        if (ref === n.id) issues.push(`${at}.edges.${field}: a node can't refer to itself`);
        else if (!known(ref)) issues.push(`${at}.edges.${field}: "${ref}" is not a node in this level or in earlier_nodes`);
      }
    }
    for (const ref of n.edges.requires) {
      const other = out.nodes.find((x) => x.id === ref);
      const [mine, theirs] = [unitOrder.get(n.unit_id), other ? unitOrder.get(other.unit_id) : undefined];
      if (mine !== undefined && theirs !== undefined && theirs > mine) {
        issues.push(`${at}.edges.requires: "${ref}" is taught in a later unit (${other?.unit_id}) than this node (${n.unit_id})`);
      }
    }

    for (const t of n.exercise_types) {
      if (!c.capabilities.exercise_types.includes(t)) issues.push(`${at}.exercise_types: "${t}" is not available on this device`);
    }
    // A transfer question in the form the node is taught in: held to that form's own checks before the map is stored.
    if (n.transfer_item) checkNodeTransferItem(`${at}.transfer_item`, n, n.transfer_item, issues);
    if (n.viz && !c.capabilities.widgets.includes(n.viz.widget)) issues.push(`${at}.viz.widget: "${n.viz.widget}" is not in the widget catalog`);

    if (n.kind === 'procedure') {
      if (!n.practice) {
        issues.push(`${at}.practice: a procedure node needs a practice block (variant_template may be null)`);
      } else {
        for (const ref of n.practice.discriminates_from) {
          if (ref === n.id || !known(ref)) issues.push(`${at}.practice.discriminates_from: "${ref}" is not another known node`);
        }
        if (n.practice.variant_template) {
          const check = checkTemplate(n.practice.variant_template, { supportedKinds });
          for (const p of check.problems.slice(0, 4)) issues.push(`${at}.practice.variant_template: ${p}`);
        }
      }
    }
  }

  const graph = new Map(out.nodes.map((n) => [n.id, n.edges.requires]));
  const cycle = findCycle(graph);
  if (cycle) issues.push(`nodes: "requires" must not form a cycle (${cycle.join(' → ')})`);

  const usedUnits = new Set(out.nodes.map((n) => n.unit_id));
  for (const u of c.units) {
    if (u.type === 'core' && !usedUnits.has(u.key)) issues.push(`nodes: the core unit "${u.key}" has no nodes`);
  }

  for (const a of out.assumed_prerequisites) {
    if (!c.unmappedEarlierLevelKeys.includes(a.level_id)) {
      issues.push(`assumed_prerequisites: "${a.level_id}" is not in unmapped_earlier_levels`);
    }
    if (!c.strandIds.includes(a.strand)) issues.push(`assumed_prerequisites: "${a.strand}" is not one of the strands`);
  }

  const assumedHere = c.assumedHere ?? [];
  const covers = out.covers_assumed ?? [];
  for (const d of duplicates(covers.map((x) => x.id))) issues.push(`covers_assumed: the id "${d}" is used twice`);
  for (const cover of covers) {
    if (!assumedHere.includes(cover.id)) issues.push(`covers_assumed: "${cover.id}" is not an id from assumed_here${assumedHere.length === 0 ? ' (the input lists none, so leave covers_assumed empty)' : ''}`);
    for (const ref of cover.node_ids) if (!own.has(ref)) issues.push(`covers_assumed.${cover.id}.node_ids: "${ref}" is not a node of this level`);
  }
  for (const id of assumedHere) {
    if (!covers.some((x) => x.id === id)) issues.push(`covers_assumed: no entry for "${id}"; name the nodes of this level that teach that statement`);
  }

  for (const d of duplicates(out.exam.components.map((x) => x.id))) issues.push(`exam.components: the id "${d}" is used twice`);
  for (const comp of out.exam.components) {
    if (!c.strandIds.includes(comp.strand)) issues.push(`exam.components.${comp.id}.strand: "${comp.strand}" is not one of the strands (${c.strandIds.join(', ')})`);
    for (const ref of comp.node_ids) {
      if (!own.has(ref)) issues.push(`exam.components.${comp.id}.node_ids: "${ref}" is not a node of this level`);
    }
  }
  for (const ref of out.capstone.node_ids) {
    if (!own.has(ref)) issues.push(`capstone.node_ids: "${ref}" is not a node of this level`);
  }
  return issues.slice(0, MAX_ISSUES);
}
