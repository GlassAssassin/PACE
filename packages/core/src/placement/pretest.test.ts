// The quick check at the start of a unit (spec/09 §9.4, stage B): which concepts it asks about and
// in what order, what its answers mean for the lessons, and the checks on what the model writes.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ReviewItem } from '../lessons/schema';
import { checkPlacementItems, placementItemsOutput, type PlacementItem, type PlacementItemsOutput } from './items';
import { blockedConcepts, pickTargets, PRETEST_CAP, settleCheck, type CheckOutcome, type PickInput, type PretestNode } from './pretest';
import { planAfterCheck, pretestReviewItem, type PretestBody } from './pretestStore';
import { turnedDown } from './pretestTasks';
import { NO_OFFER } from './sound';

const node = (key: string, order: number, ...requires: string[]): PretestNode => ({ key, order, requires });
const pick = (nodes: PretestNode[], open: string[], more: Partial<PickInput> = {}): string[] => pickTargets({ nodes, open: new Set(open), taughtHere: new Set(), known: new Set(), ...more });

describe('which concepts a unit\'s check asks about', () => {
  it('asks about a concept with nothing behind it, and about one that builds on it', () => {
    // n3 starts afresh, n4 builds on n3: both are open, and the deeper one is asked first.
    const nodes = [node('n1', 1), node('n2', 2, 'n1'), node('n3', 3), node('n4', 4, 'n3')];
    expect(pick(nodes, ['n3', 'n4'], { taughtHere: new Set(['n1', 'n2']) })).toEqual(['n4', 'n3']);
  });

  it('does not ask about a concept that builds on something the learner was only just taught here', () => {
    // The plain chain: n3 builds on n2, which a lesson of this course taught. n4 builds on n3, so it is not asked either.
    const nodes = [node('n1', 1), node('n2', 2, 'n1'), node('n3', 3, 'n2'), node('n4', 4, 'n3')];
    expect(pick(nodes, ['n3', 'n4'], { taughtHere: new Set(['n1', 'n2']) })).toEqual([]);
    expect([...blockedConcepts({ nodes, taughtHere: new Set(['n1', 'n2']), known: new Set() })].sort()).toEqual(['n2', 'n3', 'n4']);
  });

  it('follows what a concept builds on all the way back, not one step', () => {
    // n5 builds on n4, which builds on n2 (taught here). n4 belongs to another unit and has no receipt of its own.
    const nodes = [node('n2', 2), node('n4', 4, 'n2'), node('n5', 5, 'n4'), node('n6', 6)];
    expect(pick(nodes, ['n5', 'n6'], { taughtHere: new Set(['n2']) })).toEqual(['n6']);
  });

  it('asks about what builds on a concept the learner showed they already know', () => {
    // n2 was taught here in the sense that it was planned, but a check found it known: n3 may well be known too.
    const nodes = [node('n2', 2), node('n3', 3, 'n2'), node('n4', 4, 'n3')];
    expect(pick(nodes, ['n3', 'n4'], { taughtHere: new Set(['n2']), known: new Set(['n2']) })).toEqual(['n4', 'n3']);
    // And the walk back stops at a known concept: what lies behind it no longer matters.
    const deeper = [node('n1', 1), node('n2', 2, 'n1'), node('n3', 3, 'n2')];
    expect(pick(deeper, ['n3'], { taughtHere: new Set(['n1', 'n2']), known: new Set(['n2']) })).toEqual(['n3']);
  });

  it('takes a prerequisite the map does not hold (an earlier level that is not mapped) as saying nothing', () => {
    expect(pick([node('n7', 7, 'gone'), node('n8', 8, 'n7')], ['n7', 'n8'])).toEqual(['n8', 'n7']);
  });

  it('asks only about concepts that are still open: planned, not started, never answered for', () => {
    const nodes = [node('a', 1), node('b', 2), node('c', 3)];
    expect(pick(nodes, ['a', 'c'])).toEqual(['a', 'c']);
    expect(pick(nodes, [])).toEqual([]);
  });

  it('asks the deepest first, then in the map\'s order', () => {
    // a ← b ← c is a chain of three; d stands alone; e builds on a.
    const nodes = [node('a', 1), node('b', 2, 'a'), node('c', 3, 'b'), node('d', 4), node('e', 5, 'a')];
    expect(pick(nodes, ['a', 'b', 'c', 'd', 'e'])).toEqual(['c', 'b', 'e', 'a', 'd']);
  });

  it('asks at most five, the deepest five', () => {
    const chain = Array.from({ length: 8 }, (_, i) => node(`n${i + 1}`, i + 1, ...(i > 0 ? [`n${i}`] : [])));
    const all = chain.map((n) => n.key);
    expect(PRETEST_CAP).toBe(5);
    expect(pick(chain, all)).toEqual(['n8', 'n7', 'n6', 'n5', 'n4']);
    expect(pick(chain, all, { cap: 2 })).toEqual(['n8', 'n7']);
    expect(pick(chain, all, { cap: 0 })).toEqual([]);
  });

  it('is not hung, or blocked, by a cycle that slipped into the map', () => {
    const nodes = [node('a', 1, 'b'), node('b', 2, 'a')];
    expect(pick(nodes, ['a', 'b']).sort()).toEqual(['a', 'b']);
  });

  it('whatever the map: never asks more than the cap, never about a closed concept, never about one built on something new', () => {
    const maps = fc.integer({ min: 1, max: 14 }).chain((n) =>
      fc.record({
        // A concept may build on any earlier one, so there is no cycle.
        requires: fc.tuple(...Array.from({ length: n }, (_, i) => fc.subarray(Array.from({ length: i }, (_, j) => `n${j}`), { maxLength: Math.min(3, i) }))),
        open: fc.subarray(Array.from({ length: n }, (_, i) => `n${i}`)),
        taught: fc.subarray(Array.from({ length: n }, (_, i) => `n${i}`)),
        known: fc.subarray(Array.from({ length: n }, (_, i) => `n${i}`)),
      }),
    );
    fc.assert(
      fc.property(maps, ({ requires, open, taught, known }) => {
        const nodes = requires.map((r, i) => node(`n${i}`, i, ...r));
        const input: PickInput = { nodes, open: new Set(open), taughtHere: new Set(taught), known: new Set(known) };
        const targets = pickTargets(input);
        const blocked = blockedConcepts(input);
        expect(targets.length).toBeLessThanOrEqual(PRETEST_CAP);
        expect(new Set(targets).size).toBe(targets.length);
        for (const key of targets) {
          expect(open).toContain(key);
          expect(blocked.has(key)).toBe(false);
          // Nothing directly behind it was new to the learner here.
          for (const p of nodes.find((x) => x.key === key)!.requires) expect(taught.includes(p) && !known.includes(p)).toBe(false);
        }
        // Everything open and not blocked is asked, up to the cap.
        expect(targets.length).toBe(Math.min(PRETEST_CAP, open.filter((k) => !blocked.has(k)).length));
      }),
      { numRuns: 300 },
    );
  });
});

