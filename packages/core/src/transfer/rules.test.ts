import { describe, expect, it } from 'vitest';
import { DAY_MS } from '../scheduling/fsrs';
import { checkTransferBody, transferBlocked, transferExercise, TRANSFER_EVERY_DAYS, TRANSFER_MIN_RECALLS, TRANSFER_MIN_STABILITY_DAYS, type TransferBody, type TransferCandidate } from './rules';

const NOW = Date.parse('2030-06-01T12:00:00.000Z');
const ok: TransferCandidate = { hasProbe: true, retired: false, stabilityDays: 30, suspended: false, recalledReviews: 3, lastTransferAt: null };
const blocked = (over: Partial<TransferCandidate>) => transferBlocked({ ...ok, ...over }, NOW);

describe('transferBlocked', () => {
  it('keeps the spec’s three numbers', () => {
    expect([TRANSFER_MIN_STABILITY_DAYS, TRANSFER_MIN_RECALLS, TRANSFER_EVERY_DAYS]).toEqual([21, 3, 30]);
  });
  it('allows a question once the memory is settled and recalled three times', () => {
    expect(blocked({})).toBeNull();
  });
  it('needs a question, a live node and a live card', () => {
    expect(blocked({ hasProbe: false })).toBe('no_question');
    expect(blocked({ retired: true })).toBe('retired');
    expect(blocked({ stabilityDays: null })).toBe('no_card');
    expect(blocked({ suspended: true })).toBe('no_card');
  });
  it('needs stability of more than 21 days: exactly 21 is not enough', () => {
    expect(blocked({ stabilityDays: 21 })).toBe('not_stable');
    expect(blocked({ stabilityDays: 21.01 })).toBeNull();
    expect(blocked({ stabilityDays: 3 })).toBe('not_stable');
  });
  it('needs three full recalls', () => {
    expect(blocked({ recalledReviews: 2 })).toBe('too_few_recalls');
    expect(blocked({ recalledReviews: 0 })).toBe('too_few_recalls');
  });
  it('asks a node at most once in thirty days', () => {
    expect(blocked({ lastTransferAt: NOW - 29 * DAY_MS })).toBe('asked_recently');
    expect(blocked({ lastTransferAt: NOW - 1 })).toBe('asked_recently');
    expect(blocked({ lastTransferAt: NOW - 30 * DAY_MS })).toBeNull();
    expect(blocked({ lastTransferAt: NOW - 200 * DAY_MS })).toBeNull();
  });
  it('rests a node for the same thirty days after a "not now"', () => {
    expect(blocked({ lastSkippedAt: NOW - 1 })).toBe('skipped_recently');
    expect(blocked({ lastSkippedAt: NOW - 29 * DAY_MS })).toBe('skipped_recently');
    expect(blocked({ lastSkippedAt: NOW - 30 * DAY_MS })).toBeNull();
    expect(blocked({ lastSkippedAt: null })).toBeNull();
    expect(blocked({ lastSkippedAt: undefined })).toBeNull();
    // An answer inside the window is named first; either one alone is enough to wait.
    expect(blocked({ lastTransferAt: NOW - 5 * DAY_MS, lastSkippedAt: NOW - 2 * DAY_MS })).toBe('asked_recently');
    expect(blocked({ lastTransferAt: NOW - 90 * DAY_MS, lastSkippedAt: NOW - 2 * DAY_MS })).toBe('skipped_recently');
    // A skip changes nothing else: an unsettled memory is still the reason given.
    expect(blocked({ stabilityDays: 3, lastSkippedAt: NOW - 1 })).toBe('not_stable');
  });
});

describe('the transfer item', () => {
  const node = { nodeKey: 'n4', claim: 'Percent means per hundred.', transferProbe: 'A recipe serves 4. How would you scale it for 6, and why?', rubric: [{ id: 'c1', criterion: 'Uses the idea', core: true }, { id: 'c2', criterion: 'Says why', core: false }] };

  it('is the node’s own question, judged by the node’s own rubric, with no hints', () => {
    const e = transferExercise(node);
    expect(e).toMatchObject({ id: 't1', node_id: 'n4', type: 'free_response', prompt_md: node.transferProbe, hints: [] });
    expect(e.rubric).toEqual([{ id: 'c1', criterion: 'Uses the idea', points: 2, core: true }, { id: 'c2', criterion: 'Says why', points: 1, core: false }]);
    expect(checkTransferBody({ exercises: [e], review_items: [] }, 'n4')).toEqual([]);
  });

  it('is refused by code when it has no core criterion, hints, another node or a link off the allowlist', () => {
    const body = (change: (e: any) => void): TransferBody => {
      const e = structuredClone(transferExercise(node)) as any;
      change(e);
      return { exercises: [e], review_items: [] };
    };
    expect(checkTransferBody(body((e) => e.rubric.forEach((r: any) => (r.core = false))), 'n4').join('\n')).toMatch(/exactly one criterion must be core/);
    expect(checkTransferBody(body((e) => (e.hints = [{ rung: 'H1', text_md: 'Think.' }])), 'n4').join('\n')).toMatch(/no hints/);
    expect(checkTransferBody(body((e) => (e.node_id = 'n5')), 'n4').join('\n')).toMatch(/may not change/);
    expect(checkTransferBody(body((e) => (e.prompt_md = 'Read https://example.com first.')), 'n4').join('\n')).toMatch(/allowlisted/);
    expect(checkTransferBody({ exercises: [], review_items: [] }, 'n4')).toEqual(['exercises: a transfer item is one written question, with at most one sound or picture form of it']);
  });
});
