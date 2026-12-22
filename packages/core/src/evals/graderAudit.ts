// Audit calculations deliberately have no I/O; saved results contain no learner answers.
export const AUDIT_GRADES = ['lapsed', 'partial', 'recalled'] as const;
export type AuditGrade = typeof AUDIT_GRADES[number];
export type GivenGrade = AuditGrade | 'ungradable';
const ORDER: Record<AuditGrade, number> = { lapsed: 0, partial: 1, recalled: 2 };

export interface GoldRow {
  sid: string;
  case_type: string;
  topic: string;
  node: string;
  claim: string;
  rubric: string[];
  probe: string;
  production: string;
  confidence: number | null;
  kind: 'review' | 'encode' | 'transfer' | 'exam';
  gold_grade: AuditGrade;
  rationale: string;
  node_kind?: 'procedure';
  disputed?: unknown;
  alignment?: string;
  assessment_kind?: 'transfer' | 'exam' | 'capstone';
  item_type?: 'free_recall' | 'free_response';
  rubric_details?: { id: string; points: number; core: boolean }[];
  model_answer_md?: string;
  capstone?: { brief_md: string; deliverable_md: string; descriptions: string[]; min_score: number };
  plan?: { criterion_id: string; status: 'met' | 'partly' | 'missed'; points_awarded: number; note: string }[];
  gold_passed?: boolean;
  leniency_trap?: boolean;
}

export interface AuditPair { gold: AuditGrade; given: AuditGrade }
export interface AuditItem { sid: string; case_type: string; gold: AuditGrade; disputed: boolean }
export interface AuditJudgment {
  sid: string;
  run: number;
  status: 'graded' | 'failed';
  modelGrade: GivenGrade | null;
  finalGrade: GivenGrade | null;
  model: string | null;
  seconds: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  failure: string | null;
}
export interface AuditIdentity { goldHash: string; model: string; promptVersion: string }
export interface GraderAudit {
  goldSet?: { file: string; constructionPlans: boolean };
  schemaVersion: 1;
  startedAt: string;
  finishedAt: string;
  engine: 'mock' | 'claude_code';
  identity: AuditIdentity;
  options: { runs: number; sample: number | null; seed: number };
  items: AuditItem[];
  runs: { run: number; judgments: AuditJudgment[] }[];
  stopReason: string | null;
}
export type ConfusionTable = Record<AuditGrade, Record<AuditGrade, number>>;
export interface GradeMetrics {
  judgments: number;
  valid: number;
  exact: number;
  agreement: number | null;
  qwk: number | null;
  leniencyBias: number | null;
  gradedUp: number;
  gradedDown: number;
  ungradable: number;
  failed: number;
  confusion: ConfusionTable;
  gradedUpByCaseType: Record<string, number>;
  consistentItems: number;
  consistencyItems: number;
  consistency: number | null;
  completeItems: number;
}
export interface AuditFigures {
  items: number;
  runs: number;
  final: GradeMetrics;
  modelGrade: GradeMetrics;
}
export interface AuditSummary extends AuditFigures {
  verdictFigures: AuditFigures;
  disputed: AuditFigures;
  perRun: (AuditFigures & { run: number })[];
  stopped: boolean;
}

/** Squared ordinal distance; the common /4 weight factor cancels in the ratio. */
export function quadraticWeightedKappa(pairs: readonly AuditPair[]): number | null {
  if (!pairs.length) return null;
  const gold = [0, 0, 0];
  const given = [0, 0, 0];
  let observed = 0;
  for (const pair of pairs) {
    const a = ORDER[pair.gold];
    const b = ORDER[pair.given];
    gold[a] = gold[a]! + 1;
    given[b] = given[b]! + 1;
    observed += (a - b) ** 2;
  }
  let expected = 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) expected += gold[a]! * given[b]! * (a - b) ** 2;
  return expected === 0 ? null : 1 - observed * pairs.length / expected;
}

