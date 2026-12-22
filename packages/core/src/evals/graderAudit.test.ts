import { describe, expect, it } from 'vitest';
import { answerGradeTask } from '../grading/receipts';
import { judge } from '../grading/grade';
import type { TaskContext } from '../tasks/types';
import { goldToGradeItem, gradeAuditTask } from './auditTask';
import {
  AUDIT_GRADES, auditExpired, auditIdentity, auditRun, auditVerdict, gradedDown, gradedUp,
  leniencyBias, quadraticWeightedKappa, renderAuditReport, sampleGold, summarizeAudit,
  type AuditGrade, type AuditJudgment, type AuditPair, type GoldRow, type GraderAudit,
} from './graderAudit';

function gold(overrides: Partial<GoldRow> = {}): GoldRow {
  return {
    sid: 'sid-allowed', kind: 'review', probe: 'question-allowed', claim: 'claim-allowed',
    rubric: ['core-allowed', 'second-allowed', 'third-allowed'], production: 'answer-allowed', confidence: 75,
    case_type: 'case-forbidden', topic: 'topic-forbidden', node: 'node-forbidden', gold_grade: 'lapsed',
    rationale: 'rationale-forbidden', alignment: 'alignment-forbidden', disputed: 'disputed-forbidden', ...overrides,
  };
}

function audit(size = 30, runs = 3): GraderAudit {
  const items = Array.from({ length: size }, (_, i) => ({ sid: `sid-${i}`, case_type: i % 2 ? 'fluent' : 'slip', gold: AUDIT_GRADES[i % 3]!, disputed: false }));
  return {
    schemaVersion: 1, startedAt: '2026-11-12T12:00:00.000Z', finishedAt: '2026-11-12T12:00:01.000Z', engine: 'mock',
    identity: auditIdentity({ goldHash: 'gold-1', model: 'mock', promptVersion: 'prompt-1' }),
    options: { runs, sample: null, seed: 1 }, items,
    runs: Array.from({ length: runs }, (_, i) => ({ run: i + 1, judgments: items.map((item): AuditJudgment => ({
      sid: item.sid, run: i + 1, status: 'graded', modelGrade: item.gold, finalGrade: item.gold,
      model: 'mock', seconds: 0.1, inputTokens: 1, outputTokens: 2, calls: 1, failure: null,
    })) })), stopReason: null,
  };
}

describe('ordinal audit measures', () => {
  it('gives perfect agreement 1, chance 0 and reversed order a negative kappa', () => {
    expect(quadraticWeightedKappa(AUDIT_GRADES.map((grade) => ({ gold: grade, given: grade })))).toBe(1);
    expect(quadraticWeightedKappa(AUDIT_GRADES.flatMap((gold) => AUDIT_GRADES.map((given) => ({ gold, given }))))).toBe(0);
    expect(quadraticWeightedKappa([{ gold: 'lapsed', given: 'recalled' }, { gold: 'partial', given: 'partial' }, { gold: 'recalled', given: 'lapsed' }])).toBe(-1);
  });

  it('matches a worked example and handles undefined expected disagreement', () => {
    // Gold margins [2,1,1], given [1,2,1]; squared observed sum=1.
    // Expected sum=(12+2+6)/4=5, hence QWK=1-1/5=0.8.
    const pairs: AuditPair[] = [{ gold: 'lapsed', given: 'lapsed' }, { gold: 'lapsed', given: 'partial' }, { gold: 'partial', given: 'partial' }, { gold: 'recalled', given: 'recalled' }];
    expect(quadraticWeightedKappa(pairs)).toBeCloseTo(0.8);
    expect(quadraticWeightedKappa([])).toBeNull();
    expect(quadraticWeightedKappa([{ gold: 'partial', given: 'partial' }])).toBeNull();
    expect(quadraticWeightedKappa([{ gold: 'lapsed', given: 'recalled' }])).toBe(0);
  });

  it('scales signed leniency and counts directions', () => {
    const up: AuditPair = { gold: 'lapsed', given: 'recalled' };
    const down: AuditPair = { gold: 'recalled', given: 'lapsed' };
    expect(leniencyBias([up])).toBe(1);
    expect(leniencyBias([down])).toBe(-1);
    expect(leniencyBias([{ gold: 'lapsed', given: 'partial' }])).toBe(0.5);
    expect(leniencyBias([up, down])).toBe(0);
    expect(leniencyBias([])).toBeNull();
    expect(gradedUp([up, down, up])).toBe(2);
    expect(gradedDown([up, down, up])).toBe(1);
    expect(gradedUp([])).toBe(0);
  });
});

