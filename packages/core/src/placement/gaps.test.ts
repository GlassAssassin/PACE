// A gap below the level (spec/09 §9.3, item 3): which statements about earlier levels a unit's check
// asks about, how a check's places are shared, what a miss has gone over, and what stage A's
// evidence does to the rule for a unit's own concepts. Pure rules only; the routes are tested in
// apps/server/src/levelGaps.test.ts.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ASSUMED_CAP, assumedId, gapConcepts, isAssumedId, OWN_PLACES, pickAssumed, shareCheck, shownLevels, type AssumedEntry, type AssumedPickInput, type BelowNode } from './gaps';
import { pickTargets, PRETEST_CAP, type PretestNode } from './pretest';

const LEVELS = ['L1', 'L2', 'L3', 'L4'];
const entry = (levelKey: string, index: number, belowLevelKey: string, strand: string): AssumedEntry => ({ id: assumedId(levelKey, index), levelKey, index, belowLevelKey, strand, statement: `Can do ${strand} at ${belowLevelKey}.` });
const ask = (entries: AssumedEntry[], more: Partial<AssumedPickInput> = {}): string[] =>
  pickAssumed({ entries, levelKeys: LEVELS, startLevelKey: 'L3', unitStrands: new Set(['ideas', 'methods', 'terms']), asked: new Set(), shown: new Map(), taught: new Set(), ...more }).map((e) => e.id);

describe('the id of a statement a level takes for granted', () => {
  it('names the level and the place, and is never mistaken for a concept', () => {
    expect(assumedId('L2', 0)).toBe('below:L2:0');
    expect(isAssumedId('below:L2:0')).toBe(true);
    expect(isAssumedId('n12')).toBe(false);
    expect(isAssumedId('L2:ideas')).toBe(false);
  });
});

describe('what stage A of placement showed', () => {
  it('is the highest level handled on each strand', () => {
    const shown = shownLevels(LEVELS, [
      { levelKey: 'L1', strand: 'ideas', outcome: 'shown' },
      { levelKey: 'L2', strand: 'ideas', outcome: 'shown' },
      { levelKey: 'L3', strand: 'ideas', outcome: 'not_shown' },
      { levelKey: 'L2', strand: 'methods', outcome: 'idk' },
    ]);
    expect(shown.get('ideas')).toBe(1);
    // A strand with only a miss has shown nothing.
    expect(shown.has('methods')).toBe(false);
    expect(shown.has('terms')).toBe(false);
  });

  it('lets a miss outrank a right answer at or above it, as the walk does', () => {
    const shown = shownLevels(LEVELS, [
      { levelKey: 'L3', strand: 'ideas', outcome: 'shown' },
      { levelKey: 'L2', strand: 'ideas', outcome: 'not_shown' },
      { levelKey: 'L1', strand: 'methods', outcome: 'shown' },
      { levelKey: 'L1', strand: 'methods', outcome: 'idk' },
    ]);
    expect(shown.get('ideas')).toBe(0);
    expect(shown.has('methods')).toBe(false);
  });

  it('counts nothing from an answer that could not be read or measured, or about a level the course does not have', () => {
    const shown = shownLevels(LEVELS, [
      { levelKey: 'L2', strand: 'ideas', outcome: 'ungradable' },
      { levelKey: 'L2', strand: 'terms', outcome: 'unmeasured' },
      { levelKey: 'L9', strand: 'methods', outcome: 'shown' },
    ]);
    expect(shown.size).toBe(0);
  });
});