export function leniencyBias(pairs: readonly AuditPair[]): number | null {
  return pairs.length ? pairs.reduce((sum, p) => sum + ORDER[p.given] - ORDER[p.gold], 0) / (2 * pairs.length) : null;
}
export const gradedUp = (pairs: readonly AuditPair[]): number => pairs.filter((p) => ORDER[p.given] > ORDER[p.gold]).length;
export const gradedDown = (pairs: readonly AuditPair[]): number => pairs.filter((p) => ORDER[p.given] < ORDER[p.gold]).length;

function isStanding(grade: GivenGrade | null): grade is AuditGrade {
  return grade !== null && grade !== 'ungradable';
}

function metrics(items: readonly AuditItem[], judgments: readonly AuditJudgment[], field: 'finalGrade' | 'modelGrade', expectedRuns: readonly number[]): GradeMetrics {
  const byId = new Map(items.map((item) => [item.sid, item]));
  const pairs: AuditPair[] = [];
  const confusion = Object.fromEntries(AUDIT_GRADES.map((g) => [g, { lapsed: 0, partial: 0, recalled: 0 }])) as ConfusionTable;
  const gradedUpByCaseType: Record<string, number> = {};
  let failed = 0;
  let ungradable = 0;
  const selected = judgments.filter((j) => byId.has(j.sid));
  for (const item of items) gradedUpByCaseType[item.case_type] = 0;
  for (const j of selected) {
    const item = byId.get(j.sid)!;
    const given = j[field];
    if (j.status === 'failed' || given === null) { failed++; continue; }
    if (given === 'ungradable') { ungradable++; continue; }
    pairs.push({ gold: item.gold, given });
    confusion[item.gold][given]++;
    if (ORDER[given] > ORDER[item.gold]) gradedUpByCaseType[item.case_type] = (gradedUpByCaseType[item.case_type] ?? 0) + 1;
  }
  let consistentItems = 0;
  let completeItems = 0;
  for (const item of items) {
    const entries = selected.filter((j) => j.sid === item.sid);
    // Missing, failed and ungradable runs cannot count as consistent grading.
    const complete = expectedRuns.length > 0 && entries.length === expectedRuns.length && expectedRuns.every((run) => entries.filter((j) => j.run === run && j.status === 'graded' && isStanding(j[field])).length === 1);
    if (complete) {
      completeItems++;
      if (new Set(entries.map((j) => j[field])).size === 1) consistentItems++;
    }
  }
  const exact = pairs.filter((p) => p.gold === p.given).length;
  return {
    judgments: selected.length, valid: pairs.length, exact, agreement: pairs.length ? exact / pairs.length : null,
    qwk: quadraticWeightedKappa(pairs), leniencyBias: leniencyBias(pairs), gradedUp: gradedUp(pairs), gradedDown: gradedDown(pairs),
    failed, ungradable, confusion, gradedUpByCaseType, consistentItems, consistencyItems: items.length,
    consistency: items.length ? consistentItems / items.length : null, completeItems,
  };
}

function figures(items: readonly AuditItem[], judgments: readonly AuditJudgment[], expectedRuns: readonly number[]): AuditFigures {
  const runs = expectedRuns.filter((run) => items.length > 0 && items.every((item) => judgments.some((j) => j.sid === item.sid && j.run === run))).length;
  return { items: items.length, runs, final: metrics(items, judgments, 'finalGrade', expectedRuns), modelGrade: metrics(items, judgments, 'modelGrade', expectedRuns) };
}

export function auditRun(run: number, judgments: readonly AuditJudgment[], items: readonly AuditItem[]): AuditFigures & { run: number } {
  return { run, ...figures(items, judgments.filter((j) => j.run === run), [run]) };
}