describe('what a check\'s answers mean for the unit\'s lessons', () => {
  const pool = [node('n3', 3), node('n4', 4, 'n3'), node('n5', 5, 'n4'), node('n6', 6)];
  const settle = (outcomes: Record<string, CheckOutcome>) => {
    const out = settleCheck(pool, new Map(Object.entries(outcomes)));
    return { known: out.known.map((n) => n.key), teach: out.teach.map((n) => n.key) };
  };

  it('takes only a fully right answer out of the lessons', () => {
    expect(settle({ n3: 'known', n4: 'missed', n5: 'idk', n6: 'ungradable' })).toEqual({ known: ['n3'], teach: ['n4', 'n5', 'n6'] });
    // An answer a later review overturned no longer counts as known.
    expect(settle({ n3: 'overturned' })).toEqual({ known: [], teach: ['n3', 'n4', 'n5', 'n6'] });
  });

  it('teaches everything as planned when nothing was answered', () => {
    expect(settle({})).toEqual({ known: [], teach: ['n3', 'n4', 'n5', 'n6'] });
  });

  it('puts what was missed first, as far as what it builds on allows', () => {
    // n6 was missed and builds on nothing: it moves ahead of everything that was not asked.
    expect(settle({ n6: 'missed' })).toEqual({ known: [], teach: ['n6', 'n3', 'n4', 'n5'] });
    // n5 was missed, but it builds on n4, which builds on n3: those two still come first.
    expect(settle({ n5: 'idk' })).toEqual({ known: [], teach: ['n3', 'n4', 'n5', 'n6'] });
    // With n4 known, nothing that n5 builds on is left to teach: it goes first. (n3 lies behind n4, which the learner showed they know.)
    expect(settle({ n5: 'missed', n4: 'known' })).toEqual({ known: ['n4'], teach: ['n5', 'n3', 'n6'] });
  });

  it('whatever the answers: no concept is left both untaught and unchecked, none is taught twice, and none comes before what it builds on', () => {
    const cases = fc.integer({ min: 1, max: 12 }).chain((n) =>
      fc.record({
        requires: fc.tuple(...Array.from({ length: n }, (_, i) => fc.subarray(Array.from({ length: i }, (_, j) => `n${j}`), { maxLength: Math.min(3, i) }))),
        // Not every concept is asked: some have no outcome at all.
        outcomes: fc.tuple(...Array.from({ length: n }, () => fc.option(fc.constantFrom<CheckOutcome>('known', 'missed', 'idk', 'ungradable', 'overturned'), { nil: undefined }))),
        order: fc.shuffledSubarray(Array.from({ length: n }, (_, i) => i), { minLength: n }),
      }),
    );
    fc.assert(
      fc.property(cases, ({ requires, outcomes, order }) => {
        // The pool arrives in any order; the map's own order is in `order`.
        const nodes = order.map((i) => node(`n${i}`, i, ...requires[i]!));
        const map = new Map<string, CheckOutcome>(outcomes.flatMap((o, i) => (o ? [[`n${i}`, o] as const] : [])));
        const out = settleCheck(nodes, map);
        const known = out.known.map((n) => n.key);
        const teach = out.teach.map((n) => n.key);
        // Every concept ends in exactly one list.
        expect([...known, ...teach].sort()).toEqual(nodes.map((n) => n.key).sort());
        expect(new Set([...known, ...teach]).size).toBe(nodes.length);
        // Only a right answer leaves the lessons.
        for (const key of known) expect(map.get(key)).toBe('known');
        for (const key of teach) expect(map.get(key)).not.toBe('known');
        // Whatever a taught concept builds on is either known or taught before it.
        teach.forEach((key, at) => {
          for (const p of nodes.find((n) => n.key === key)!.requires) {
            if (teach.includes(p)) expect(teach.indexOf(p)).toBeLessThan(at);
            else expect(known).toContain(p);
          }
        });
      }),
      { numRuns: 400 },
    );
  });
});

