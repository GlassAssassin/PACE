// "Check the grader by hand": the owner marks a sample of the gold answers, blind.
// These tests use a copy of the repo's gold sets and its one real audit in a temporary folder, so
// nothing here reads a learner's data, calls an engine, or writes into the repo's own `evals` folder.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { OWNER_SAMPLE_SIZE, parseOwnerMarks, resolvePaths, type OwnerGrade, type OwnerMarkItemDto, type OwnerMarksDto, type OwnerMarksStateDto } from '@pace/core';
import { aiCallLog, taskInstances } from '@pace/db';
import { createApp } from './app';
import { resolveOwnerMarksPaths } from './ownerMarks';
import { createServices, type Services } from './services';

const PORT = 5317;
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
const REPO_EVALS = fileURLToPath(new URL('../../../evals', import.meta.url));
const ORDER = { lapsed: 0, partial: 1, recalled: 2 } as const;
/** As much of a gold row as these tests read. */
interface GoldRow { sid: string; gold_grade: keyof typeof ORDER; rationale: string; production: string; disputed?: unknown; plan?: { note: string }[] }

let root: string;
let evalsDir: string;
let marksDir: string;
let marksFile: string;
let services: Services;
let app: Hono;
let clock: Date;
const gold = new Map<string, GoldRow>();

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit & { profile?: string | null; token?: string | null } = {}): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  if (init.token !== null) headers.set('x-pace-token', init.token ?? services.token);
  if (init.profile) headers.set('x-pace-profile', init.profile);
  if (init.body) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, init: { profile?: string } = {}) => call(path, { method: 'POST', body: JSON.stringify(body), ...init });
const state = async (): Promise<OwnerMarksStateDto> => (await call('/api/owner-marks')).json();
const mark = (sid: string, grade: OwnerGrade, note?: string) => post('/api/owner-marks/mark', { sid, grade, ...(note === undefined ? {} : { note }) });
/** A grade that is not this answer's gold grade, and one step from it where there is one. */
const wrongFor = (sid: string): OwnerGrade => (gold.get(sid)!.gold_grade === 'partial' ? 'lapsed' : 'partial');