describe('which statements about earlier levels a check asks about', () => {
  const entries = [entry('L3', 0, 'L2', 'methods'), entry('L3', 1, 'L1', 'ideas'), entry('L3', 2, 'L2', 'terms')];

  it('asks about what the learner has shown nothing about, the lowest level first, two at most', () => {
    expect(ask(entries)).toEqual(['below:L3:1', 'below:L3:0']);
    expect(ask(entries, { cap: 5 })).toEqual(['below:L3:1', 'below:L3:0', 'below:L3:2']);
    expect(ASSUMED_CAP).toBe(2);
  });

  it('does not ask twice: a statement that was asked before is never asked again, whatever the answer was', () => {
    expect(ask(entries, { asked: new Set(['below:L3:1']) })).toEqual(['below:L3:0', 'below:L3:2']);
  });

  it('does not ask about a strand that placement showed at that level or above', () => {
    // Methods were shown at L2: the statement about methods at L2 is in place. Ideas were shown at L1 only.
    expect(ask(entries, { shown: new Map([['methods', 1]]) })).toEqual(['below:L3:1', 'below:L3:2']);
    expect(ask(entries, { shown: new Map([['ideas', 0]]) })).toEqual(['below:L3:0', 'below:L3:2']);
    // Shown one level lower than the statement names: that is not evidence for it.
    expect(ask(entries, { shown: new Map([['methods', 0]]) })).toContain('below:L3:0');
  });

  it('does not ask about what has been taught here since', () => {
    expect(ask(entries, { taught: new Set(['below:L3:0', 'below:L3:1']) })).toEqual(['below:L3:2']);
  });

  it('asks at the first unit that needs it: a unit with no concept of that strand left to teach does not ask', () => {
    expect(ask(entries, { unitStrands: new Set(['terms']) })).toEqual(['below:L3:2']);
    expect(ask(entries, { unitStrands: new Set() })).toEqual([]);
  });

  it('asks a statement no unit to come will need at the level\'s first check, so that none is lost', () => {
    // The unit a course starts in has no check. A statement only that unit needed ("terms") is asked at the first check there is.
    const ahead = new Set(['ideas', 'methods']);
    expect(ask(entries, { unitStrands: new Set(['ideas']), strandsAhead: ahead, cap: 5 })).toEqual(['below:L3:1', 'below:L3:2']);
    // A statement a later unit of the level still needs ("methods") waits for that unit.
    expect(ask(entries, { unitStrands: new Set(['ideas']), strandsAhead: ahead, cap: 5 })).not.toContain('below:L3:0');
    // When this unit needs every strand that is left, nothing changes.
    expect(ask(entries, { unitStrands: new Set(['ideas', 'methods', 'terms']), strandsAhead: new Set(['ideas', 'methods', 'terms']), cap: 5 })).toEqual(ask(entries, { cap: 5 }));
  });

  it('asks nothing in a course that started at its lowest level: nothing lies beneath it', () => {
    // Such a level's map cannot hold a statement at all (the map check refuses one). If one is there anyway, it is ignored.
    expect(ask([entry('L1', 0, 'L1', 'ideas'), entry('L2', 0, 'L1', 'ideas')], { startLevelKey: 'L1' })).toEqual([]);
  });

  it('asks only about a level beneath the start, and beneath the level that takes it for granted', () => {
    // The learner started at L3: L3 itself and anything above it they take in full, so there is no gap to find there.
    expect(ask([entry('L4', 0, 'L3', 'ideas'), entry('L4', 1, 'L2', 'ideas')])).toEqual(['below:L4:1']);
    // A statement that names a level the course does not have, or its own level, says nothing.
    expect(ask([entry('L3', 0, 'L0', 'ideas'), entry('L3', 1, 'L3', 'ideas'), entry('L2', 0, 'L3', 'ideas')])).toEqual([]);
  });
});