export function summarizeAudit(audit: GraderAudit): AuditSummary {
  const judgments = audit.runs.flatMap((r) => r.judgments);
  const expected = Array.from({ length: audit.options.runs }, (_, i) => i + 1);
  return {
    ...figures(audit.items, judgments, expected),
    verdictFigures: figures(audit.items.filter((i) => !i.disputed), judgments, expected),
    disputed: figures(audit.items.filter((i) => i.disputed), judgments, expected),
    perRun: audit.runs.map((r) => auditRun(r.run, r.judgments, audit.items)),
    stopped: audit.stopReason !== null,
  };
}

export interface AuditVerdict { status: 'pass' | 'warn' | 'fail'; reasons: string[] }
export function auditVerdict(summary: AuditSummary, options: { minItems?: number; minRuns?: number } = {}): AuditVerdict {
  const figures = summary.verdictFigures;
  const final = figures.final;
  const reasons: string[] = [];
  if (final.completeItems < (options.minItems ?? 30) || figures.runs < (options.minRuns ?? 3)) reasons.push(`Too small to judge: ${final.completeItems} fully graded undisputed items, ${figures.runs} complete runs.`);
  if (final.qwk === null) reasons.push('QWK is undefined.');
  else if (final.qwk < 0.60) reasons.push(`QWK ${final.qwk.toFixed(3)} is below 0.60.`);
  if (final.leniencyBias !== null && final.leniencyBias > 0.15) reasons.push(`Leniency bias ${final.leniencyBias.toFixed(3)} is above 0.15.`);
  if (summary.stopped) reasons.push('The audit stopped early; complete it before validating the grader.');
  if (reasons.length) return { status: 'fail', reasons };
  if (final.qwk! < 0.70) return { status: 'warn', reasons: [`QWK ${final.qwk!.toFixed(3)} is below 0.70.`] };
  return { status: 'pass', reasons: ['QWK is at least 0.70 and leniency bias is at most 0.15.'] };
}

export function auditIdentity(identity: AuditIdentity): AuditIdentity {
  return { goldHash: identity.goldHash, model: identity.model, promptVersion: identity.promptVersion };
}

export function auditExpired(audit: Pick<GraderAudit, 'identity' | 'finishedAt'>, current: AuditIdentity, now: Date | number | string): boolean {
  const finished = Date.parse(audit.finishedAt);
  const at = now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : now;
  return !Number.isFinite(finished) || !Number.isFinite(at) ||
    (['goldHash', 'model', 'promptVersion'] as const).some((key) => audit.identity[key] !== current[key]) || at >= finished + 90 * 86_400_000;
}

/** Constrained proportional allocation, then a seeded shuffle within each grade. */
export function sampleGold(rows: readonly GoldRow[], size: number, seed: number): GoldRow[] {
  if (!Number.isSafeInteger(size) || size < 3 || size > rows.length) throw new Error(`--sample must be between 3 and ${rows.length}.`);
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const groups = AUDIT_GRADES.map((grade) => rows.filter((r) => r.gold_grade === grade));
  if (groups.some((g) => !g.length)) throw new Error('The gold set needs all three grades.');
  const quotas = groups.map((g) => size * g.length / rows.length);
  const counts = groups.map(() => 1);
  for (let allocated = 3; allocated < size; allocated++) {
    let best = -1;
    for (let i = 0; i < groups.length; i++) if (counts[i]! < groups[i]!.length && (best === -1 || quotas[i]! - counts[i]! > quotas[best]! - counts[best]!)) best = i;
    counts[best] = counts[best]! + 1;
  }
  const selected = new Set<string>();
  groups.forEach((group, index) => {
    for (let i = group.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [group[i], group[j]] = [group[j]!, group[i]!];
    }
    for (const row of group.slice(0, counts[index])) selected.add(row.sid);
  });
  return rows.filter((r) => selected.has(r.sid));
}

const number = (n: number | null) => n === null ? 'undefined' : n.toFixed(3);
const percent = (n: number | null) => n === null ? 'undefined' : `${(100 * n).toFixed(1)}%`;
const cell = (value: string) => value.replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');