describe('audit summaries', () => {
  it('reports overall, per run, confusion, cases and distinct model/final grades', () => {
    const a = audit();
    const item = goldToGradeItem(gold());
    const result = judge(item.item.rubric, { grade: 'recalled', criteria: [] });
    const j = a.runs[0]!.judgments[0]!;
    j.modelGrade = result.modelGrade;
    j.finalGrade = result.grade;
    const s = summarizeAudit(a);
    expect(s.final).toMatchObject({ judgments: 90, valid: 90, exact: 90, qwk: 1, gradedUp: 0, consistency: 1 });
    expect(s.modelGrade).toMatchObject({ exact: 89, gradedUp: 1, gradedDown: 0 });
    expect(s.modelGrade.confusion.lapsed.recalled).toBe(1);
    expect(s.modelGrade.gradedUpByCaseType.slip).toBe(1);
    expect(s.perRun).toHaveLength(3);
    expect(s.perRun[0]!.modelGrade.gradedUp).toBe(1);
    expect(auditRun(2, a.runs.flatMap((r) => r.judgments), a.items).final.judgments).toBe(30);
  });

  it('counts failures and ungradable judgments but excludes them from ordinal figures', () => {
    const a = audit(3);
    a.runs[0]!.judgments[0]!.status = 'failed';
    a.runs[0]!.judgments[0]!.modelGrade = null;
    a.runs[0]!.judgments[0]!.finalGrade = null;
    a.runs[1]!.judgments[1]!.modelGrade = 'ungradable';
    a.runs[1]!.judgments[1]!.finalGrade = 'ungradable';
    const s = summarizeAudit(a);
    for (const m of [s.final, s.modelGrade]) {
      expect(m).toMatchObject({ judgments: 9, valid: 7, exact: 7, failed: 1, ungradable: 1, qwk: 1, leniencyBias: 0, completeItems: 1, consistentItems: 1 });
      expect(Object.values(m.confusion).flatMap(Object.values).reduce((n, count) => n + count, 0)).toBe(7);
      expect(m.consistency).toBeCloseTo(1 / 3);
    }
  });

  it('counts only complete, valid, unchanged grades as consistent', () => {
    const a = audit(3);
    a.runs[1]!.judgments[0]!.finalGrade = 'partial';
    a.runs[2]!.judgments.pop();
    const s = summarizeAudit(a);
    expect(s.final.consistency).toBeCloseTo(1 / 3);
    expect(s.modelGrade.consistency).toBeCloseTo(2 / 3);
    expect(s.runs).toBe(2);
    expect(s.final.completeItems).toBe(2);
    expect(summarizeAudit({ ...a, items: [], runs: [] }).final.consistency).toBeNull();
  });

  it('excludes disputed items from every verdict measure and reports them apart', () => {
    const a = audit(33);
    for (const item of a.items.slice(30)) item.disputed = true;
    for (const run of a.runs) for (const j of run.judgments.slice(30)) j.finalGrade = j.modelGrade = 'recalled';
    const s = summarizeAudit(a);
    expect(s.disputed.items).toBe(3);
    expect(s.disputed.final.judgments).toBe(9);
    expect(s.final.gradedUp).toBe(6);
    expect(s.verdictFigures.final).toMatchObject({ judgments: 90, gradedUp: 0, qwk: 1, completeItems: 30 });
    expect(auditVerdict(s).status).toBe('pass');
    a.items[0]!.disputed = true;
    expect(auditVerdict(summarizeAudit(a)).reasons.join(' ')).toContain('Too small');
  });
});