describe('how a check\'s five places are shared', () => {
  const own = (n: number): string[] => Array.from({ length: n }, (_, i) => `n${i + 1}`);
  const below = (n: number): AssumedEntry[] => Array.from({ length: n }, (_, i) => entry('L3', i, 'L2', 'ideas'));
  const share = (o: number, a: number) => {
    const s = shareCheck(own(o), below(a), PRETEST_CAP);
    return [s.assumed.length, s.own.length];
  };

  it('gives questions about earlier levels at most two places', () => {
    expect(share(0, 4)).toEqual([2, 0]);
    expect(share(1, 2)).toEqual([2, 1]);
  });

  it('never crowds out the unit\'s own concepts: they keep at least three places, or all they have', () => {
    expect(OWN_PLACES).toBe(3);
    expect(share(5, 2)).toEqual([2, 3]);
    expect(share(5, 1)).toEqual([1, 4]);
    expect(share(4, 2)).toEqual([2, 3]);
    expect(share(3, 2)).toEqual([2, 3]);
    expect(share(2, 2)).toEqual([2, 2]);
    expect(share(5, 0)).toEqual([0, 5]);
  });

  it('keeps the deepest of the unit\'s own concepts, in their order', () => {
    expect(shareCheck(own(5), below(2), PRETEST_CAP).own).toEqual(['n1', 'n2', 'n3']);
  });

  it('whatever the numbers: never more than five in all, never more than two about earlier levels, and the unit keeps its three', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 9 }), fc.integer({ min: 0, max: 9 }), (o, a) => {
        const s = shareCheck(own(o), below(a), PRETEST_CAP);
        expect(s.assumed.length + s.own.length).toBeLessThanOrEqual(PRETEST_CAP);
        expect(s.assumed.length).toBeLessThanOrEqual(ASSUMED_CAP);
        expect(s.own.length).toBeGreaterThanOrEqual(Math.min(o, OWN_PLACES));
        // No place is left empty while something is waiting for it.
        if (s.assumed.length + s.own.length < PRETEST_CAP) {
          expect(s.own.length).toBe(Math.min(o, PRETEST_CAP - s.assumed.length));
          expect(s.assumed.length).toBe(Math.min(a, ASSUMED_CAP));
        }
      }),
    );
  });
});

describe('what is gone over for one missed statement', () => {
  const n = (key: string, levelKey: string, strand: string, ...requires: string[]): BelowNode => ({ key, levelKey, strand, requires });
  // A first level as a real model writes it: every concept leads back to the first.
  const level = [n('n1', 'L1', 'ideas'), n('n2', 'L1', 'ideas', 'n1'), n('n3', 'L1', 'methods', 'n2'), n('n4', 'L1', 'methods', 'n3'), n('n5', 'L1', 'methods', 'n4', 'n2'), n('n6', 'L1', 'terms', 'n1')];
  const gap = { belowLevelKey: 'L1', strand: 'methods' };

  it('is the concepts the map says teach it, and what each of them builds on directly', () => {
    expect(gapConcepts(level, gap, ['n4'])).toEqual(['n3', 'n4']);
    expect(gapConcepts(level, gap, ['n5'])).toEqual(['n2', 'n4', 'n5']);
  });

  it('goes one step back, not the whole chain: nothing else of the level is forced on the learner', () => {
    const picked = gapConcepts(level, gap, ['n4']);
    expect(picked).not.toContain('n1');
    expect(picked).not.toContain('n2');
    expect(picked).not.toContain('n6');
    expect(picked.length).toBeLessThan(level.length / 2);
  });

  it('with no concept named, takes the level\'s concepts on the statement\'s strand', () => {
    expect(gapConcepts(level, gap, undefined)).toEqual(['n2', 'n3', 'n4', 'n5']);
    expect(gapConcepts(level, gap, [])).toEqual(['n2', 'n3', 'n4', 'n5']);
    // A name that is no concept of that level counts as none.
    expect(gapConcepts(level, gap, ['n99'])).toEqual(['n2', 'n3', 'n4', 'n5']);
  });

  it('is empty when the level holds nothing for it', () => {
    expect(gapConcepts(level, { belowLevelKey: 'L1', strand: 'speaking' }, undefined)).toEqual([]);
    expect(gapConcepts(level, { belowLevelKey: 'L0', strand: 'methods' }, ['n4'])).toEqual([]);
  });

  it('follows a step into a still lower level, when that level is mapped too', () => {
    const two = [n('m1', 'L1', 'methods'), n('m2', 'L2', 'methods', 'm1'), n('m3', 'L2', 'methods', 'm2')];
    expect(gapConcepts(two, { belowLevelKey: 'L2', strand: 'methods' }, ['m2'])).toEqual(['m1', 'm2']);
  });

  it('whatever the level: every concept named is gone over with its direct footing, and nothing else is', () => {
    const cases = fc.integer({ min: 1, max: 14 }).chain((size) =>
      fc.record({
        requires: fc.tuple(...Array.from({ length: size }, (_, i) => fc.subarray(Array.from({ length: i }, (_, j) => `n${j}`), { maxLength: Math.min(3, i) }))),
        strands: fc.tuple(...Array.from({ length: size }, () => fc.constantFrom('ideas', 'methods'))),
        cover: fc.subarray(Array.from({ length: size }, (_, i) => `n${i}`), { minLength: 1 }),
      }),
    );
    fc.assert(
      fc.property(cases, ({ requires, strands, cover }) => {
        const nodes = requires.map((r, i) => n(`n${i}`, 'L1', strands[i]!, ...r));
        const picked = new Set(gapConcepts(nodes, gap, cover));
        const byKey = new Map(nodes.map((x) => [x.key, x]));
        for (const key of cover) {
          expect(picked.has(key)).toBe(true);
          for (const p of byKey.get(key)!.requires) expect(picked.has(p)).toBe(true);
        }
        // Nothing is there that is neither named nor one step behind a named concept.
        for (const key of picked) expect(cover.includes(key) || cover.some((c) => byKey.get(c)!.requires.includes(key))).toBe(true);
      }),
    );
  });
});