function metricTable(figures: AuditFigures): string[] {
  return [
    '| Measure | App final grade | Grader own grade |', '| --- | ---: | ---: |',
    ...([
      ['Judgments', (m: GradeMetrics) => String(m.judgments)],
      ['Valid judgments', (m: GradeMetrics) => String(m.valid)],
      ['Graded up', (m: GradeMetrics) => String(m.gradedUp)],
      ['Graded down', (m: GradeMetrics) => String(m.gradedDown)],
      ['QWK', (m: GradeMetrics) => number(m.qwk)],
      ['Leniency bias', (m: GradeMetrics) => number(m.leniencyBias)],
      ['Exact agreement', (m: GradeMetrics) => `${m.exact}/${m.valid} (${percent(m.agreement)})`],
      ['Consistency', (m: GradeMetrics) => `${m.consistentItems}/${m.consistencyItems} (${percent(m.consistency)})`],
      ['Ungradable', (m: GradeMetrics) => String(m.ungradable)],
      ['Failed', (m: GradeMetrics) => String(m.failed)],
    ] as const).map(([label, value]) => `| ${label} | ${value(figures.final)} | ${value(figures.modelGrade)} |`),
  ];
}

/**
 * What the owner's own marks add to the report (built by `ownerMarks.ts::ownerReportPart`): one line
 * under the verdict, and a section of its own. It is text only: nothing in it reaches the verdict.
 */
export interface OwnerReportPart { headline: string; section: readonly string[] }