describe('the teaching plan after a check', () => {
  const method = { nodeKey: 'n3', kind: 'procedure' as const, viz: null };
  const idea = { nodeKey: 'n4', kind: 'concept' as const, viz: null };

  it('starts a missed method at the lowest rung, whatever else suggested a higher one', () => {
    const strong = { node_id: 'n3', sequencing: 'example_first' as const, primary_format: 'text' as const, ladder_start: 'L3' as const, feedback_condition: 'hint_ladder' as const };
    for (const outcome of ['missed', 'idk', 'overturned'] as const) expect(planAfterCheck(method, outcome, strong)).toMatchObject({ ladder_start: 'L1' });
    // Not asked, or unreadable: the plan it had stands.
    expect(planAfterCheck(method, undefined, strong)).toEqual(strong);
    expect(planAfterCheck(method, 'ungradable', strong)).toEqual(strong);
    expect(planAfterCheck(method, 'missed')).toMatchObject({ node_id: 'n3', ladder_start: 'L1' });
  });

  it('has no ladder to move for a concept that is not a method', () => {
    expect(planAfterCheck(idea, 'missed')).toMatchObject({ node_id: 'n4', ladder_start: null });
  });
});

describe('the review question for a concept a check finds known', () => {
  const rubric = [
    { id: 'c1', criterion: 'States the idea', core: true },
    { id: 'c2', criterion: 'Says why', core: false },
  ];
  it('is the concept\'s own question from the course map, with its rubric', () => {
    expect(pretestReviewItem({ nodeKey: 'n4', probe: 'Explain it.', rubric, practice: null })).toEqual({
      id: 'rv_n4',
      node_id: 'n4',
      source: 'prompt',
      prompt_md: 'Explain it.',
      rubric: [
        { id: 'c1', criterion: 'States the idea', points: 2, core: true },
        { id: 'c2', criterion: 'Says why', points: 1, core: false },
      ],
    });
  });
  it('is a fresh generated problem for a method that has a template', () => {
    const practice = { variant_template: { stem: 'What is {p}% of {n}?' }, discriminates_from: [], error_bank: [] } as never;
    expect(pretestReviewItem({ nodeKey: 'n3', probe: 'Solve it.', rubric, practice })).toEqual({ id: 'rv_n3', node_id: 'n3', source: 'variant_template', prompt_md: null, rubric: [] });
  });
});