// The maps the real engine wrote on 19 Nov 2026 were not kept: the throwaway app of a real-check
// journey is deleted when the journey ends, and the reports hold no map. This map is built to what
// those reports do show ("Python for Beginners: Writing and Testing Small Functions": a first unit
// that teaches n1 to n3, a second unit "Variables and numbers" that starts at n4 and n5, two mapped
// levels) and to prompt 05's rule for `requires`. The rule's verdict in both runs, that no later unit
// of the first level had anything to ask, is only possible when every concept past the first unit
// leads back to an earlier unit. That is the shape below, and it is not the Demo course's shape.
describe('the rule for a unit\'s own concepts, on a course map shaped like a real one', () => {
  interface Mapped extends PretestNode {
    unit: string;
    level: number;
    strand: string;
  }
  const m = (key: string, level: number, unit: string, strand: string, ...requires: string[]): Mapped => ({ key, order: Number(key.slice(1)), requires, unit, level, strand });
  const MAP: Mapped[] = [
    // Level 1, unit 1: running a program.
    m('n1', 0, 'U1', 'reading'),
    m('n2', 0, 'U1', 'writing', 'n1'),
    m('n3', 0, 'U1', 'reading', 'n2'),
    // Unit 2: variables and numbers.
    m('n4', 0, 'U2', 'writing', 'n2'),
    m('n5', 0, 'U2', 'reading', 'n4', 'n1'),
    m('n6', 0, 'U2', 'writing', 'n4'),
    // Unit 3: text and input.
    m('n7', 0, 'U3', 'writing', 'n4'),
    m('n8', 0, 'U3', 'writing', 'n7', 'n2'),
    // Unit 4: decisions.
    m('n9', 0, 'U4', 'reading', 'n6'),
    m('n10', 0, 'U4', 'writing', 'n9', 'n1'),
    // Level 2, unit 1: functions.
    m('n11', 1, 'V1', 'writing', 'n10', 'n4'),
    m('n12', 1, 'V1', 'writing', 'n11'),
    m('n13', 1, 'V1', 'reading', 'n11', 'n2'),
    // Unit 2: testing.
    m('n14', 1, 'V2', 'testing', 'n13', 'n9'),
    m('n15', 1, 'V2', 'testing', 'n14'),
  ];
  const unitOf = (unit: string): string[] => MAP.filter((n) => n.unit === unit).map((n) => n.key);
  const others = (unit: string): Set<string> => new Set(MAP.filter((n) => n.unit !== unit).map((n) => n.key));
  /** The concepts on a strand that placement showed at their level or above. */
  const shown = (levels: Record<string, number>): Set<string> => new Set(MAP.filter((n) => (levels[n.strand] ?? -1) >= n.level).map((n) => n.key));

  it('finds nothing to ask in any later unit of a first level begun from nothing, as in both real runs', () => {
    // The state of those runs: nothing studied, every lesson still planned. Each concept of another unit is taught before or after this one.
    for (const unit of ['U2', 'U3', 'U4']) {
      expect(pickTargets({ nodes: MAP, open: new Set(unitOf(unit)), taughtHere: others(unit), known: new Set() })).toEqual([]);
    }
    // The first unit of the next level, for a learner who took the whole first level: nothing either.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('V1')), taughtHere: others('V1'), known: new Set() })).toEqual([]);
  });

  it('asks nothing either for a learner who was placed, as long as stage A is not looked at: the old rule never had a check on such a map', () => {
    // Before this change `shown` did not exist. Whatever stage A had found, a connected map gave no check at all.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('U2')), taughtHere: others('U2'), known: new Set(), shown: new Set() })).toEqual([]);
  });

  it('asks about the concepts of a strand that placement showed at this level: a unit after a placement gets a check', () => {
    // Placement showed "writing" at level 1 (and put "reading" at level 1, so the course starts there).
    const picked = pickTargets({ nodes: MAP, open: new Set(unitOf('U2')), taughtHere: others('U2'), known: new Set(), shown: shown({ writing: 0 }) });
    // n6 builds on n4, so it is the deeper one. n5 is a "reading" concept that builds on what was taught as new: not asked.
    expect(picked).toEqual(['n6', 'n4']);
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('U3')), taughtHere: others('U3'), known: new Set(), shown: shown({ writing: 0 }) })).toEqual(['n8', 'n7']);
  });

  it('opens what builds only on shown concepts, and still not what builds on something new', () => {
    // n9 ("reading") builds on n6, a "writing" concept placement showed: it may be known too. n10 builds on n9 and n1.
    const picked = pickTargets({ nodes: MAP, open: new Set(unitOf('U4')), taughtHere: others('U4'), known: new Set(), shown: shown({ writing: 0 }) });
    expect(picked).toContain('n9');
    // n10 is a "writing" concept itself, so it is asked whatever it builds on.
    expect(picked).toContain('n10');
    // With "reading" shown instead, the second unit asks about its "reading" concept only: n4 and n6 are "writing", and
    // build on n2, which was taught as new.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('U2')), taughtHere: others('U2'), known: new Set(), shown: shown({ reading: 0 }) })).toEqual(['n5']);
  });

  it('gives the first unit of a later level a check when placement showed a strand that far up', () => {
    // "writing" was shown at level 2: its concepts in the first unit of level 2 are asked, deepest first. So is n13: it is
    // a "reading" concept, but everything it builds on (n11, n2) is "writing" that placement showed.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('V1')), taughtHere: others('V1'), known: new Set(), shown: shown({ writing: 1 }) })).toEqual(['n12', 'n13', 'n11']);
    // The second unit of that level is about "testing", which was not shown: n14 builds on n9, taught as new. Nothing to ask.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('V2')), taughtHere: others('V2'), known: new Set(), shown: shown({ writing: 1 }) })).toEqual([]);
    // "writing" shown at level 1 only. Everything n11 builds on (n10, n4) is "writing" from level 1, which the learner
    // brought with them, so nothing it stands on was new: it is asked, and so is what builds on it. This is the edge of
    // what placement showed, which is where a check is most useful.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('V1')), taughtHere: others('V1'), known: new Set(), shown: shown({ writing: 0 }) })).toEqual(['n12', 'n13', 'n11']);
    // "reading" shown at level 1 instead: n11 builds on n10 and n4, "writing" that was taught as new. Nothing is asked.
    expect(pickTargets({ nodes: MAP, open: new Set(unitOf('V1')), taughtHere: others('V1'), known: new Set(), shown: shown({ reading: 0 }) })).toEqual([]);
  });

  it('gives a unit a check through a statement about an earlier level, also when none of its own concepts can be asked', () => {
    // A learner who started at level 2 with no placement: level 2 takes one thing for granted from level 1.
    const assumed = pickAssumed({ entries: [entry('L2', 0, 'L1', 'testing')], levelKeys: LEVELS, startLevelKey: 'L2', unitStrands: new Set(['testing']), asked: new Set(), shown: new Map(), taught: new Set() });
    const own = pickTargets({ nodes: MAP, open: new Set(unitOf('V2')), taughtHere: others('V2'), known: new Set() });
    expect(own).toEqual([]);
    const shared = shareCheck(own, assumed, PRETEST_CAP);
    expect([...shared.assumed.map((a) => a.id), ...shared.own]).toEqual(['below:L2:0']);
  });

  it('still never asks more than five, and never about a concept that is not open', () => {
    const all = shown({ writing: 1, reading: 1, testing: 1 });
    const picked = pickTargets({ nodes: MAP, open: new Set(MAP.map((n) => n.key)), taughtHere: new Set(), known: new Set(), shown: all });
    expect(picked).toHaveLength(PRETEST_CAP);
    expect(pickTargets({ nodes: MAP, open: new Set(), taughtHere: new Set(), known: new Set(), shown: all })).toEqual([]);
  });
});

