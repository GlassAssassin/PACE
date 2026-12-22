import { describe, expect, it } from 'vitest';
import { demoCourseMap } from '../../../ai/src/demoContent';
import { currentCapabilities } from '../catalog';
import { checkLevel, checkOutline, findCycle, type LevelCheckContext } from './checks';
import { levelOutput, outlineOutput, type LevelOutput, type OutlineOutput } from './schemas';

const outline = (): OutlineOutput => outlineOutput.parse(demoCourseMap({ mode: 'outline', skill: { title: 'Percentages' } }));
const level = (overrides: Record<string, unknown> = {}): LevelOutput =>
  levelOutput.parse(demoCourseMap({ mode: 'level', level_id: 'L1', outline: outline(), next_node_number: 1, earlier_nodes: [], ...overrides }));

const context = (overrides: Partial<LevelCheckContext> = {}): LevelCheckContext => ({
  levelKey: 'L1',
  units: [
    { key: 'U1', type: 'core' },
    { key: 'U2', type: 'core' },
    { key: 'U3', type: 'review' },
  ],
  strandIds: ['ideas', 'methods', 'terms'],
  earlierNodeKeys: [],
  takenNodeKeys: [],
  unmappedEarlierLevelKeys: [],
  nextNodeNumber: 1,
  capabilities: currentCapabilities(),
  ...overrides,
});

/** Changes one node of a valid level, so each test breaks exactly one rule. */
function withNode(index: number, change: (node: LevelOutput['nodes'][number]) => void): LevelOutput {
  const out = level();
  change(out.nodes[index]!);
  return out;
}

describe('checkOutline', () => {
  it('accepts the sample outline', () => {
    expect(checkOutline(outline())).toEqual([]);
  });

  it('reports duplicate IDs, a bad starting level and unknown strands', () => {
    const out = outline();
    out.levels[1]!.id = 'L1';
    out.strands[1]!.id = 'ideas';
    out.start_level_id = 'L9';
    out.levels[0]!.units[0]!.strands = ['nope'];
    out.levels[0]!.units[1]!.id = 'U1';
    out.out_of_scope_guidance = [{ at_level: 'L7', item: 'Hands-on practice', suggestion: '' }];
    const issues = checkOutline(out).join('\n');
    expect(issues).toContain('levels: the id "L1" is used twice');
    expect(issues).toContain('strands: the id "ideas" is used twice');
    expect(issues).toContain('start_level_id: "L9"');
    expect(issues).toContain('"nope" is not one of the strands');
    expect(issues).toContain('levels.L1.units: the id "U1" is used twice');
    expect(issues).toContain('at_level "L7"');
  });

  it('lets two levels number their units the same way', () => {
    const out = outline();
    expect(out.levels[0]!.units[0]!.id).toBe(out.levels[1]!.units[0]!.id);
    expect(checkOutline(out)).toEqual([]);
  });
});

describe('findCycle', () => {
  it('finds a cycle and ignores edges to nodes outside the graph', () => {
    expect(findCycle(new Map([['a', ['b']], ['b', ['c']], ['c', []]]))).toBeNull();
    expect(findCycle(new Map([['a', ['zz']]]))).toBeNull();
    expect(findCycle(new Map([['a', ['b']], ['b', ['c']], ['c', ['a']]]))).toEqual(['a', 'b', 'c', 'a']);
  });
});