function open(): void {
  services = createServices({ paths: resolvePaths(join(root, 'home')), promptsDir: PROMPTS, version: 'test' });
  app = createApp({ launchSecret: null, services, port: PORT, ownerMarks: { evalsDir, marksDir, now: () => clock } });
}
/** Every file under a folder, with its size and time of last change: enough to see that something was written. */
function tree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const file = join(e.parentPath, e.name);
      const s = statSync(file);
      return `${file.slice(dir.length)} ${s.size} ${s.mtimeMs}`;
    })
    .sort();
}
/** No part of a response may give an unmarked answer's grade away. */
function expectBlind(text: string, sids: readonly string[]): void {
  for (const sid of sids) {
    const row = gold.get(sid)!;
    if (row.rationale.length > 60) expect(text.includes(row.rationale), `${sid}: the gold reason`).toBe(false);
    for (const p of row.plan ?? []) if (p.note.length > 60) expect(text.includes(p.note), `${sid}: a plan note`).toBe(false);
    if (typeof row.disputed === 'string') expect(text.includes(row.disputed), `${sid}: the dispute note`).toBe(false);
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pace-owner-marks-routes-'));
  evalsDir = join(root, 'evals');
  marksDir = join(root, 'marks-of-this-test');
  marksFile = join(marksDir, 'owner-marks.jsonl');
  cpSync(join(REPO_EVALS, 'gold'), join(evalsDir, 'gold'), { recursive: true });
  cpSync(join(REPO_EVALS, 'results', 'grader-audit'), join(evalsDir, 'results', 'grader-audit'), { recursive: true });
  gold.clear();
  for (const file of readdirSync(join(evalsDir, 'gold')).filter((f) => f.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(evalsDir, 'gold', file), 'utf8').trim().split(/\r?\n/)) {
      const row = JSON.parse(line) as GoldRow;
      gold.set(row.sid, row);
    }
  }
  clock = new Date('2026-11-19T10:00:00.000Z');
  open();
});
afterEach(() => {
  services.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('blind until marked', () => {
  it('first load: no sample yet, nothing written, and nothing of any gold grade in the response', async () => {
    const res = await call('/api/owner-marks');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    const body = JSON.parse(text) as OwnerMarksStateDto;
    expect(body).toEqual({
      // The path is shown from the folder that holds `evals`, as the owner would find it.
      available: true, marksFile: 'marks-of-this-test/owner-marks.jsonl', sampleSize: OWNER_SAMPLE_SIZE, goldAnswers: 224, unmarked: 224, sample: null,
      summary: { marked: 0, cantJudge: 0, counted: 0, agree: 0, differ: 0, flagged: 0 },
    });
    expect(text).not.toMatch(/lapsed|partial|recalled|rationale/);
    // Looking at the page makes no sample and writes no file.
    expect(existsSync(marksDir)).toBe(false);
  });

  it('a new sample is sent without one gold grade, reason, kind of case or grader’s grade', async () => {
    const res = await post('/api/owner-marks/sample');
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as OwnerMarksStateDto;
    const items = body.sample!.items;
    expect(items).toHaveLength(OWNER_SAMPLE_SIZE);
    expect(body.sample).toMatchObject({ id: 1, marked: 0, finished: false });
    expect(items.every((i) => i.mark === null && i.reveal === null)).toBe(true);
    // The hardest come first: the two answers the real audit moved.
    expect(items.slice(0, 2).map((i) => i.sid)).toEqual(['g_067', 'g_073']);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(['answer', 'answerKeyMd', 'claim', 'mark', 'questionMd', 'reveal', 'rubric', 'set', 'sid', 'subject']);
      expect(item.answer).toBe(gold.get(item.sid)!.production.trim());
    }
    expectBlind(text, items.map((i) => i.sid));
    for (const key of ['"gold"', '"rationale"', '"caseType"', '"grader"', '"disputed"', 'case_type', 'gold_grade', 'leniency_trap', 'gold_passed', '"plan"']) expect(text).not.toContain(key);
    // The same is true of the page's next load.
    const again = await (await call('/api/owner-marks')).text();
    expect(JSON.parse(again)).toEqual(body);
    expectBlind(again, items.map((i) => i.sid));
  });

  it('shows the gold grade and its reason for an answer once it is marked, and for no other', async () => {
    const before = (await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto;
    const [first, ...rest] = before.sample!.items.map((i) => i.sid) as [string, ...string[]];
    const res = await mark(first, 'lapsed', 'The completed-square form never appears.');
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as OwnerMarksStateDto;
    const item = body.sample!.items[0]!;
    expect(item.mark).toEqual({ first: 'lapsed', current: 'lapsed', note: 'The completed-square form never appears.', changes: 0, flagged: false, flagNote: '', canFlag: true });
    expect(item.reveal).toEqual({
      gold: 'partial', rationale: gold.get('g_067')!.rationale, caseType: 'right-answer-wrong-method', disputed: null, grader: ['lapsed', 'lapsed', 'lapsed'], stale: false,
    });
    expect(body.sample!.items.slice(1).every((i) => i.mark === null && i.reveal === null)).toBe(true);
    expectBlind(JSON.stringify(body.sample!.items.slice(1)), rest);
    expect(body.summary).toEqual({ marked: 1, cantJudge: 0, counted: 1, agree: 0, differ: 1, flagged: 0 });
    expect(body.sample).toMatchObject({ marked: 1, finished: false });
  });

  it('gives nothing away in a refusal', async () => {
    const sample = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items;
    const sid = sample[3]!.sid;
    const outside = [...gold.keys()].find((id) => !sample.some((i) => i.sid === id))!;
    const refusals: [res: LooseResponse, status: number, error: string][] = [
      [await mark(sid, 'excellent' as OwnerGrade), 400, 'That request is not one this page makes.'],
      [await post('/api/owner-marks/mark', { sid }), 400, 'That request is not one this page makes.'],
      [await post('/api/owner-marks/mark', { sid, grade: 'lapsed', reveal: true }), 400, 'That request is not one this page makes.'],
      [await call('/api/owner-marks/mark', { method: 'POST', body: '{not json' }), 400, 'That request is not one this page makes.'],
      [await mark('no-such-answer', 'lapsed'), 404, 'That answer is not in the sample being marked.'],
      // An answer that is in the gold sets but not in this sample cannot be marked, or probed, either.
      [await mark(outside, 'lapsed'), 404, 'That answer is not in the sample being marked.'],
      [await post('/api/owner-marks/flag', { sid: outside, flagged: true }), 404, 'That answer is not in the sample being marked.'],
      [await post('/api/owner-marks/flag', { sid, flagged: true }), 409, 'Mark the answer first. A gold grade can only be flagged once you have given your own.'],
      [await post('/api/owner-marks/flag', { sid, flagged: false }), 409, 'Mark the answer first. A gold grade can only be flagged once you have given your own.'],
      [await call('/api/owner-marks/mark'), 404, 'Not found.'],
      [await call(`/api/owner-marks/${sid}`), 404, 'Not found.'],
      [await call('/api/owner-marks', { token: null }), 401, 'Missing or wrong session token.'],
      [await post('/api/owner-marks/sample', { size: 0 }), 400, 'That request is not one this page makes.'],
    ];
    for (const [res, status, error] of refusals) {
      expect(res.status).toBe(status);
      // The whole body is this one line: no grade, no reason, no state.
      expect(await res.json()).toEqual({ error });
    }
    // None of it marked anything.
    expect((await state()).summary.marked).toBe(0);
  });
});

describe('marking', () => {
  it('keeps the first mark when it is changed, and records the change', async () => {
    await post('/api/owner-marks/sample');
    const sid = 'g_073';
    const row = gold.get(sid)!;
    const wrong = wrongFor(sid);
    await mark(sid, wrong, '  A reason\nover two lines. ');
    clock = new Date('2026-11-19T10:07:00.000Z');
    // Sending the same grade again is not a change.
    await mark(sid, wrong, 'Different words.');
    const changed = (await (await mark(sid, row.gold_grade, 'The gold reason is right.')).json()) as OwnerMarksStateDto;
    const item = changed.sample!.items.find((i) => i.sid === sid)!;
    expect(item.mark).toEqual({ first: wrong, current: row.gold_grade, note: 'A reason over two lines.', changes: 1, flagged: false, flagNote: '', canFlag: false });
    // The figures still use the blind mark: one counted answer, and it differs from the gold grade.
    expect(changed.summary).toMatchObject({ marked: 1, counted: 1, agree: 0, differ: 1 });
    const saved = parseOwnerMarks(readFileSync(marksFile, 'utf8')).marks;
    expect(saved).toEqual([{
      sid, first: { grade: wrong, at: '2026-11-19T10:00:00.000Z' }, note: 'A reason over two lines.',
      changed: { grade: row.gold_grade, at: '2026-11-19T10:07:00.000Z', note: 'The gold reason is right.' }, changes: 1, flag: null,
      goldWhenMarked: row.gold_grade, rowHash: expect.any(String),
    }]);
  });

  it('counts "I can’t judge this one" and leaves it out, and still shows the gold grade afterwards', async () => {
    await post('/api/owner-marks/sample');
    const body = (await (await mark('g_067', 'cant_judge')).json()) as OwnerMarksStateDto;
    expect(body.sample!.items[0]).toMatchObject({ mark: { first: 'cant_judge', current: 'cant_judge', canFlag: false }, reveal: { gold: 'partial' } });
    expect(body.summary).toEqual({ marked: 1, cantJudge: 1, counted: 0, agree: 0, differ: 0, flagged: 0 });
    // A grade chosen after the gold grade was shown is a change, not a blind mark: it stays left out.
    const after = (await (await mark('g_067', 'partial')).json()) as OwnerMarksStateDto;
    expect(after.sample!.items[0]!.mark).toMatchObject({ first: 'cant_judge', current: 'partial', changes: 1 });
    expect(after.summary).toMatchObject({ marked: 1, cantJudge: 1, counted: 0 });
  });

  it('flags a gold grade in the marks file and changes no gold row', async () => {
    const goldBefore = tree(join(evalsDir, 'gold'));
    const resultsBefore = tree(join(evalsDir, 'results'));
    await post('/api/owner-marks/sample');
    const sid = 'g_067';
    await mark(sid, 'lapsed');
    clock = new Date('2026-11-19T10:09:00.000Z');
    const flagged = (await (await post('/api/owner-marks/flag', { sid, flagged: true, note: 'The core criterion is missed.' })).json()) as OwnerMarksStateDto;
    expect(flagged.sample!.items[0]!.mark).toMatchObject({ flagged: true, flagNote: 'The core criterion is missed.', canFlag: true });
    expect(flagged.summary.flagged).toBe(1);
    expect(parseOwnerMarks(readFileSync(marksFile, 'utf8')).marks[0]!.flag).toEqual({ at: '2026-11-19T10:09:00.000Z', note: 'The core criterion is missed.' });
    // The gold answer still carries the grade it had: flagging is a note, not an edit.
    expect(flagged.sample!.items[0]!.reveal!.gold).toBe('partial');
    expect(tree(join(evalsDir, 'gold'))).toEqual(goldBefore);
    expect(tree(join(evalsDir, 'results'))).toEqual(resultsBefore);

    const cleared = (await (await post('/api/owner-marks/flag', { sid, flagged: false })).json()) as OwnerMarksStateDto;
    expect(cleared.sample!.items[0]!.mark).toMatchObject({ flagged: false, flagNote: '' });
    // An answer the owner agrees on, or could not judge, has nothing to flag.
    const agree = flagged.sample!.items[5]!.sid;
    await mark(agree, gold.get(agree)!.gold_grade);
    await mark('g_073', 'cant_judge');
    for (const id of [agree, 'g_073']) {
      const res = await post('/api/owner-marks/flag', { sid: id, flagged: true });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'There is nothing to flag on this answer.' });
    }
  });
});