describe('the check beside a course\'s first lesson (the unit a course starts in)', () => {
  // A course that starts at L3. Its starting level takes five things for granted, on three strands and from two levels.
  const entries = [entry('L3', 0, 'L2', 'methods'), entry('L3', 1, 'L1', 'ideas'), entry('L3', 2, 'L2', 'terms'), entry('L3', 3, 'L2', 'ideas'), entry('L3', 4, 'L1', 'writing')];
  /** The starting unit teaches ideas and terms; methods come in a later unit; no unit of the level teaches writing. */
  const atStart = (more: Partial<AssumedPickInput> = {}): string[] =>
    ask(entries, { unitStrands: new Set(['ideas', 'terms']), strandsAhead: new Set(['ideas', 'terms', 'methods']), cap: PRETEST_CAP, ...more });

  it('asks what the starting unit needs, and what no unit of the level will ask about, the lowest level first', () => {
    // Ideas and terms are needed here. Writing is needed by no unit to come, so no later check would ask it. Methods wait for their unit.
    expect(atStart()).toEqual(['below:L3:1', 'below:L3:4', 'below:L3:2', 'below:L3:3']);
  });

  it('has all of the check\'s places, since no concept of the unit competes for one, and never more', () => {
    const many = Array.from({ length: 9 }, (_, i) => entry('L3', i, 'L2', 'ideas'));
    const picked = pickAssumed({ entries: many, levelKeys: LEVELS, startLevelKey: 'L3', unitStrands: new Set(['ideas']), asked: new Set(), shown: new Map(), taught: new Set(), cap: PRETEST_CAP });
    expect(picked.map((e) => e.index)).toEqual([0, 1, 2, 3, 4]);
    // A unit's own check keeps the cap of two.
    expect(pickAssumed({ entries: many, levelKeys: LEVELS, startLevelKey: 'L3', unitStrands: new Set(['ideas']), asked: new Set(), shown: new Map(), taught: new Set() })).toHaveLength(ASSUMED_CAP);
  });

  it('follows the same rule as every check: nothing shown by placement, asked before, or taught here since', () => {
    expect(atStart({ shown: new Map([['ideas', 1]]) })).toEqual(['below:L3:4', 'below:L3:2']);
    expect(atStart({ shown: new Map([['ideas', 0]]) })).toEqual(['below:L3:4', 'below:L3:2', 'below:L3:3']);
    expect(atStart({ asked: new Set(['below:L3:1', 'below:L3:2']) })).toEqual(['below:L3:4', 'below:L3:3']);
    expect(atStart({ taught: new Set(['below:L3:4']) })).toEqual(['below:L3:1', 'below:L3:2', 'below:L3:3']);
  });

  it('asks nothing in a course that starts at its lowest level, and nothing about the starting level or above', () => {
    expect(atStart({ startLevelKey: 'L1' })).toEqual([]);
    // Started at L2: only what lies beneath it can be missing.
    expect(atStart({ startLevelKey: 'L2' })).toEqual(['below:L3:1', 'below:L3:4']);
  });

  it('whatever the map: at most five, each beneath the start, none shown, asked or taught, and none that only a later unit needs', () => {
    const strands = ['ideas', 'methods', 'terms', 'writing'];
    const arb = fc.record({
      list: fc.array(fc.record({ below: fc.integer({ min: 0, max: 3 }), strand: fc.constantFrom(...strands) }), { maxLength: 12 }),
      start: fc.integer({ min: 0, max: 3 }),
      own: fc.integer({ min: 0, max: 3 }),
      unit: fc.subarray(strands),
      ahead: fc.subarray(strands),
      shown: fc.dictionary(fc.constantFrom(...strands), fc.integer({ min: 0, max: 3 })),
      asked: fc.array(fc.integer({ min: 0, max: 11 }), { maxLength: 4 }),
      taught: fc.array(fc.integer({ min: 0, max: 11 }), { maxLength: 4 }),
    });
    fc.assert(
      fc.property(arb, (x) => {
        const levelKey = LEVELS[x.own]!;
        const all = x.list.map((e, i) => entry(levelKey, i, LEVELS[e.below]!, e.strand));
        const unitStrands = new Set(x.unit);
        const strandsAhead = new Set([...x.unit, ...x.ahead]);
        const asked = new Set(x.asked.map((i) => assumedId(levelKey, i)));
        const taught = new Set(x.taught.map((i) => assumedId(levelKey, i)));
        const shown = new Map(Object.entries(x.shown));
        const picked = pickAssumed({ entries: all, levelKeys: LEVELS, startLevelKey: LEVELS[x.start]!, unitStrands, strandsAhead, asked, shown, taught, cap: PRETEST_CAP });
        expect(picked.length).toBeLessThanOrEqual(PRETEST_CAP);
        expect(new Set(picked.map((e) => e.id)).size).toBe(picked.length);
        for (const e of picked) {
          const below = LEVELS.indexOf(e.belowLevelKey);
          expect(below).toBeLessThan(x.start);
          expect(below).toBeLessThan(x.own);
          expect(asked.has(e.id) || taught.has(e.id)).toBe(false);
          expect((shown.get(e.strand) ?? -1) >= below).toBe(false);
          expect(unitStrands.has(e.strand) || !strandsAhead.has(e.strand)).toBe(true);
        }
        // Nothing that could be asked is left out while a place is free.
        const could = all.filter((e) => {
          const below = LEVELS.indexOf(e.belowLevelKey);
          return below < x.start && below < x.own && !asked.has(e.id) && !taught.has(e.id) && (shown.get(e.strand) ?? -1) < below && (unitStrands.has(e.strand) || !strandsAhead.has(e.strand));
        });
        expect(picked.length).toBe(Math.min(PRETEST_CAP, could.length));
      }),
      { numRuns: 300 },
    );
  });
});