describe('checkLevel', () => {
  it('accepts the sample level', () => {
    expect(checkLevel(level(), context())).toEqual([]);
  });

  it('accepts links to nodes in earlier levels', () => {
    const out = level({ level_id: 'L1', next_node_number: 6, earlier_nodes: [{ id: 'n5' }] });
    expect(out.nodes[0]!.edges.requires).toEqual(['n5']);
    expect(checkLevel(out, context({ earlierNodeKeys: ['n5'], takenNodeKeys: ['n1', 'n2', 'n3', 'n4', 'n5'], nextNodeNumber: 6 }))).toEqual([]);
  });

  it.each<[string, () => LevelOutput, string]>([
    ['the wrong level', () => ({ ...level(), level_id: 'L2' }), 'level_id: expected "L1"'],
    ['a rubric with no core criterion', () => withNode(0, (n) => (n.rubric[0]!.core = false)), 'exactly one criterion must be core, found 0'],
    ['a rubric with two core criteria', () => withNode(0, (n) => (n.rubric[1]!.core = true)), 'exactly one criterion must be core, found 2'],
    ['a unit that is not in the level', () => withNode(0, (n) => (n.unit_id = 'U9')), '"U9" is not a unit of this level'],
    ['an unknown strand', () => withNode(0, (n) => (n.strand = 'nope')), '"nope" is not one of the strands'],
    ['a prerequisite that does not exist', () => withNode(1, (n) => (n.edges.requires = ['n99'])), '"n99" is not a node in this level or in earlier_nodes'],
    ['a node that requires itself', () => withNode(1, (n) => (n.edges.requires = ['n2'])), "a node can't refer to itself"],
    ['a prerequisite taught in a later unit', () => withNode(0, (n) => (n.edges.requires = ['n3'])), '"n3" is taught in a later unit'],
    ['a procedure with no practice block', () => withNode(2, (n) => (n.practice = null)), 'a procedure node needs a practice block'],
    [
      'a variant template that reads an unknown name',
      () => withNode(2, (n) => (n.practice!.variant_template!.answer.expr = 'n * q / 100')),
      'practice.variant_template: Answer expr reads unknown name "q"',
    ],
    [
      'a variant template whose answer kind is not available yet',
      () => withNode(2, (n) => (n.practice!.variant_template!.answer.kind = 'code_tests')),
      'Answer kind "code_tests" isn\'t available in this build',
    ],
    ['an exam that names a node from elsewhere', () => {
      const out = level();
      out.exam.components[0]!.node_ids = ['n1', 'n77'];
      return out;
    }, 'exam.components.x1.node_ids: "n77"'],
    ['an exam component on an unknown strand', () => {
      const out = level();
      out.exam.components[0]!.strand = 'nope';
      return out;
    }, 'exam.components.x1.strand: "nope" is not one of the strands'],
    ['an assumed prerequisite on a level that was mapped', () => {
      const out = level();
      out.assumed_prerequisites = [{ level_id: 'L0', strand: 'ideas', description_md: 'Basics' }];
      return out;
    }, '"L0" is not in unmapped_earlier_levels'],
  ])('rejects %s', (_name, make, expected) => {
    expect(checkLevel(make(), context()).join('\n')).toContain(expected);
  });

  it('rejects a cycle in the prerequisites', () => {
    const out = level();
    out.nodes[0]!.edges.requires = ['n2'];
    expect(checkLevel(out, context()).join('\n')).toMatch(/must not form a cycle \(n1 → n2 → n1\)/);
  });

  it('rejects node IDs the course already uses', () => {
    const issues = checkLevel(level(), context({ takenNodeKeys: ['n2'], nextNodeNumber: 3 })).join('\n');
    expect(issues).toContain('nodes.n2: this id is already used elsewhere in the course; number new nodes from n3');
  });

  it('rejects a core unit that got no nodes', () => {
    const out = level();
    out.nodes = out.nodes.filter((n) => n.unit_id !== 'U2');
    out.exam.components[0]!.node_ids = out.nodes.map((n) => n.id);
    out.capstone.node_ids = out.nodes.map((n) => n.id);
    expect(checkLevel(out, context()).join('\n')).toContain('the core unit "U2" has no nodes');
  });

  it('rejects an exercise type the device cannot run', () => {
    const caps = { ...currentCapabilities(), exercise_types: ['free_recall' as const] };
    expect(checkLevel(level(), context({ capabilities: caps })).join('\n')).toContain('"short_answer" is not available on this device');
  });

  it('caps the number of problems it reports', () => {
    const out = level();
    for (const n of out.nodes) {
      n.strand = 'nope';
      n.unit_id = 'U9';
      n.level_id = 'L9';
      n.rubric.forEach((r) => (r.core = false));
      n.edges.requires = ['n98', 'n99'];
    }
    expect(checkLevel(out, context())).toHaveLength(25);
  });
});
