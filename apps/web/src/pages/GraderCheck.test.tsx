import { afterAll, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import type { OwnerMarkItemDto, OwnerMarksDto, OwnerMarksStateDto } from '@pace/core';
import { GraderCheckPage } from './GraderCheck';

vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: () => null }); });
afterAll(() => vi.unstubAllGlobals());

/** The page as first drawn from what the server sent. Nothing is fetched. */
function page(data: OwnerMarksDto): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['owner-marks'], data);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/settings/grader-check']}>
        <GraderCheckPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const item = (sid: string, extra: Partial<OwnerMarkItemDto> = {}): OwnerMarkItemDto => ({
  sid, set: 'exam', subject: 'cooking', claim: null, questionMd: `Question of ${sid}?`, answerKeyMd: 'The key.', answer: `Answer of ${sid}.`,
  rubric: [{ criterion: 'The first point.', points: 2, core: true }, { criterion: 'The second point.', points: 1, core: false }, { criterion: 'The third point.', points: 1, core: false }],
  mark: null, reveal: null, ...extra,
});
const state = (items: OwnerMarkItemDto[] | null, extra: Partial<OwnerMarksStateDto> = {}): OwnerMarksStateDto => ({
  available: true, marksFile: 'evals/marks/owner-marks.jsonl', sampleSize: 24, goldAnswers: 224, unmarked: 224,
  sample: items && { id: 1, items, marked: items.filter((i) => i.mark).length, finished: items.every((i) => i.mark) },
  summary: { marked: 0, cantJudge: 0, counted: 0, agree: 0, differ: 0, flagged: 0 }, ...extra,
});
const marked = (sid: string): OwnerMarkItemDto =>
  item(sid, {
    mark: { first: 'lapsed', current: 'lapsed', note: 'My reason.', changes: 0, flagged: false, flagNote: '', canFlag: true },
    reveal: { gold: 'partial', rationale: `The gold reason of ${sid}.`, caseType: 'precise-error', disputed: null, grader: ['lapsed', 'partial'], stale: false },
  });

describe('the page for marking the grader’s test answers', () => {
  it('in a copy of PACE with no test answers shows one plain line and nothing else', () => {
    const line = 'This copy of PACE has no grader test answers (no evals folder), so there is nothing to mark here.';
    const markup = page({ available: false, reason: 'no_gold', message: line });
    expect(markup).toBe(`<p class="max-w-2xl text-[17px]" data-testid="gc-unavailable">${line}</p>`);
  });

  it('says so, under its own heading, when the marks file cannot be read', () => {
    const markup = page({ available: false, reason: 'damaged', message: 'Line 4 of the marks file is not valid JSON.' });
    expect(markup).toContain('Check the grader by hand');
    expect(markup).toContain('Line 4 of the marks file is not valid JSON.');
    expect(markup).not.toContain('data-testid="gc-start"');
  });

  it('before a sample is started explains what will happen and offers to start', () => {
    const markup = page(state(null));
    expect(markup).toContain('data-testid="gc-start"');
    expect(markup).toContain('No AI is used here and nothing is sent anywhere.');
    expect(markup).not.toContain('data-testid="gc-form"');
  });

  it('shows an answer to mark with its question, rubric, key and answer, and no gold grade', () => {
    const markup = page(state([item('a'), item('b')]));
    for (const shown of ['Answer 1 of 2', 'Question of a?', 'The first point.', 'Most important', '2 points', 'The key.', 'Answer of a.', 'Got it', 'Partly there', 'Not yet', 'I can’t judge this one']) expect(markup).toContain(shown);
    expect(markup.match(/type="radio"/g)).toHaveLength(4);
    expect(markup).not.toMatch(/Gold grade|The reason the gold set gives|Kind of case|gc-reveal|gc-flag/);
    // Saving is not offered until one of the four is picked.
    expect(markup.match(/<button[^>]*data-testid="gc-save"[^>]*>/)?.[0]).toMatch(/\sdisabled/);
  });

  it('opens on the first answer without a mark, and shows the gold grade only on an answer that has one', () => {
    const resumed = page(state([marked('a'), item('b')]));
    expect(resumed).toContain('Answer 2 of 2');
    expect(resumed).toContain('Question of b?');
    expect(resumed).not.toMatch(/The gold reason of a\.|Gold grade|gc-reveal/);

    // Every answer marked: the end of the sample, with no answer on screen.
    const done = page(state([marked('a'), marked('b')], { unmarked: 222, summary: { marked: 2, cantJudge: 0, counted: 2, agree: 0, differ: 2, flagged: 0 } }));
    expect(done).toContain('This sample is done');
    expect(done).toContain('So far, over every sample: 2 marked.');
    expect(done).not.toContain('gc-reveal');
  });
});