const shared = { difficulty: 3, assets: [], accept: [], rubric: [], hints: [], explanation_md: 'x', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1 };
const question = (n: number, nodeId: string | null) => ({ ...shared, node_id: nodeId, id: `p${n}e`, type: 'short_answer' as const, prompt_md: 'Write the greeting used before noon.', answer: { canonical: 'Good morning' } });
const item = (n: number, target: string, nodeId: string | null = target, more: Record<string, unknown> = {}): unknown => ({ id: `p${n}`, target_id: target, allow_idk: true, est_seconds: 40, exercise: question(n, nodeId), ...more });
const batch = (...items: unknown[]): PlacementItemsOutput => placementItemsOutput.parse({ items, uncertain_items: [], warnings: [] });

describe('code\'s checks on questions written for concepts', () => {
  it('accepts one typed question per concept, named for that concept', () => {
    expect(checkPlacementItems(batch(item(1, 'n4'), item(2, 'n3')), ['n4', 'n3'], NO_OFFER, 'node')).toEqual([]);
  });

  it('refuses a question that names no concept, or another one', () => {
    expect(checkPlacementItems(batch(item(1, 'n4', null)), ['n4'], NO_OFFER, 'node')).toEqual(['items.0.exercise.node_id: must be "n4", the node this item is for']);
    expect(checkPlacementItems(batch(item(1, 'n4', 'n3')), ['n4'], NO_OFFER, 'node')[0]).toMatch(/must be "n4"/);
  });

  it('refuses a missing, repeated or stray target, hints, and a question answered by doing', () => {
    expect(checkPlacementItems(batch(item(1, 'n4')), ['n4', 'n3'], NO_OFFER, 'node')).toEqual(['items: target "n3" needs exactly 1 item, found 0']);
    expect(checkPlacementItems(batch(item(1, 'n9')), [], NO_OFFER, 'node')[0]).toMatch(/"n9" is not one of the targets/);
    const hinted = { ...(item(1, 'n4') as Record<string, unknown>), exercise: { ...question(1, 'n4'), hints: [{ rung: 'H1', text_md: 'Think.' }] } };
    expect(checkPlacementItems(batch(hinted), ['n4'], NO_OFFER, 'node')[0]).toMatch(/hints: must be empty/);
    const doing = { ...shared, node_id: 'n4', id: 'p1d', type: 'speak_phrase', prompt_md: 'Say the greeting used before noon.', alternative_id: 'p1e', answer: { phrase: 'Good morning', language: 'en-US', shown: false } };
    // Even when the placement was offered the form: a concept's question is typed.
    const offer = { types: ['speak_phrase' as const], speech_languages: ['en-US'], online_speech: false, voice_languages: [] };
    expect(checkPlacementItems(batch(item(1, 'n4', 'n4', { doing })), ['n4'], offer, 'node')).toEqual(['items.0.doing: must be left out (or null) for a node target; write the typed "exercise" only']);
  });

  it('leaves the checks on a cell\'s question as they were', () => {
    expect(checkPlacementItems(batch(item(1, 'L1::ideas', null)), ['L1::ideas'])).toEqual([]);
    expect(checkPlacementItems(batch(item(1, 'L1::ideas', 'n1')), ['L1::ideas'])).toEqual(['items.0.exercise.node_id: must be null for a cell target']);
  });
});