describe('stopping and coming back', () => {
  it('finds the same sample and the same marks after the app is closed and opened again', async () => {
    const first = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    await mark(first[0]!, 'lapsed', 'Kept.');
    await mark(first[4]!, 'cant_judge');
    const before = await state();
    services.close();
    open();
    const after = await state();
    expect(after).toEqual(before);
    expect(after.sample!.items.map((i) => i.sid)).toEqual(first);
    expect(after.sample!.items.filter((i) => i.mark).map((i) => i.sid)).toEqual([first[0], first[4]]);
    expect(after.sample).toMatchObject({ id: 1, marked: 2, finished: false });
    // And goes on from there.
    await mark(first[1]!, 'partial');
    expect((await state()).sample!.marked).toBe(3);
  });

  it('a finished sample is finished, and a new one has none of the answers already marked', async () => {
    const small = ((await (await post('/api/owner-marks/sample', { size: 4 })).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    expect(small).toHaveLength(4);
    for (const sid of small) await mark(sid, wrongFor(sid));
    const done = await state();
    expect(done.sample).toMatchObject({ id: 1, marked: 4, finished: true });
    expect(done).toMatchObject({ unmarked: 220, summary: { marked: 4, counted: 4, agree: 0, differ: 4 } });

    const next = (await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto;
    expect(next.sample).toMatchObject({ id: 2, marked: 0, finished: false });
    expect(next.sample!.items).toHaveLength(OWNER_SAMPLE_SIZE);
    expect(next.sample!.items.filter((i) => small.includes(i.sid))).toEqual([]);
    expect(next.sample!.items.every((i) => i.mark === null && i.reveal === null)).toBe(true);
    // What was marked before is kept and still counted; an answer from the old sample can no longer be marked.
    expect(next.summary).toMatchObject({ marked: 4, counted: 4 });
    expect((await mark(small[0]!, 'recalled')).status).toBe(404);
    const file = parseOwnerMarks(readFileSync(marksFile, 'utf8'));
    expect(file.samples.map((s) => [s.id, s.seed, s.sids.length])).toEqual([[1, 1, 4], [2, 2, 24]]);
    expect(file.marks.map((m) => m.sid)).toEqual(small);
  });

  it('a new sample asked for early puts the unmarked answers back, and says so when nothing is left', async () => {
    const first = ((await (await post('/api/owner-marks/sample', { size: 6 })).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    await mark(first[0]!, 'lapsed');
    const second = ((await (await post('/api/owner-marks/sample', { size: 60 })).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    expect(second).not.toContain(first[0]);
    // The grader moved g_073 too, and it was not marked: it leads the new sample.
    expect(second[0]).toBe('g_073');
    // Mark everything there is, sixty at a time.
    for (let guard = 0; guard < 10; guard++) {
      const now = await state();
      for (const item of now.sample!.items.filter((i) => !i.mark)) await mark(item.sid, 'cant_judge');
      if ((await state()).unmarked === 0) break;
      await post('/api/owner-marks/sample', { size: 60 });
    }
    expect(await state()).toMatchObject({ unmarked: 0, summary: { marked: 224 } });
    const res = await post('/api/owner-marks/sample');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Every answer in the gold sets has been marked. There is nothing left to sample.' });
    // It marks all 224 answers one at a time, each saved to disk: slow beside a full parallel run.
  }, 90_000);
});

describe('about the installation, not a learner', () => {
  const newProfile = async (name: string): Promise<string> => {
    const body = { displayName: name, ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 };
    return (await (await post('/api/profiles', body)).json()).id;
  };

  it('is the same for every profile and for none, and deleting a profile changes nothing', async () => {
    const ada = await newProfile('Ada');
    const ben = await newProfile('Ben');
    const sample = ((await (await post('/api/owner-marks/sample', {}, { profile: ada })).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    await post('/api/owner-marks/mark', { sid: sample[0], grade: 'lapsed', note: 'Marked while Ada was open.' }, { profile: ada });
    await post('/api/owner-marks/flag', { sid: sample[0], flagged: true }, { profile: ada });
    const asAda = await (await call('/api/owner-marks', { profile: ada })).json();
    expect(await (await call('/api/owner-marks', { profile: ben })).json()).toEqual(asAda);
    expect(await state()).toEqual(asAda);
    const fileBefore = readFileSync(marksFile, 'utf8');

    expect((await call(`/api/profiles/${ada}`, { method: 'DELETE' })).status).toBe(200);
    expect(readFileSync(marksFile, 'utf8')).toBe(fileBefore);
    expect(await (await call('/api/owner-marks', { profile: ben })).json()).toEqual(asAda);
    // Even with the deleted profile's id still in the window's header.
    expect(await (await call('/api/owner-marks', { profile: ada })).json()).toEqual(asAda);
    expect((await call(`/api/profiles/${ben}`, { method: 'DELETE' })).status).toBe(200);
    expect(await state()).toEqual(asAda);
    // The marks are not part of any profile's export either.
    const cat = await newProfile('Cat');
    const exported = await (await call(`/api/profiles/${cat}/export`)).text();
    expect(exported).not.toContain('Marked while Ada was open.');
  });

  it('makes no AI call and no background job, and writes nothing to the database', async () => {
    const sample = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    for (const sid of sample.slice(0, 5)) await mark(sid, 'partial', 'A note.');
    await post('/api/owner-marks/flag', { sid: sample.find((id) => gold.get(id)!.gold_grade !== 'partial'), flagged: true });
    await post('/api/owner-marks/sample');
    await services.jobs.idle();
    expect(services.db.select().from(aiCallLog).all()).toEqual([]);
    expect(services.db.select().from(taskInstances).all()).toEqual([]);
    expect(services.jobs.list(null, 100)).toEqual([]);
  });
});

describe('where it can write', () => {
  it('writes the one marks file and nothing else, whatever the request says', async () => {
    const outside = join(root, 'outside.jsonl');
    const before = { gold: tree(join(evalsDir, 'gold')), results: tree(join(evalsDir, 'results')), home: tree(join(root, 'home')).length };
    await post('/api/owner-marks/sample');
    const sid = 'g_067';
    const attempts: [path: string, body: unknown][] = [
      ['/api/owner-marks/mark', { sid: '../../outside', grade: 'lapsed' }],
      ['/api/owner-marks/mark', { sid: `..\\..\\outside`, grade: 'lapsed' }],
      ['/api/owner-marks/mark', { sid: outside, grade: 'lapsed' }],
      ['/api/owner-marks/mark', { sid: 'g_067/../../outside', grade: 'lapsed' }],
      ['/api/owner-marks/mark', { sid, grade: 'lapsed', file: outside }],
      ['/api/owner-marks/mark', { sid, grade: 'lapsed', marksDir: root }],
      ['/api/owner-marks/flag', { sid, flagged: true, path: outside }],
      ['/api/owner-marks/sample', { marksFile: outside }],
      ['/api/owner-marks/sample', { evalsDir: root, size: 3 }],
      [`/api/owner-marks/mark?file=${encodeURIComponent(outside)}`, { sid: 'nope', grade: 'lapsed' }],
      ['/api/owner-marks/..%2F..%2Foutside', { sid, grade: 'lapsed' }],
      ['/api/owner-marks/mark/..%2F..%2F..%2Foutside.jsonl', { sid, grade: 'lapsed' }],
    ];
    for (const [path, body] of attempts) {
      const res = await post(path, body);
      expect([400, 404], `${path} ${JSON.stringify(body)}`).toContain(res.status);
    }
    // A real mark, with a note that looks like a path, is text in the file and nothing more.
    expect((await mark(sid, 'lapsed', `..\\..\\outside.jsonl ${outside}`)).status).toBe(200);
    expect(readdirSync(root).sort()).toEqual(['evals', 'home', 'marks-of-this-test']);
    expect(readdirSync(marksDir)).toEqual(['owner-marks.jsonl']);
    expect(readdirSync(evalsDir).sort()).toEqual(['gold', 'results']);
    expect(tree(join(evalsDir, 'gold'))).toEqual(before.gold);
    expect(tree(join(evalsDir, 'results'))).toEqual(before.results);
    expect(parseOwnerMarks(readFileSync(marksFile, 'utf8')).marks.map((m) => m.sid)).toEqual([sid]);
  });

  it('keeps the marks in evals/marks by default, and wherever PACE_OWNER_MARKS_DIR says when it is set', () => {
    const was = { evals: process.env.PACE_EVALS_DIR, marks: process.env.PACE_OWNER_MARKS_DIR };
    try {
      delete process.env.PACE_EVALS_DIR;
      delete process.env.PACE_OWNER_MARKS_DIR;
      expect(resolveOwnerMarksPaths()).toEqual({ goldDir: join(REPO_EVALS, 'gold'), resultsDir: join(REPO_EVALS, 'results'), marksFile: join(REPO_EVALS, 'marks', 'owner-marks.jsonl') });
      process.env.PACE_OWNER_MARKS_DIR = marksDir;
      expect(resolveOwnerMarksPaths()).toEqual({ goldDir: join(REPO_EVALS, 'gold'), resultsDir: join(REPO_EVALS, 'results'), marksFile });
      expect(resolveOwnerMarksPaths({ evalsDir, marksDir: join(root, 'x') }).marksFile).toBe(join(root, 'x', 'owner-marks.jsonl'));
    } finally {
      for (const [key, value] of [['PACE_EVALS_DIR', was.evals], ['PACE_OWNER_MARKS_DIR', was.marks]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('shows the path inside the repo when the marks are there', async () => {
    services.close();
    services = createServices({ paths: resolvePaths(join(root, 'home')), promptsDir: PROMPTS, version: 'test' });
    app = createApp({ launchSecret: null, services, port: PORT, ownerMarks: { evalsDir, marksDir: join(evalsDir, 'marks') } });
    expect((await state()).marksFile).toBe('evals/marks/owner-marks.jsonl');
  });
});

describe('when it cannot work', () => {
  it('with no evals folder, as in a packaged copy: one plain line, and nothing is created', async () => {
    services.close();
    rmSync(evalsDir, { recursive: true, force: true });
    open();
    const line = 'This copy of PACE has no grader test answers (no evals folder), so there is nothing to mark here. Marking works in the copy of PACE that is run from its source folder.';
    const res = await call('/api/owner-marks');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, reason: 'no_gold', message: line });
    for (const [path, body] of [['/api/owner-marks/sample', {}], ['/api/owner-marks/mark', { sid: 'g_067', grade: 'lapsed' }], ['/api/owner-marks/flag', { sid: 'g_067', flagged: true }]] as const) {
      const refused = await post(path, body);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ available: false, reason: 'no_gold', message: line, error: line });
    }
    expect(existsSync(evalsDir)).toBe(false);
    expect(existsSync(marksDir)).toBe(false);
  });

  it('with a damaged marks file: says so plainly, marks nothing, and leaves the file exactly as it is', async () => {
    const sample = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items.map((i) => i.sid);
    await mark(sample[0]!, 'lapsed');
    const damaged = `${readFileSync(marksFile, 'utf8')}{"type":"mark","sid":"${sample[1]}","first":{"gra`;
    writeFileSync(marksFile, damaged);
    const expected = {
      available: false, reason: 'damaged',
      message: 'Line 4 of the marks file is not valid JSON. Nothing was changed. Put the file right by hand, or bring back the last good copy from Git; the page works again once it can be read.',
    };
    const res = await call('/api/owner-marks');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(expected);
    for (const [path, body] of [['/api/owner-marks/sample', {}], ['/api/owner-marks/mark', { sid: sample[1], grade: 'lapsed' }], ['/api/owner-marks/flag', { sid: sample[0], flagged: true }]] as const) {
      const refused = await post(path, body);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ ...expected, error: expected.message });
    }
    expect(readFileSync(marksFile, 'utf8')).toBe(damaged);
    expect(readdirSync(marksDir)).toEqual(['owner-marks.jsonl']);
    // Put right by hand, it works again with the mark that was there.
    writeFileSync(marksFile, damaged.slice(0, damaged.lastIndexOf('{"type":"mark"')));
    expect(await state()).toMatchObject({ available: true, summary: { marked: 1 }, sample: { marked: 1 } });
  });

  it('with a gold set edited since its audit: the audit is not used, because its grades could be of the old text', async () => {
    const file = join(evalsDir, 'gold', 'assessor-gold.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('Factoring is quicker here', 'Factoring is faster here'));
    const items = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items;
    expect(items).toHaveLength(OWNER_SAMPLE_SIZE);
    // Nothing counts as "moved by the grader" any more, so the sample no longer leads with those two answers.
    expect(items.slice(0, 2).map((i) => i.sid)).not.toEqual(['g_067', 'g_073']);
    const first = items.find((i) => i.set === 'assessor')!;
    const body = (await (await mark(first.sid, 'lapsed')).json()) as OwnerMarksStateDto;
    expect(body.sample!.items.find((i) => i.sid === first.sid)!.reveal).toMatchObject({ gold: gold.get(first.sid)!.gold_grade, grader: [] });
  });

  it('with a gold set that cannot be read: says which, and marks nothing', async () => {
    await post('/api/owner-marks/sample');
    const file = readFileSync(marksFile, 'utf8');
    mkdirSync(join(evalsDir, 'gold'), { recursive: true });
    writeFileSync(join(evalsDir, 'gold', 'transfer-gold.jsonl'), '{"sid":"tr_001"}\n');
    const body = (await (await call('/api/owner-marks')).json()) as OwnerMarksDto;
    expect(body).toMatchObject({ available: false, reason: 'damaged' });
    expect((body as { message: string }).message).toContain('The gold set transfer-gold.jsonl could not be read.');
    expect((await mark('g_067', 'lapsed')).status).toBe(409);
    expect(readFileSync(marksFile, 'utf8')).toBe(file);
  });
});

describe('the whole sample, marked', () => {
  it('reveals each answer as it is marked and never one ahead', async () => {
    const items = ((await (await post('/api/owner-marks/sample')).json()) as OwnerMarksStateDto).sample!.items;
    let agree = 0;
    for (const [n, item] of items.entries()) {
      const row = gold.get(item.sid)!;
      // The owner agrees with the gold grade on every other answer, and is one step off on the rest.
      const grade = n % 2 === 0 ? row.gold_grade : wrongFor(item.sid);
      if (grade === row.gold_grade) agree++;
      const text = await (await mark(item.sid, grade)).text();
      const now = (JSON.parse(text) as OwnerMarksStateDto).sample!.items;
      expect(now.slice(0, n + 1).every((i: OwnerMarkItemDto) => i.reveal !== null && i.reveal.gold === gold.get(i.sid)!.gold_grade)).toBe(true);
      expect(now.slice(n + 1).every((i: OwnerMarkItemDto) => i.reveal === null && i.mark === null)).toBe(true);
      expectBlind(JSON.stringify(now.slice(n + 1)), items.slice(n + 1).map((i) => i.sid));
      expect(Math.abs(ORDER[row.gold_grade] - ORDER[grade as keyof typeof ORDER])).toBeLessThanOrEqual(1);
    }
    expect(await state()).toMatchObject({ sample: { marked: 24, finished: true }, summary: { marked: 24, cantJudge: 0, counted: 24, agree, differ: 24 - agree } });
  });
});