describe('verdict', () => {
  it.each([
    [0.59, 0, 'fail'], [0.60, 0, 'warn'], [0.699, 0, 'warn'], [0.70, 0.15, 'pass'],
    [1, 0.151, 'fail'], [null, 0, 'fail'], [1, -0.9, 'pass'],
  ] as const)('QWK %s and bias %s gives %s', (qwk, bias, status) => {
    const s = summarizeAudit(audit());
    s.verdictFigures.final.qwk = qwk;
    s.verdictFigures.final.leniencyBias = bias;
    expect(auditVerdict(s).status).toBe(status);
    expect(auditVerdict(s).reasons.length).toBeGreaterThan(0);
  });

  it('fails too few items, too few runs, incomplete runs and early stopping', () => {
    for (const a of [audit(29), audit(30, 2)]) expect(auditVerdict(summarizeAudit(a)).reasons.join(' ')).toContain('Too small to judge');
    const a = audit();
    a.runs.pop();
    expect(auditVerdict(summarizeAudit(a)).status).toBe('fail');
    const stopped = audit();
    stopped.stopReason = 'Rate limit.';
    expect(auditVerdict(summarizeAudit(stopped)).status).toBe('fail');
  });

  it('fails a perfectly consistent but wrong grader', () => {
    const a = audit();
    const reverse: Record<AuditGrade, AuditGrade> = { lapsed: 'recalled', partial: 'partial', recalled: 'lapsed' };
    for (const r of a.runs) for (const j of r.judgments) j.finalGrade = reverse[j.finalGrade as AuditGrade];
    const s = summarizeAudit(a);
    expect(s.final.consistency).toBe(1);
    expect(s.final.qwk).toBe(-1);
    expect(auditVerdict(s).status).toBe('fail');
  });
});

describe('identity and expiration', () => {
  it('copies only identity parts and expires for each changed part', () => {
    const a = audit();
    const current = auditIdentity(a.identity);
    expect(current).toEqual(a.identity);
    expect(current).not.toBe(a.identity);
    expect(auditExpired(a, current, a.finishedAt)).toBe(false);
    for (const key of ['goldHash', 'model', 'promptVersion'] as const) expect(auditExpired(a, { ...current, [key]: 'changed' }, a.finishedAt)).toBe(true);
  });

  it('expires exactly 90 days after finish and rejects invalid dates', () => {
    const a = audit();
    const deadline = Date.parse(a.finishedAt) + 90 * 86_400_000;
    expect(auditExpired(a, a.identity, deadline - 1)).toBe(false);
    expect(auditExpired(a, a.identity, new Date(deadline))).toBe(true);
    expect(auditExpired(a, a.identity, new Date(deadline + 1).toISOString())).toBe(true);
    expect(auditExpired({ ...a, finishedAt: '' }, a.identity, deadline)).toBe(true);
    expect(auditExpired(a, a.identity, 'bad-date')).toBe(true);
  });
});

describe('blind task input', () => {
  it('whitelists fields and values and matches the typed-answer fields', () => {
    const row = gold();
    const item = goldToGradeItem(row);
    const json = JSON.stringify(item);
    for (const key of ['gold_grade', 'rationale', 'case_type', 'topic', 'node', 'disputed', 'alignment'] as const) {
      expect(json).not.toContain(`"${key}":`);
      expect(json).not.toContain(JSON.stringify(row[key]));
    }
    expect(item).toEqual({
      sid: row.sid, kind: 'review', production: row.production, production_truncated: false, confidence: 70,
      tool_results: [], measurement_notes: [], appeal: null,
      item: { type: 'free_recall', node_kind: 'concept', claim: row.claim, prompt_md: row.probe, answer_key: null,
        rubric: row.rubric.map((criterion, i) => ({ id: `c${i + 1}`, criterion, points: 1, core: i === 0 })) },
    });
    expect(goldToGradeItem(gold({ node_kind: 'procedure' })).item).toMatchObject({ type: 'worked_problem', node_kind: 'procedure' });
    expect(goldToGradeItem(gold({ production: `  ${'a'.repeat(6001)}  ` }))).toMatchObject({ production: 'a'.repeat(6000), production_truncated: true });
  });

  it.each([[-Number.MAX_VALUE, 25], [-20, 25], [25, 25], [37.5, 25], [38, 50], [50, 50], [60, 50], [65, 70], [70, 70], [80, 70], [81, 90], [90, 90], [120, 90], [Number.MAX_VALUE, 90]])('maps confidence %s to %s with ties downward', (confidence, expected) => {
    expect(goldToGradeItem(gold({ confidence })).confidence).toBe(expected);
  });

  it('uses the production task contract and validates params rather than reading an attempt', () => {
    for (const key of ['id', 'promptFile', 'tier', 'schemaVersion', 'outputSchema'] as const) expect(gradeAuditTask[key]).toBe(answerGradeTask[key]);
    const ctx: TaskContext = { profileId: null, ref: { kind: 'audit', id: 'one' }, params: { items: [goldToGradeItem(gold())] } };
    // These hooks must not access a database or persist anything.
    const db = undefined as never;
    expect(gradeAuditTask.getRevision(db, ctx)).toBe(0);
    expect(gradeAuditTask.buildInput(db, ctx)).toEqual({ items: ctx.params!.items, feedback_tone: 'warm and plain' });
    expect(gradeAuditTask.postValidate!(db, ctx, { results: [], warnings: [] }).join(' ')).toContain('expected exactly one');
    expect(gradeAuditTask.onResult(db, ctx, { results: [], warnings: [] }, { instanceId: 'x', now: 0 })).toBeUndefined();
    expect(() => gradeAuditTask.buildInput(db, { ...ctx, params: { items: [] } })).toThrow('one item');
  });
});