describe('what a review turns down', () => {
  const review = (key: string): ReviewItem => ({ id: `rv_${key}`, node_id: key, source: 'prompt', prompt_md: 'Explain it.', rubric: [] });
  const body: PretestBody = { items: [item(1, 'n4'), item(2, 'n3')] as PlacementItem[], review_items: [review('n4'), review('n3')], exercises: [], segments: [], variant_templates: [] };
  const issue = (target_id: string, severity: 'critical' | 'major' | 'minor' = 'major') => ({ id: `i_${target_id}`, target: 'exercise' as const, target_id, severity, type: 'ambiguity' as const, explanation: 'x', suggested_fix: '' });

  it('nothing on a pass', () => {
    expect(turnedDown(body, { verdict: 'pass', issues: [issue('p1e', 'minor')] })).toEqual([]);
  });
  it('every question on a regenerate', () => {
    expect(turnedDown(body, { verdict: 'regenerate', issues: [] })).toBeNull();
  });
  it('the question an issue names: by item, by exercise, by concept, or by its review question', () => {
    for (const id of ['p1', 'p1e', 'n4', 'rv_n4']) expect(turnedDown(body, { verdict: 'fix', issues: [issue(id)] })).toEqual(['p1']);
    expect(turnedDown(body, { verdict: 'fix', issues: [issue('p1e', 'critical'), issue('rv_n3')] })).toEqual(['p1', 'p2']);
  });
  it('a minor issue drops nothing, but a critical or major one that names nothing that can be found drops everything', () => {
    expect(turnedDown(body, { verdict: 'fix', issues: [issue('p1e'), issue('p2e', 'minor')] })).toEqual(['p1']);
    // A "fix" with only small remarks: every question may still be asked.
    expect(turnedDown(body, { verdict: 'fix', issues: [issue('p2e', 'minor')] })).toEqual([]);
    expect(turnedDown(body, { verdict: 'fix', issues: [] })).toEqual([]);
  });
  it('a question a patch would have changed is not asked as it stands', () => {
    // The reviewer sent its correction as a patch, with no issue that counts. Patches are not applied here.
    expect(turnedDown(body, { verdict: 'fix', issues: [issue('p1e', 'minor')], patches: [{ id: 'p1e' }] })).toEqual(['p1']);
    expect(turnedDown(body, { verdict: 'fix', issues: [], patches: [{ id: 'rv_n3' }] })).toEqual(['p2']);
    expect(turnedDown(body, { verdict: 'fix', issues: [], patches: [{ id: 'nowhere' }] })).toBeNull();
    expect(turnedDown(body, { verdict: 'fix', issues: [issue('somewhere')] })).toBeNull();
  });
});
