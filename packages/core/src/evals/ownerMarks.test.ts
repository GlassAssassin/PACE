import { describe, expect, it } from 'vitest';
import { AUDIT_GRADES, quadraticWeightedKappa, renderAuditReport, type AuditGrade, type AuditJudgment, type GivenGrade, type GoldRow, type GraderAudit } from './graderAudit';
import {
  canFlag, chooseOwnerSample, compareGrades, compareOwnerMarks, currentGrade, currentSample, emptyOwnerMarks, GOLD_SETS, markableRows, markingHash, markingView,
  OWNER_KAPPA_MIN, OWNER_MARKS_VERSION, OWNER_SAMPLE_SIZE, OwnerMarksError, ownerMarksState, ownerReportPart, parseOwnerMarks, serializeOwnerMarks,
  withFlag, withMark, withNewSample,
  type GoldSetName, type MarkableRow, type OwnerGrade, type OwnerMarksFile,
} from './ownerMarks';
import { loadMarkableRows, ownerMarksPaths } from './ownerMarksStore';
import { fileURLToPath } from 'node:url';

const AT = '2026-11-19T10:00:00.000Z';
const LATER = '2026-11-19T10:05:00.000Z';

function gold(sid: string, grade: AuditGrade, extra: Partial<GoldRow> = {}): GoldRow {
  return {
    sid, case_type: 'case-secret', topic: 'cooking', node: 'n', claim: `Claim of ${sid}`, rubric: ['first', 'second', 'third'],
    probe: `Question of ${sid}?`, production: `Answer of ${sid}.`, confidence: 70, kind: 'review', gold_grade: grade, rationale: `Reason-secret of ${sid}`, ...extra,
  };
}
function row(sid: string, set: GoldSetName, grade: AuditGrade, extra: Partial<MarkableRow> & { caseType?: string; topic?: string } = {}): MarkableRow {
  const r = gold(sid, grade, { case_type: extra.caseType ?? 'case-secret', topic: extra.topic ?? 'cooking' });
  return { row: r, set, hash: markingHash(r), disputed: extra.disputed ?? false, moved: extra.moved ?? 0, graderGrades: extra.graderGrades ?? [] };
}
/** `per` answers of each grade in each of the four sets. */
function pool(per: number): MarkableRow[] {
  return GOLD_SETS.flatMap((set) => AUDIT_GRADES.flatMap((grade) => Array.from({ length: per }, (_, i) => row(`${set}-${grade}-${i}`, set, grade, { caseType: `case-${i % 4}`, topic: `topic-${i % 3}` }))));
}
const count = <T>(items: readonly T[], key: (item: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
};
function audit(judgments: [sid: string, gold: AuditGrade, given: (GivenGrade | 'failed')[]][], engine: GraderAudit['engine'] = 'claude_code'): GraderAudit {
  const runs = Math.max(...judgments.map((j) => j[2].length));
  return {
    schemaVersion: 1, startedAt: AT, finishedAt: LATER, engine, identity: { goldHash: 'h', model: 'm', promptVersion: 'p' }, options: { runs, sample: null, seed: 1 },
    items: judgments.map(([sid, g]) => ({ sid, case_type: 'case-secret', gold: g, disputed: false })),
    runs: Array.from({ length: runs }, (_, i) => ({
      run: i + 1,
      judgments: judgments.filter((j) => j[2][i] !== undefined).map(([sid, , given]): AuditJudgment => {
        const g = given[i]!;
        return { sid, run: i + 1, status: g === 'failed' ? 'failed' : 'graded', modelGrade: g === 'failed' ? null : g, finalGrade: g === 'failed' ? null : g, model: 'm', seconds: 1, inputTokens: 1, outputTokens: 1, calls: 1, failure: g === 'failed' ? 'failed' : null };
      }),
    })),
    stopReason: null,
  };
}
/** A marks file in which each listed answer got this first mark. */
function marked(rows: readonly MarkableRow[], grades: Record<string, OwnerGrade>): OwnerMarksFile {
  let file = emptyOwnerMarks();
  for (const [sid, grade] of Object.entries(grades)) file = withMark(file, { sid, grade, at: AT, row: rows.find((r) => r.row.sid === sid)! });
  return file;
}

const REAL = loadMarkableRows(ownerMarksPaths(fileURLToPath(new URL('../../../../evals', import.meta.url))))!;
const realBySid = new Map(REAL.map((r) => [r.row.sid, r]));

describe('the sample', () => {
  it('is the same for the same seed, whatever order the rows arrive in, and differs for another seed', () => {
    const rows = pool(6);
    const a = chooseOwnerSample(rows, { seed: 7 });
    expect(chooseOwnerSample(rows, { seed: 7 })).toEqual(a);
    expect(chooseOwnerSample([...rows].reverse(), { seed: 7 })).toEqual(a);
    expect(chooseOwnerSample(rows, { seed: 8 })).not.toEqual(a);
    expect(a).toHaveLength(OWNER_SAMPLE_SIZE);
    expect(new Set(a).size).toBe(a.length);
  });

  it('takes an equal share from each gold set and spreads each share evenly over the three grades', () => {
    const rows = pool(6);
    const by = new Map(rows.map((r) => [r.row.sid, r]));
    for (const seed of [1, 2, 3, 4, 5]) {
      const picked = chooseOwnerSample(rows, { seed }).map((sid) => by.get(sid)!);
      expect(count(picked, (r) => r.set)).toEqual({ assessor: 6, transfer: 6, exam: 6, capstone: 6 });
      expect(count(picked, (r) => `${r.set}:${r.row.gold_grade}`)).toEqual(Object.fromEntries(GOLD_SETS.flatMap((set) => AUDIT_GRADES.map((g) => [`${set}:${g}`, 2]))));
      // Kinds of case and subjects are spread too: none of the four kinds or three subjects is left out.
      expect(Object.keys(count(picked, (r) => r.row.case_type))).toHaveLength(4);
      expect(Object.keys(count(picked, (r) => r.row.topic))).toHaveLength(3);
    }
  });

  it('puts the answers the grader moved first, then the disputed ones, and gives them at most half a set’s share', () => {
    const rows = pool(6);
    const set = (sid: string, change: Partial<MarkableRow>) => Object.assign(rows.find((r) => r.row.sid === sid)!, change);
    set('exam-partial-0', { moved: 1, graderGrades: ['lapsed', 'partial', 'partial'] });
    set('assessor-partial-3', { moved: 3, graderGrades: ['lapsed', 'lapsed', 'lapsed'] });
    set('capstone-lapsed-2', { disputed: true });
    // Five hard cases in one set: only three of its six places go to them.
    for (const i of [0, 1, 2, 3, 4]) set(`transfer-lapsed-${i}`, { disputed: true });
    const by = new Map(rows.map((r) => [r.row.sid, r]));
    const picked = chooseOwnerSample(rows, { seed: 3 }).map((sid) => by.get(sid)!);
    expect(picked[0]!.row.sid).toBe('assessor-partial-3');
    expect(picked[1]!.row.sid).toBe('exam-partial-0');
    const tiers = picked.map((r) => (r.moved > 0 ? 0 : r.disputed ? 1 : 2));
    expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
    expect(picked.filter((r) => r.set === 'transfer' && r.disputed)).toHaveLength(3);
    expect(picked.filter((r) => r.row.sid === 'capstone-lapsed-2')).toHaveLength(1);
    expect(count(picked, (r) => r.set)).toEqual({ assessor: 6, transfer: 6, exam: 6, capstone: 6 });
  });

  it('prefers answers the last real audit graded, so the grader can be compared with the owner on them', () => {
    const rows = pool(6);
    for (const r of rows) if (r.set === 'assessor' && /-[0-2]$/.test(r.row.sid)) r.graderGrades = [r.row.gold_grade];
    const by = new Map(rows.map((r) => [r.row.sid, r]));
    const picked = chooseOwnerSample(rows, { seed: 1 }).map((sid) => by.get(sid)!);
    expect(picked.filter((r) => r.set === 'assessor').every((r) => r.graderGrades.length > 0)).toBe(true);
  });

  it('leaves out answers already marked, and hands a short set’s share to the others', () => {
    const rows = [...pool(6).filter((r) => r.set !== 'capstone'), row('capstone-only', 'capstone', 'partial')];
    const picked = chooseOwnerSample(rows, { seed: 1, exclude: new Set(['assessor-lapsed-0', 'assessor-lapsed-1']) });
    expect(picked).toHaveLength(24);
    expect(picked).toContain('capstone-only');
    expect(picked).not.toContain('assessor-lapsed-0');
    expect(picked).not.toContain('assessor-lapsed-1');
    // A pool smaller than the sample gives everything there is, and an empty one gives nothing.
    expect(chooseOwnerSample(rows.slice(0, 5), { seed: 1 })).toHaveLength(5);
    expect(chooseOwnerSample(rows, { seed: 1, exclude: new Set(rows.map((r) => r.row.sid)) })).toEqual([]);
    expect(() => chooseOwnerSample(rows, { seed: 1, size: 0 })).toThrow('at least one');
  });

  it('on the real gold sets: six from each set, eight of each grade, the two moved answers first, then disputed ones', () => {
    for (const seed of [1, 2, 3]) {
      const picked = chooseOwnerSample(REAL, { seed }).map((sid) => realBySid.get(sid)!);
      expect(count(picked, (r) => r.set)).toEqual({ assessor: 6, transfer: 6, exam: 6, capstone: 6 });
      expect(count(picked, (r) => r.row.gold_grade)).toEqual({ lapsed: 8, partial: 8, recalled: 8 });
      // The one real audit moved g_067 in all three runs and g_073 in one.
      expect(picked.slice(0, 2).map((r) => r.row.sid)).toEqual(['g_067', 'g_073']);
      expect(picked.slice(2).some((r) => r.moved > 0)).toBe(false);
      // One disputed answer from each set that has any comes next; no disputed answer comes after an undisputed one.
      expect(picked.slice(2, 5).map((r) => [r.set, r.disputed])).toEqual([['assessor', true], ['exam', true], ['capstone', true]]);
      const tiers = picked.map((r) => (r.moved > 0 ? 0 : r.disputed ? 1 : 2));
      expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
      // Every assessor answer in the sample was graded in that audit.
      expect(picked.filter((r) => r.set === 'assessor').every((r) => r.graderGrades.length === 3)).toBe(true);
    }
  });

  it('does not let a mock audit make a case hard or supply the grader’s grades', () => {
    const sets = { assessor: [gold('a1', 'partial'), gold('a2', 'lapsed')] };
    const run = (engine: GraderAudit['engine']) => markableRows(sets, { assessor: audit([['a1', 'partial', ['lapsed', 'failed', 'ungradable']], ['a2', 'lapsed', ['lapsed']]], engine) });
    expect(run('claude_code').map((r) => [r.moved, r.graderGrades])).toEqual([[1, ['lapsed', 'ungradable']], [0, ['lapsed']]]);
    expect(run('mock').map((r) => [r.moved, r.graderGrades])).toEqual([[0, []], [0, []]]);
  });

  it('stays the same sample until it is finished or a new one is asked for', () => {
    const rows = pool(3);
    let file = withNewSample(emptyOwnerMarks(), rows, { size: 4, at: AT })!;
    const first = currentSample(file)!;
    expect(first).toMatchObject({ id: 1, seed: 1, createdAt: AT });
    expect(first.sids).toEqual(chooseOwnerSample(rows, { size: 4, seed: 1 }));
    // Marking, and reading the file back, change nothing about which answers are in it or their order.
    file = withMark(file, { sid: first.sids[0]!, grade: 'partial', at: AT, row: rows.find((r) => r.row.sid === first.sids[0])! });
    file = parseOwnerMarks(serializeOwnerMarks(file));
    expect(currentSample(file)!.sids).toEqual(first.sids);
    expect(ownerMarksState(file, rows, 'f').sample).toMatchObject({ id: 1, marked: 1, finished: false });
    expect(ownerMarksState(file, rows, 'f').sample!.items.map((i) => i.sid)).toEqual(first.sids);
    for (const sid of first.sids.slice(1)) file = withMark(file, { sid, grade: 'cant_judge', at: AT, row: rows.find((r) => r.row.sid === sid)! });
    expect(ownerMarksState(file, rows, 'f').sample).toMatchObject({ marked: 4, finished: true });

    // A new sample has a new number and seed, and none of the answers already marked.
    const again = withNewSample(file, rows, { size: 4, at: LATER })!;
    expect(currentSample(again)).toMatchObject({ id: 2, seed: 2, createdAt: LATER });
    expect(currentSample(again)!.sids.filter((sid) => first.sids.includes(sid))).toEqual([]);
    expect(again.marks).toEqual(file.marks);
    // Asked for before the old one is finished, the unmarked answers go back into the pool.
    const early = withNewSample(withNewSample(emptyOwnerMarks(), rows, { size: 4, at: AT })!, rows, { size: 36, at: LATER })!;
    expect(currentSample(early)!.sids).toHaveLength(36);
    // When every answer has a mark there is nothing left to sample.
    expect(withNewSample(marked(rows, Object.fromEntries(rows.map((r) => [r.row.sid, 'partial' as const]))), rows, { at: AT })).toBeNull();
  });
});

describe('what the marker is shown', () => {
  it('shows the question, rubric, answer key and answer the grader is sent', () => {
    const transfer = realBySid.get('tr_001')!.row;
    const exam = realBySid.get('ex_001')!.row;
    const capstone = realBySid.get('cap_001')!.row;
    const legacy = realBySid.get('g_067')!.row;
    expect(markingView(legacy)).toEqual({
      subject: 'quadratics', claim: legacy.claim, questionMd: legacy.probe, answerKeyMd: null, answer: legacy.production,
      rubric: legacy.rubric.map((criterion, i) => ({ criterion, points: 1, core: i === 0 })),
    });
    expect(markingView(transfer)).toMatchObject({ claim: null, answerKeyMd: `A full answer uses this idea in the new setting: ${transfer.claim}` });
    expect(markingView(exam).answerKeyMd).toBe(exam.model_answer_md);
    expect(markingView(capstone).answerKeyMd).toContain('Full credit looks like this.');
    expect(markingView(capstone).rubric.map((r) => [r.points, r.core])).toEqual(capstone.rubric_details!.map((r) => [r.points, r.core]));
  });

  it('never carries the gold grade, its reason, the kind of case or the plan', () => {
    for (const r of REAL) {
      const text = JSON.stringify(markingView(r.row));
      // A reason of a few words ("14 m.") can be in the answer by chance; a full sentence of it cannot.
      if (r.row.rationale.length > 60) expect(text.includes(r.row.rationale), r.row.sid).toBe(false);
      // The view is built field by field: these six and no others, so a gold row's grade, plan and case type have no way in.
      expect(Object.keys(markingView(r.row)).sort()).toEqual(['answer', 'answerKeyMd', 'claim', 'questionMd', 'rubric', 'subject']);
      expect(markingView(r.row).rubric.every((c) => Object.keys(c).sort().join() === 'core,criterion,points')).toBe(true);
    }
  });

  it('gives a row a new print when its shown text changes, and not when only its grade or reason does', () => {
    const base = gold('a', 'partial');
    expect(markingHash({ ...base, gold_grade: 'lapsed', rationale: 'Other', case_type: 'other', disputed: 'x' })).toBe(markingHash(base));
    expect(markingHash({ ...base, production: 'Another answer.' })).not.toBe(markingHash(base));
    expect(markingHash({ ...base, rubric: ['first', 'second', 'changed'] })).not.toBe(markingHash(base));
    expect(markingHash({ ...base, probe: 'Another question?' })).not.toBe(markingHash(base));
  });

  it('adds the gold grade and its reason to an answer only once it has a mark', () => {
    const rows = [row('a', 'exam', 'lapsed', { disputed: true, graderGrades: ['partial', 'lapsed'] }), row('b', 'exam', 'recalled'), row('c', 'exam', 'partial')];
    rows[0]!.row.disputed = 'Arguable-secret.';
    let file = withNewSample(emptyOwnerMarks(), rows, { at: AT })!;
    const blind = ownerMarksState(file, rows, 'evals/marks/owner-marks.jsonl');
    expect(blind.sample!.items.every((i) => i.mark === null && i.reveal === null)).toBe(true);
    for (const secret of ['case-secret', 'Reason-secret', 'Arguable-secret', 'lapsed', 'partial', 'recalled']) expect(JSON.stringify(blind)).not.toContain(secret);
    expect(blind).toMatchObject({ marksFile: 'evals/marks/owner-marks.jsonl', goldAnswers: 3, unmarked: 3, summary: { marked: 0, counted: 0, agree: 0, differ: 0 } });

    file = withMark(file, { sid: 'a', grade: 'partial', note: 'Half of it is there.', at: AT, row: rows[0]! });
    const after = ownerMarksState(file, rows, 'f');
    const a = after.sample!.items.find((i) => i.sid === 'a')!;
    expect(a.mark).toEqual({ first: 'partial', current: 'partial', note: 'Half of it is there.', changes: 0, flagged: false, flagNote: '', canFlag: true });
    expect(a.reveal).toEqual({ gold: 'lapsed', rationale: 'Reason-secret of a', caseType: 'case-secret', disputed: 'Arguable-secret.', grader: ['partial', 'lapsed'], stale: false });
    // The other two are still blind: nothing of theirs is in what the page gets.
    expect(after.sample!.items.filter((i) => i.sid !== 'a').every((i) => i.reveal === null)).toBe(true);
    expect(JSON.stringify(after.sample!.items.filter((i) => i.sid !== 'a'))).not.toMatch(/Reason-secret|recalled|case-secret/);
    expect(after).toMatchObject({ unmarked: 2, summary: { marked: 1, cantJudge: 0, counted: 1, agree: 0, differ: 1, flagged: 0 } });
  });

  it('passes over an answer that has left the gold set, and says when a marked answer’s text has changed', () => {
    const rows = [row('a', 'exam', 'lapsed'), row('b', 'exam', 'recalled')];
    const file = withMark(withNewSample(emptyOwnerMarks(), rows, { at: AT })!, { sid: 'a', grade: 'lapsed', at: AT, row: rows[0]! });
    const changed = [{ ...rows[0]!, hash: 'different' }];
    const state = ownerMarksState(file, changed, 'f');
    expect(state.sample!.items.map((i) => i.sid)).toEqual(['a']);
    expect(state.sample!.items[0]!.reveal!.stale).toBe(true);
    expect(state.sample!.finished).toBe(true);
  });
});

describe('the marks file', () => {
  const rows = [row('a', 'assessor', 'partial'), row('b', 'exam', 'recalled'), row('c', 'capstone', 'lapsed')];
  const started = withNewSample(emptyOwnerMarks(), rows, { at: AT })!;

  it('writes one JSON object a line in a fixed order, and reads back what it wrote', () => {
    let file = withMark(started, { sid: 'a', grade: 'lapsed', note: '  Two lines\nbecome one.  ', at: AT, row: rows[0]! });
    file = withMark(file, { sid: 'b', grade: 'cant_judge', at: LATER, row: rows[1]! });
    const text = serializeOwnerMarks(file);
    expect(text.endsWith('\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
    const lines = text.trimEnd().split('\n');
    expect(lines[0]).toBe(`{"type":"header","format":"pace-owner-marks","version":${OWNER_MARKS_VERSION}}`);
    expect(lines[1]).toBe(`{"type":"sample","id":1,"seed":1,"created_at":"${AT}","sids":${JSON.stringify(currentSample(started)!.sids)}}`);
    expect(lines[2]).toBe(`{"type":"mark","sid":"a","first":{"grade":"lapsed","at":"${AT}"},"note":"Two lines become one.","changed":null,"changes":0,"flag":null,"gold_when_marked":"partial","row_hash":"${rows[0]!.hash}"}`);
    expect(lines).toHaveLength(4);
    expect(parseOwnerMarks(text)).toEqual(file);
    // A checkout with Windows line endings, or blank lines, reads the same.
    expect(parseOwnerMarks(text.replaceAll('\n', '\r\n\r\n'))).toEqual(file);
    expect(serializeOwnerMarks(parseOwnerMarks(text))).toBe(text);
    // No file yet, or an empty one, is a file with no marks.
    expect(parseOwnerMarks('')).toEqual(emptyOwnerMarks());
    expect(parseOwnerMarks(' \n\n')).toEqual(emptyOwnerMarks());
  });

  it('keeps the first, blind mark when a mark is changed, and records the change', () => {
    const first = withMark(started, { sid: 'a', grade: 'lapsed', note: 'Blind reason.', at: AT, row: rows[0]! });
    expect(first.marks[0]).toMatchObject({ first: { grade: 'lapsed', at: AT }, changed: null, changes: 0 });
    // Sending the same grade again changes nothing at all.
    expect(withMark(first, { sid: 'a', grade: 'lapsed', note: 'Other words.', at: LATER, row: rows[0]! })).toBe(first);
    const changed = withMark(first, { sid: 'a', grade: 'partial', note: 'The gold reason is right.', at: LATER, row: rows[0]! });
    expect(changed.marks[0]).toMatchObject({ first: { grade: 'lapsed', at: AT }, note: 'Blind reason.', changed: { grade: 'partial', at: LATER, note: 'The gold reason is right.' }, changes: 1 });
    expect(currentGrade(changed.marks[0]!)).toBe('partial');
    // Changed back: still recorded as changed, and counted twice.
    const back = withMark(changed, { sid: 'a', grade: 'lapsed', at: LATER, row: rows[0]! });
    expect(back.marks[0]).toMatchObject({ first: { grade: 'lapsed' }, changed: { grade: 'lapsed' }, changes: 2 });
    expect(parseOwnerMarks(serializeOwnerMarks(back))).toEqual(back);
    // The file that went in is not altered by any of this.
    expect(first.marks[0]!.changed).toBeNull();
  });

  it('records a flag, lets it be taken off, and drops it when the owner comes round to the gold grade', () => {
    const file = withMark(started, { sid: 'a', grade: 'lapsed', at: AT, row: rows[0]! });
    expect(canFlag(file.marks[0], 'partial')).toBe(true);
    expect(canFlag(file.marks[0], 'lapsed')).toBe(false);
    expect(canFlag(undefined, 'partial')).toBe(false);
    expect(canFlag(withMark(started, { sid: 'b', grade: 'cant_judge', at: AT, row: rows[1]! }).marks[0], 'recalled')).toBe(false);
    const flagged = withFlag(file, { sid: 'a', flagged: true, note: 'Criterion one is plainly missed.', at: LATER });
    expect(flagged.marks[0]!.flag).toEqual({ at: LATER, note: 'Criterion one is plainly missed.' });
    expect(parseOwnerMarks(serializeOwnerMarks(flagged))).toEqual(flagged);
    // Flagging again keeps the first date; taking it off removes it; taking it off twice changes nothing.
    expect(withFlag(flagged, { sid: 'a', flagged: true, note: 'Reworded.', at: '2026-11-20T00:00:00.000Z' }).marks[0]!.flag).toEqual({ at: LATER, note: 'Reworded.' });
    const cleared = withFlag(flagged, { sid: 'a', flagged: false, at: LATER });
    expect(cleared.marks[0]!.flag).toBeNull();
    expect(withFlag(cleared, { sid: 'a', flagged: false, at: LATER })).toBe(cleared);
    expect(() => withFlag(file, { sid: 'b', flagged: true, at: LATER })).toThrow(OwnerMarksError);
    // A mark changed to the gold grade, or to "can't judge", no longer disagrees, so the flag goes; changed to another wrong grade, it stays.
    expect(withMark(flagged, { sid: 'a', grade: 'partial', at: LATER, row: rows[0]! }).marks[0]!.flag).toBeNull();
    expect(withMark(flagged, { sid: 'a', grade: 'cant_judge', at: LATER, row: rows[0]! }).marks[0]!.flag).toBeNull();
    expect(withMark(flagged, { sid: 'a', grade: 'recalled', at: LATER, row: rows[0]! }).marks[0]!.flag).not.toBeNull();
  });

  it('reads a file from format 1 and writes it back in the current format', () => {
    const old = [
      '{"type":"header","format":"pace-owner-marks","version":1}',
      `{"type":"sample","id":1,"seed":1,"created_at":"${AT}","sids":["a","b","c"]}`,
      `{"type":"mark","sid":"a","grade":"lapsed","at":"${AT}","note":"Old note.","flagged":true}`,
      `{"type":"mark","sid":"b","grade":"cant_judge","at":"${LATER}"}`,
    ].join('\n');
    const file = parseOwnerMarks(old);
    expect(file.samples).toEqual([{ id: 1, seed: 1, createdAt: AT, sids: ['a', 'b', 'c'] }]);
    expect(file.marks).toEqual([
      { sid: 'a', first: { grade: 'lapsed', at: AT }, note: 'Old note.', changed: null, changes: 0, flag: { at: AT, note: '' }, goldWhenMarked: null, rowHash: null },
      { sid: 'b', first: { grade: 'cant_judge', at: LATER }, note: '', changed: null, changes: 0, flag: null, goldWhenMarked: null, rowHash: null },
    ]);
    const text = serializeOwnerMarks(file);
    expect(text.split('\n')[0]).toContain(`"version":${OWNER_MARKS_VERSION}`);
    expect(parseOwnerMarks(text)).toEqual(file);
    // An old mark has no record of the row it was made on, so it is counted as it stands.
    const c = compareOwnerMarks(file, rows, null);
    expect(c).toMatchObject({ marked: 2, cantJudge: 1, counted: 1, stale: [], goldChanged: [] });
    // A current-format line in a format 1 file is refused, and so is the reverse.
    expect(() => parseOwnerMarks(`${old}\n${serializeOwnerMarks(withMark(started, { sid: 'c', grade: 'lapsed', at: AT, row: rows[2]! })).split('\n')[2]}`)).toThrow('Line 5');
    expect(() => parseOwnerMarks(`{"type":"header","format":"pace-owner-marks","version":2}\n{"type":"mark","sid":"a","grade":"lapsed","at":"${AT}"}`)).toThrow('Line 2');
  });

  it('refuses a damaged file with a plain message that says which line', () => {
    const good = serializeOwnerMarks(withMark(started, { sid: 'a', grade: 'lapsed', at: AT, row: rows[0]! })).trimEnd().split('\n');
    const withLine = (n: number, line: string) => good.map((l, i) => (i === n ? line : l)).join('\n');
    const mark = JSON.parse(good[2]!) as Record<string, unknown>;
    const cases: [text: string, says: string][] = [
      [withLine(2, good[2]!.slice(0, 40)), 'Line 3 of the marks file is not valid JSON.'],
      [withLine(2, '[1,2]'), 'Line 3 of the marks file is not a JSON object.'],
      [good.slice(1).join('\n'), 'Line 1 of the marks file should be the header'],
      [withLine(0, '{"type":"header","format":"something-else","version":2}'), 'Line 1'],
      [withLine(0, '{"type":"header","format":"pace-owner-marks","version":3}'), 'written by a newer PACE'],
      [withLine(2, '{"type":"note","text":"hello"}'), 'Line 3 of the marks file is neither a sample nor a mark.'],
      [withLine(2, JSON.stringify({ ...mark, extra: true })), 'Line 3 of the marks file is a mark that is missing something or has something extra.'],
      [withLine(2, JSON.stringify({ ...mark, first: { grade: 'excellent', at: AT } })), 'Line 3'],
      [withLine(2, JSON.stringify({ ...mark, first: { grade: 'lapsed', at: 'yesterday' } })), 'Line 3'],
      [withLine(2, JSON.stringify({ ...mark, changes: 2 })), 'Line 3 of the marks file says a mark was changed in one place and not in another.'],
      [[...good, good[2]].join('\n'), 'Line 4 of the marks file marks a a second time.'],
      [[...good, good[1]].join('\n'), 'Line 4 of the marks file has a sample number that is not higher than the one before it.'],
      [withLine(1, `{"type":"sample","id":1,"seed":1,"created_at":"${AT}","sids":["a","a"]}`), 'Line 2 of the marks file lists the same answer twice.'],
      [withLine(1, `{"type":"sample","id":1,"seed":1,"created_at":"${AT}","sids":[]}`), 'Line 2 of the marks file is a sample that is missing something or has something extra.'],
    ];
    for (const [text, says] of cases) {
      let thrown: unknown;
      try { parseOwnerMarks(text); } catch (error) { thrown = error; }
      expect(thrown, says).toBeInstanceOf(OwnerMarksError);
      expect((thrown as Error).message, says).toContain(says);
      // The message is for the owner, and never quotes what the line held.
      expect((thrown as Error).message).not.toMatch(/lapsed|partial|recalled/);
    }
  });
});

describe('the three comparisons', () => {
  const pairs = (list: [AuditGrade, AuditGrade][]) => list.map(([first, second]) => ({ first, second }));

  it('counts same grade, one step and two steps, each way', () => {
    const c = compareGrades(pairs([
      ['lapsed', 'lapsed'], ['partial', 'partial'], ['recalled', 'recalled'],
      ['partial', 'lapsed'], ['recalled', 'partial'], ['lapsed', 'partial'],
      ['recalled', 'lapsed'], ['lapsed', 'recalled'], ['lapsed', 'recalled'],
    ]), 9);
    expect(c).toMatchObject({ answers: 9, pairs: 9, exact: 3, oneHigher: 2, oneLower: 1, twoHigher: 1, twoLower: 2 });
    expect(c.exact + c.oneHigher + c.oneLower + c.twoHigher + c.twoLower).toBe(c.pairs);
  });

  it('uses the audit’s own weighted kappa, whichever way around the two are named', () => {
    // The worked example in graderAudit.test.ts: margins [2,1,1] and [1,2,1] give 0.8.
    const list: [AuditGrade, AuditGrade][] = [['lapsed', 'lapsed'], ['partial', 'lapsed'], ['partial', 'partial'], ['recalled', 'recalled']];
    expect(compareGrades(pairs(list), 4).kappa).toBeCloseTo(0.8);
    expect(compareGrades(pairs(list), 4).kappa).toBe(quadraticWeightedKappa(list.map(([given, g]) => ({ gold: g, given }))));
    expect(compareGrades(pairs(list.map(([a, b]) => [b, a])), 4).kappa).toBeCloseTo(0.8);
    expect(compareGrades(pairs(AUDIT_GRADES.map((g) => [g, g])), 3).kappa).toBe(1);
    // Nothing to compare, or every pair on one grade: kappa cannot be worked out.
    expect(compareGrades([], 0)).toMatchObject({ pairs: 0, exact: 0, kappa: null, tooSmall: true });
    expect(compareGrades(pairs([['partial', 'partial'], ['partial', 'partial']]), 2).kappa).toBeNull();
  });

  it('says a sample is too small below twenty answers, counting answers and not pairs', () => {
    const many = (n: number) => pairs(Array.from({ length: n }, (_, i) => [AUDIT_GRADES[i % 3]!, AUDIT_GRADES[i % 3]!]));
    expect(OWNER_KAPPA_MIN).toBe(20);
    expect(compareGrades(many(19), 19).tooSmall).toBe(true);
    expect(compareGrades(many(20), 20).tooSmall).toBe(false);
    // Sixty pairs from three runs on twenty answers is twenty answers; fifty-seven from nineteen is still too few.
    expect(compareGrades(many(60), 20).tooSmall).toBe(false);
    expect(compareGrades(many(57), 19).tooSmall).toBe(true);
  });

  const rows = [
    row('a1', 'assessor', 'partial', { graderGrades: ['lapsed', 'lapsed', 'lapsed'] }), row('a2', 'assessor', 'recalled'), row('a3', 'assessor', 'lapsed'),
    row('t1', 'transfer', 'lapsed'), row('t2', 'transfer', 'recalled'), row('e1', 'exam', 'partial'), row('c1', 'capstone', 'recalled'),
  ];
  const theAudit = audit([['a1', 'partial', ['lapsed', 'lapsed', 'lapsed']], ['a2', 'recalled', ['recalled', 'partial', 'failed']], ['a3', 'lapsed', ['lapsed', 'ungradable', 'lapsed']], ['zz', 'lapsed', ['recalled']]]);

  it('compares the owner with gold, the grader with the owner, and the grader with gold on the same answers', () => {
    const file = marked(rows, { a1: 'lapsed', a2: 'recalled', a3: 'recalled', t1: 'lapsed', t2: 'partial', e1: 'cant_judge' });
    const c = compareOwnerMarks(file, rows, theAudit);
    expect(c).toMatchObject({ marked: 6, cantJudge: 1, counted: 5, missing: [], stale: [], mockAudit: false });
    // Owner against gold: a1 one lower, a2 same, a3 two higher, t1 same, t2 one lower.
    expect(c.ownerVsGold).toMatchObject({ answers: 5, pairs: 5, exact: 2, oneHigher: 0, oneLower: 2, twoHigher: 1, twoLower: 0, tooSmall: true });
    // The grader: three answers both graded; a2's failed run and a3's ungradable run have no grade.
    expect(c.grader).toMatchObject({ answers: 3, skipped: 2 });
    // Against the owner (lapsed, recalled, recalled): a1 3 same; a2 same, one lower; a3 two lower twice.
    expect(c.grader!.vsOwner).toMatchObject({ answers: 3, pairs: 7, exact: 4, oneLower: 1, twoLower: 2, oneHigher: 0, twoHigher: 0 });
    // Against gold (partial, recalled, lapsed): a1 one lower three times; a2 same, one lower; a3 same twice.
    expect(c.grader!.vsGold).toMatchObject({ answers: 3, pairs: 7, exact: 3, oneLower: 4, twoLower: 0, oneHigher: 0, twoHigher: 0 });
    expect(c.bySet).toEqual([
      { set: 'assessor', marked: 3, cantJudge: 0, counted: 3, agree: 1 }, { set: 'transfer', marked: 2, cantJudge: 0, counted: 2, agree: 1 },
      { set: 'exam', marked: 1, cantJudge: 1, counted: 0, agree: 0 }, { set: 'capstone', marked: 0, cantJudge: 0, counted: 0, agree: 0 },
    ]);
    // Every answer where the owner and the gold grade differ is named, with what the grader gave.
    expect(c.differences.map((d) => [d.sid, d.owner, d.gold, d.grader])).toEqual([
      ['a1', 'lapsed', 'partial', ['lapsed', 'lapsed', 'lapsed']], ['a3', 'recalled', 'lapsed', ['lapsed', 'lapsed']], ['t2', 'partial', 'recalled', []],
    ]);
  });

  it('counts the first, blind mark and never a changed one', () => {
    let file = marked(rows, { a1: 'lapsed', a2: 'cant_judge' });
    file = withFlag(file, { sid: 'a1', flagged: true, note: 'Core missed.', at: LATER });
    // After seeing the gold grade the owner comes round on a1, and decides a2 after all.
    file = withMark(file, { sid: 'a1', grade: 'partial', at: LATER, row: rows[0]! });
    file = withMark(file, { sid: 'a2', grade: 'recalled', at: LATER, row: rows[1]! });
    const c = compareOwnerMarks(file, rows, null);
    expect(c).toMatchObject({ marked: 2, cantJudge: 1, counted: 1, grader: null });
    expect(c.ownerVsGold).toMatchObject({ exact: 0, oneLower: 1 });
    expect(c.changed).toEqual([{ sid: 'a1', first: 'lapsed', now: 'partial' }, { sid: 'a2', first: 'cant_judge', now: 'recalled' }]);
    expect(c.flagged).toEqual([]);
    // With no audit given, a difference still carries the grades from the set's last real audit.
    expect(c.differences[0]).toMatchObject({ sid: 'a1', grader: ['lapsed', 'lapsed', 'lapsed'], flagged: false });
  });

  it('leaves out what cannot be compared: a row that changed, a row that is gone, and a mock audit’s grades', () => {
    const file = marked(rows, { a1: 'partial', a2: 'recalled', t1: 'lapsed' });
    const now = [{ ...rows[0]!, hash: 'changed-text' }, { ...rows[1]!, row: { ...rows[1]!.row, gold_grade: 'partial' as const } }];
    const c = compareOwnerMarks(file, now, audit([['a1', 'partial', ['partial']], ['a2', 'recalled', ['recalled']]], 'mock'));
    expect(c).toMatchObject({ marked: 3, counted: 1, stale: ['a1'], missing: ['t1'], grader: null, mockAudit: true });
    // a2's gold grade was changed after it was marked: the figures use the grade as it is now, and say so.
    expect(c.goldChanged).toEqual([{ sid: 'a2', was: 'recalled', now: 'partial' }]);
    expect(c.ownerVsGold).toMatchObject({ exact: 0, oneHigher: 1 });
    expect(c.bySet[0]).toEqual({ set: 'assessor', marked: 2, cantJudge: 0, counted: 1, agree: 0 });
  });
});

describe('the report section', () => {
  const rows = pool(4);
  const report = (file: OwnerMarksFile | null, a: GraderAudit | null = null, problem: string | null = null) =>
    ownerReportPart(file ? compareOwnerMarks(file, rows, a) : null, problem);
  const text = (part: ReturnType<typeof ownerReportPart>) => part.section.join('\n');

  it('has a plain "no marks yet" form', () => {
    for (const part of [report(null), report(emptyOwnerMarks())]) {
      expect(part.section[0]).toBe('## The owner’s own marks');
      expect(text(part)).toContain('**No answers have been marked yet.**');
      expect(text(part)).toContain('Nothing in this section changes the verdict.');
      expect(text(part)).not.toContain('|');
      expect(part.headline).toBe('The verdict rests on the gold grades. The owner has not marked any answers by hand yet, so nothing here says how far those can be trusted.');
    }
  });

  it('says so when the marks file could not be read', () => {
    const part = report(null, null, 'Line 3 of the marks file is not valid JSON.');
    expect(text(part)).toContain('**The marks file could not be read, and was left as it is.** Line 3 of the marks file is not valid JSON.');
    expect(part.headline).toContain('could not be read');
  });

  it('warns when the sample is too small, counts "can’t judge" and names every difference', () => {
    const grades: Record<string, OwnerGrade> = { 'assessor-lapsed-0': 'lapsed', 'assessor-partial-0': 'lapsed', 'exam-recalled-0': 'lapsed', 'exam-recalled-1': 'cant_judge', 'transfer-lapsed-0': 'partial' };
    let file = marked(rows, grades);
    file = withFlag(file, { sid: 'exam-recalled-0', flagged: true, note: 'Wrong | language.', at: LATER });
    const a = audit([['assessor-lapsed-0', 'lapsed', ['lapsed', 'lapsed']], ['assessor-partial-0', 'partial', ['lapsed', 'partial']]]);
    const part = report(file, a);
    const body = text(part);
    expect(body).toContain('The owner has marked 5 answers by hand. Left out of the figures below: 1 marked “I can’t judge this one”. **4 answers are counted.**');
    expect(body).toContain('| Owner against gold | 4 | 4 | 1 | 1 | 1 | 0 | 1 | -0.333 (4 answers: too few to mean much) |');
    expect(body).toContain('| Grader against owner | 2 | 4 | 3 | 1 | 0 | 0 | 0 | 0.000 (2 answers: too few to mean much) |');
    expect(body).toContain('| Grader against gold, same answers | 2 | 4 | 3 | 0 | 1 | 0 | 0 | 0.500 (2 answers: too few to mean much) |');
    expect(body).toContain('**Too few answers to lean on.** The owner and the gold grade agree on 1 of 4, but with fewer than 20 counted answers');
    expect(body).toContain('The grader is compared with the owner on only 2 answers, which is too few for its kappa to mean much.');
    expect(body).toContain('| exam | 2 | 1 | 1 | 0 |');
    expect(body).toContain('| assessor-partial-0 | assessor | case-0 | lapsed | partial | lapsed, partial | no | no |  |');
    expect(body).toContain('| exam-recalled-0 | exam | case-0 | lapsed | recalled | not audited | yes | no | On the flag: Wrong \\| language. |');
    expect(body).toContain('| transfer-lapsed-0 | transfer | case-0 | partial | lapsed | not audited | no | no |  |');
    expect(body).toContain('Flagged as “the gold grade looks wrong”: exam-recalled-0.');
    expect(body).toContain('It changes nothing by itself: changing a gold row is an edit of the gold set');
    expect(part.headline).toBe('The verdict rests on the gold grades. The owner has marked 4 answers by hand and agrees with the gold grade on 1; that is too few to lean on (fewer than 20). See “The owner’s own marks” below.');
  });

  it('with twenty or more counted answers gives kappa without the warning, and says what the differences mean', () => {
    const twenty = rows.slice(0, 20);
    const agree = marked(rows, Object.fromEntries(twenty.map((r) => [r.row.sid, r.row.gold_grade])));
    expect(text(report(agree))).toContain('(20 answers) |');
    expect(text(report(agree))).not.toContain('too few');
    expect(text(report(agree))).toContain('**The gold grades held up on this sample.** The owner and the gold grade agree on all 20 counted answers.');
    expect(text(report(agree))).toContain('| None | | | | | | | | |');
    expect(text(report(agree))).toContain('No audit was given, so the grader is not compared here.');
    // Two of twenty differ, one of them by two steps.
    const differ = marked(rows, { ...Object.fromEntries(twenty.map((r) => [r.row.sid, r.row.gold_grade])), 'assessor-lapsed-0': 'recalled', 'assessor-partial-0': 'recalled' });
    const body = text(report(differ, audit([['nothing-marked', 'lapsed', ['lapsed']]])));
    expect(body).toContain('**The owner and the gold grade agree on 18 of 20 counted answers and differ on 2.** 1 difference is two steps apart, which is more than a matter of judgment. Each difference is listed below.');
    // The sample is picked, not drawn at random, so the report gives counts and never a rate for the gold sets as a whole.
    expect(body).toContain('**This is not a fair draw from the gold sets, so these counts are not an estimate of how many gold grades are wrong overall.**');
    expect(body).toContain('0 of the 20 counted answers are ones the grader moved in a real audit or the gold set itself calls arguable. 0 of the 2 differences are among them.');
    expect(body).not.toMatch(/in every 100|per cent|%/);
    expect(text(report(agree))).toContain('0 of the 20 counted answers are ones the grader moved in a real audit or the gold set itself calls arguable.');
    expect(text(report(agree))).not.toContain('among them');
    expect(body).toContain('This audit graded none of the answers the owner has counted marks on');
    expect(body).not.toContain('Grader against owner |');
    expect(text(report(differ, audit([['assessor-lapsed-0', 'lapsed', ['lapsed']]], 'mock')))).toContain('This is a mock audit, so its grades say nothing about the grader and are not compared with the owner’s marks.');
  });

  it('says how much of the sample was picked as hard, and how many of the differences are there', () => {
    const picked = rows.map((r, i) => (i < 5 ? { ...r, disputed: i < 3, moved: i < 3 ? 0 : 2 } : r));
    const grades = Object.fromEntries(picked.slice(0, 20).map((r, i) => [r.row.sid, i < 4 ? (r.row.gold_grade === 'lapsed' ? 'partial' : 'lapsed') : r.row.gold_grade] as const));
    const c = compareOwnerMarks(marked(picked, grades), picked, null);
    expect(c.hard).toEqual({ counted: 5, differ: 4 });
    expect(ownerReportPart(c).section.join('\n')).toContain('5 of the 20 counted answers are ones the grader moved in a real audit or the gold set itself calls arguable. 4 of the 4 differences are among them.');
  });

  it('does not compare the grader when the gold set has changed since the audit was run', () => {
    const a = audit([['assessor-lapsed-0', 'lapsed', ['recalled', 'recalled']], ['assessor-partial-0', 'partial', ['partial', 'partial']]]);
    const file = marked(rows, { 'assessor-lapsed-0': 'lapsed', 'assessor-partial-0': 'partial' });
    const fresh = compareOwnerMarks(file, rows, a);
    expect(fresh).toMatchObject({ auditOutOfDate: false, grader: { answers: 2 } });
    // The same audit, of a gold file that has since been edited: its grades could be of other text.
    const old = compareOwnerMarks(file, rows, a, { auditOutOfDate: true });
    expect(old).toMatchObject({ auditOutOfDate: true, grader: null, counted: 2 });
    expect(old.ownerVsGold).toEqual(fresh.ownerVsGold);
    const body = ownerReportPart(old).section.join('\n');
    expect(body).toContain('The gold set has changed since this audit was run.');
    expect(body).toContain('they are not compared with the owner’s marks');
    expect(body).not.toContain('Grader against owner |');
    // Nor do grades from any other audit slip into the table of differences: the rows here carry some.
    const carrying = rows.map((r) => (r.row.sid === 'assessor-lapsed-0' ? { ...r, graderGrades: ['recalled', 'recalled'] as GivenGrade[] } : r));
    const differs = marked(carrying, { 'assessor-lapsed-0': 'partial' });
    expect(compareOwnerMarks(differs, carrying, null).differences[0]!.grader).toEqual(['recalled', 'recalled']);
    expect(compareOwnerMarks(differs, carrying, a, { auditOutOfDate: true }).differences[0]!.grader).toEqual([]);
    expect(compareOwnerMarks(differs, carrying, { ...a, engine: 'mock' }).differences[0]!.grader).toEqual([]);
    expect(ownerReportPart(compareOwnerMarks(differs, carrying, a, { auditOutOfDate: true })).section.join('\n')).toContain('| assessor-lapsed-0 | assessor | case-0 | partial | lapsed | not audited |');
    // A mock audit is said to be a mock, whatever state the gold file is in.
    expect(compareOwnerMarks(file, rows, { ...a, engine: 'mock' }, { auditOutOfDate: true })).toMatchObject({ mockAudit: true, auditOutOfDate: false, grader: null });
  });

  it('lists changed marks, changed gold grades and left-out answers', () => {
    let file = marked([...rows, row('gone', 'exam', 'lapsed')], { 'assessor-lapsed-0': 'partial', 'assessor-lapsed-1': 'lapsed', 'assessor-lapsed-2': 'lapsed', gone: 'lapsed' });
    file = withMark(file, { sid: 'assessor-lapsed-0', grade: 'lapsed', at: LATER, row: rows.find((r) => r.row.sid === 'assessor-lapsed-0')! });
    const now = rows.map((r) => (r.row.sid === 'assessor-lapsed-1' ? { ...r, row: { ...r.row, gold_grade: 'partial' as const } } : r.row.sid === 'assessor-lapsed-2' ? { ...r, hash: 'x' } : r));
    const body = ownerReportPart(compareOwnerMarks(file, now, null)).section.join('\n');
    expect(body).toContain('Left out of the figures below: 1 whose text has changed since it was marked (assessor-lapsed-2); 1 no longer in the gold sets (gone). **2 answers are counted.**');
    expect(body).toContain('Marks the owner changed after the gold grade was shown (the first mark is still the one counted): assessor-lapsed-0 (partial to lapsed).');
    expect(body).toContain('Gold grades that were changed after the owner marked the answer (the figures use the gold grade as it is now): assessor-lapsed-1 (lapsed to partial).');
  });

  it('goes into the audit report without touching its verdict or its figures', () => {
    const items = rows.slice(0, 30).map((r) => ({ sid: r.row.sid, case_type: r.row.case_type, gold: r.row.gold_grade, disputed: false }));
    const a: GraderAudit = {
      schemaVersion: 1, startedAt: AT, finishedAt: LATER, engine: 'claude_code', identity: { goldHash: 'h', model: 'm', promptVersion: 'p' }, options: { runs: 3, sample: null, seed: 1 }, items,
      runs: [1, 2, 3].map((run) => ({ run, judgments: items.map((i): AuditJudgment => ({ sid: i.sid, run, status: 'graded', modelGrade: i.gold, finalGrade: i.gold, model: 'm', seconds: 1, inputTokens: 1, outputTokens: 1, calls: 1, failure: null })) })),
      stopReason: null,
    };
    const plain = renderAuditReport(a, null);
    // The owner disagrees with every gold grade there is: the verdict and every audit figure stay as they were.
    const allWrong = marked(rows, Object.fromEntries(rows.slice(0, 30).map((r) => [r.row.sid, r.row.gold_grade === 'lapsed' ? 'recalled' : 'lapsed'] as const)));
    const part = ownerReportPart(compareOwnerMarks(allWrong, rows, a));
    const full = renderAuditReport(a, null, part);
    expect(plain).toContain('Verdict: **PASS**');
    expect(plain).not.toContain('The owner’s own marks');
    const added = [part.headline, '', ...part.section, 'What the owner’s marks say so far is in the section on them above.', ''];
    expect(full.split('\n').filter((line) => !added.includes(line))).toEqual(plain.split('\n').filter((line) => !added.includes(line)));
    expect(full.indexOf(part.headline)).toBeLessThan(full.indexOf('## Overall'));
    expect(full.indexOf('## The owner’s own marks')).toBeGreaterThan(full.indexOf('## Every graded-up judgment'));
    expect(full.indexOf('## The owner’s own marks')).toBeLessThan(full.indexOf('## Run identity'));
    expect(full).toContain('| Grader against owner | 30 | 90 |');
    expect(full).toContain('What the owner’s marks say so far is in the section on them above.');
  });
});