describe('stratified sample', () => {
  const rows = Array.from({ length: 89 }, (_, i) => gold({ sid: String(i), gold_grade: i < 39 ? 'lapsed' : i < 56 ? 'partial' : 'recalled' }));
  it('is reproducible, unique, proportional and preserves the input', () => {
    const before = structuredClone(rows);
    const selected = sampleGold(rows, 12, 1);
    expect(selected).toEqual(sampleGold(rows, 12, 1));
    expect(selected).not.toEqual(sampleGold(rows, 12, 2));
    expect(new Set(selected.map((r) => r.sid)).size).toBe(12);
    expect(AUDIT_GRADES.map((g) => selected.filter((r) => r.gold_grade === g).length)).toEqual([5, 2, 5]);
    expect(rows).toEqual(before);
    expect(sampleGold(rows, 89, 1)).toEqual(rows);
    expect(new Set(sampleGold(rows, 3, 1).map((r) => r.gold_grade)).size).toBe(3);
  });
  it('rejects invalid sample sizes and absent grade strata', () => {
    for (const size of [0, 2, 90, 3.5]) expect(() => sampleGold(rows, size, 1)).toThrow('--sample');
    expect(() => sampleGold(rows.slice(0, 10), 3, 1)).toThrow('three grades');
  });
});

describe('report', () => {
  it('puts the Demo warning first and contains the headline, identity and circularity note', () => {
    const a = audit();
    a.runs[0]!.judgments[0]!.finalGrade = a.runs[0]!.judgments[0]!.modelGrade = 'recalled';
    a.items[0]!.disputed = true;
    const report = renderAuditReport(a, null);
    expect(report.startsWith('Demo grading:')).toBe(true);
    expect(report).toContain('measures the harness, not the grader');
    expect(report).toContain('Headline: 1 judgments graded up out of 90 judgments');
    expect(report).toContain('| App final | sid-0 | slip | lapsed | recalled | 1 | yes |');
    for (const text of ['same model family', 'partly circular', 'owner’s own adjudication', 'Confusion tables', 'Grader own grade', 'gold-1', 'prompt-1', 'Run 3', 'No previous audit', 'Disputed items']) expect(report).toContain(text);
    expect(report).not.toContain('answer-allowed');
    expect(renderAuditReport({ ...a, engine: 'claude_code' }, null)).not.toContain('Demo grading:');
  });

  it('compares the previous audit, marks differing samples and records early stops', () => {
    const a = audit();
    a.identity.model = 'new-model';
    a.stopReason = 'The engine reported a rate limit.';
    const report = renderAuditReport(a, audit(33));
    expect(report).toContain('Identity changes: model');
    expect(report).toContain('not directly comparable');
    expect(report).toContain('Stopped early: The engine reported a rate limit.');
    expect(report).toContain('App final: graded up');
    expect(report).toContain('Grader own: graded up');
  });
});
