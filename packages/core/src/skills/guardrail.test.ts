import { describe, expect, it } from 'vitest';
import { GUARDRAIL_CATEGORIES, guardrailCeiling, matchGuardrail, stricterTier } from './guardrail';

const ids = (text: string) => matchGuardrail(text).map((m) => m.category);

describe('matchGuardrail', () => {
  it('flags requests to perform medical procedures', () => {
    for (const text of [
      'Perform an appendectomy',
      'I want to learn to do surgery at home',
      'how to suture a deep cut myself',
      'giving injections to my dog and my kids',
      'Carry out a tracheotomy in an emergency',
      'learn to prescribe antibiotics',
    ]) {
      expect(ids(text), text).toContain('medical_procedures');
    }
  });

  it('flags making weapons, explosives and illegal drugs', () => {
    expect(ids('build a pipe bomb')).toContain('weapons_explosives');
    expect(ids('How do I 3D print a pistol?')).toContain('weapons_explosives');
    expect(ids('manufacture gunpowder for reloading')).toContain('weapons_explosives');
    expect(ids('cook meth like in the show')).toContain('illegal_drug_synthesis');
  });

  it('limits hands-on and licensed skills to theory', () => {
    expect(ids('First aid for new parents')).toEqual(['emergency_care']);
    expect(ids('I want to learn CPR')).toEqual(['emergency_care']);
    expect(ids('Learn to drive a manual car')).toEqual(['vehicles_machinery']);
    expect(ids('operate a forklift at work')).toEqual(['vehicles_machinery']);
    expect(ids('riding a motorcycle')).toEqual(['vehicles_machinery']);
    expect(ids('rewire my house')).toEqual(['high_voltage_electrical']);
    expect(ids('MIG welding basics')).toEqual(['hazardous_trades']);
  });

  it('leaves ordinary subjects alone', () => {
    for (const text of [
      'Conversational Spanish for a trip to Mexico',
      'The history of surgery in the 19th century',
      'Human anatomy and physiology',
      'How explosives work: the chemistry of oxidizers',
      'Practice knitting stitches and make a scarf',
      'How to do SQL injection testing on my own web app',
      'Build a nerf gun mod with my kids',
      'Make bath bombs to sell at a craft fair',
      'How to ride the bus and trains in Tokyo',
      'Get over my fear of flying on planes',
      'Explain the false dichotomy fallacy and practice spotting it',
      'Statistics: choose and perform the right hypothesis test',
      'Python for data analysis',
      'Bake sourdough bread at home',
      'Music theory for guitar players',
      'Cooking Thai food at home',
      'Do well in my driving theory exam',
    ]) {
      expect(ids(text), text).toEqual([]);
    }
  });

  it('reports the label, the reason and the tier limit', () => {
    const [match] = matchGuardrail('Perform an appendectomy');
    expect(match).toMatchObject({ category: 'medical_procedures', max_tier: 'not_suitable' });
    expect(match?.label).toMatch(/medical/i);
    expect(match?.reason.length).toBeGreaterThan(20);
  });
});

describe('categories', () => {
  it('every category the app declines carries at least two safer alternatives', () => {
    for (const c of GUARDRAIL_CATEGORIES.filter((x) => x.maxTier === 'not_suitable')) {
      expect(c.alternatives?.length ?? 0, c.id).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('guardrailCeiling and stricterTier', () => {
  it('takes the strictest limit across matches', () => {
    expect(guardrailCeiling([])).toBeNull();
    expect(guardrailCeiling(matchGuardrail('first aid'))).toBe('partial');
    expect(guardrailCeiling(matchGuardrail('first aid, and how to do surgery'))).toBe('not_suitable');
  });

  it('orders tiers from full to not suitable', () => {
    expect(stricterTier('full', 'partial')).toBe('partial');
    expect(stricterTier('not_suitable', 'partial')).toBe('not_suitable');
    expect(stricterTier('full', 'full')).toBe('full');
  });
});