export function renderAuditReport(audit: GraderAudit, previous: GraderAudit | null, owner: OwnerReportPart | null = null): string {
  const summary = summarizeAudit(audit);
  const verdict = auditVerdict(summary);
  const lines: string[] = [];
  if (audit.engine === 'mock') lines.push('Demo grading: this mock audit measures the harness, not the grader.', '');
  lines.push('# Grader audit', '', `Verdict: **${verdict.status.toUpperCase()}**. ${verdict.reasons.join(' ')}`, '',
    `**Headline: ${summary.final.gradedUp} judgments graded up out of ${summary.final.judgments} judgments (${summary.final.valid} gradable).**`, '',
    `Verdict figures exclude ${summary.disputed.items} disputed items: ${summary.verdictFigures.final.gradedUp} graded up out of ${summary.verdictFigures.final.judgments} judgments.`, '');
  if (owner) lines.push(owner.headline, '');
  if (audit.stopReason) lines.push(`Stopped early: ${audit.stopReason}`, '');
  lines.push('## Overall', '', ...metricTable(summary), '', 'Ungradable and failed judgments are counted above and excluded from QWK, bias, agreement and confusion tables. Consistency requires a valid grade in every requested run; missing judgments never count as consistent.', '',
    '## Undisputed verdict figures', '', ...metricTable(summary.verdictFigures), '', '## Disputed items (excluded from verdict)', '',
    `Items: ${audit.items.filter((i) => i.disputed).map((i) => cell(i.sid)).join(', ') || 'none'}.`, '', ...metricTable(summary.disputed), '');
  for (const run of summary.perRun) lines.push(`## Run ${run.run}`, '', ...metricTable(run), '');
  lines.push('## Confusion tables', '', 'Rows are gold grades; columns are given grades.');
  for (const [label, metrics] of [['App final grade', summary.final], ['Grader own grade', summary.modelGrade]] as const) {
    lines.push('', `### ${label}`, '', '| Gold / given | lapsed | partial | recalled |', '| --- | ---: | ---: | ---: |');
    for (const grade of AUDIT_GRADES) lines.push(`| ${grade} | ${AUDIT_GRADES.map((given) => metrics.confusion[grade][given]).join(' | ')} |`);
  }
  lines.push('', '## Graded up by case type', '', '| Case type | App final grade | Grader own grade |', '| --- | ---: | ---: |');
  for (const kind of Object.keys(summary.final.gradedUpByCaseType).sort()) lines.push(`| ${cell(kind)} | ${summary.final.gradedUpByCaseType[kind]} | ${summary.modelGrade.gradedUpByCaseType[kind] ?? 0} |`);
  lines.push('', '## Every graded-up judgment', '', '| Grade source | sid | Case type | Gold | Given | Run | Disputed |', '| --- | --- | --- | --- | --- | ---: | --- |');
  const items = new Map(audit.items.map((i) => [i.sid, i]));
  let up = 0;
  for (const run of audit.runs) for (const j of run.judgments) {
    const item = items.get(j.sid);
    if (!item || j.status !== 'graded') continue;
    for (const [label, given] of [['App final', j.finalGrade], ['Grader own', j.modelGrade]] as const) {
      if (isStanding(given) && ORDER[given] > ORDER[item.gold]) {
        lines.push(`| ${label} | ${cell(j.sid)} | ${cell(item.case_type)} | ${item.gold} | ${given} | ${j.run} | ${item.disputed ? 'yes' : 'no'} |`);
        up++;
      }
    }
  }
  if (!up) lines.push('| None | | | | | | |');
  if (owner) lines.push('', ...owner.section.slice(0, owner.section.at(-1) === '' ? -1 : undefined));
  lines.push('', '## Run identity', '', `- Date: ${audit.startedAt} to ${audit.finishedAt}`, `- Engine: ${audit.engine}`, `- Model: ${cell(audit.identity.model)}`,
    `- Prompt version: ${cell(audit.identity.promptVersion)}`, `- Gold hash: ${cell(audit.identity.goldHash)}`,
    `- Items: ${audit.items.length}; runs: ${summary.runs} complete of ${audit.options.runs} requested; seed: ${audit.options.seed}; sample: ${audit.options.sample ?? 'all'}`,
    `- Usage: ${audit.runs.flatMap((r) => r.judgments).reduce((n, j) => n + j.calls, 0)} calls (including repairs).`, '', '## Changes since previous audit', '');
  if (!previous) lines.push('No previous audit in this results folder.');
  else {
    const before = summarizeAudit(previous);
    const changes = (Object.keys(audit.identity) as (keyof AuditIdentity)[]).filter((key) => audit.identity[key] !== previous.identity[key]);
    lines.push(`Previous: ${previous.finishedAt} (${previous.engine}). Identity changes: ${changes.join(', ') || 'none'}.`, '',
      `Items: ${before.items} to ${summary.items}; complete runs: ${before.runs} to ${summary.runs}.`);
    const sameSample = audit.items.length === previous.items.length && audit.items.every((i) => previous.items.some((p) => p.sid === i.sid && p.gold === i.gold && p.disputed === i.disputed));
    if (!sameSample || previous.options.runs !== audit.options.runs || previous.engine !== audit.engine) lines.push('', 'The engine, selected items or requested runs differ; these figures are not directly comparable.');
    for (const [label, beforeMetrics, afterMetrics] of [['App final', before.final, summary.final], ['Grader own', before.modelGrade, summary.modelGrade]] as const) {
      lines.push('', `${label}: graded up ${beforeMetrics.gradedUp}/${beforeMetrics.judgments} to ${afterMetrics.gradedUp}/${afterMetrics.judgments}; QWK ${number(beforeMetrics.qwk)} to ${number(afterMetrics.qwk)}; leniency bias ${number(beforeMetrics.leniencyBias)} to ${number(afterMetrics.leniencyBias)}; agreement ${percent(beforeMetrics.agreement)} to ${percent(afterMetrics.agreement)}; consistency ${percent(beforeMetrics.consistency)} to ${percent(afterMetrics.consistency)}.`);
    }
  }
  lines.push('', audit.goldSet?.constructionPlans
    ? 'A model wrote both the synthetic answers and the criterion plans. Code checks label consistency with those plans, not the correctness of the plans. Independent adjudication is still needed.'
    : 'The gold set was written by the same model family that grades it, so agreement is partly circular. Only the owner’s own adjudication fixes that.', '');
  if (owner) lines.splice(-1, 0, '', 'What the owner’s marks say so far is in the section on them above.');
  return lines.join('\n');
}
