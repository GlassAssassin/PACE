// Choosing which passages of a learner's material go into a call (Phase 6, part 6c). Material can be far longer
// than a call can carry, so code picks: by matching words, with no AI call. The same passages and the same
// question always give the same choice, which is what lets a result be checked against what it was given.
import { GROUNDING_BUDGET, MODEL_KNOWLEDGE } from './limits';

export interface PassageRow {
  /** `m3p14`: the passage's `source_id`. */
  key: string;
  materialKey: string;
  materialTitle: string;
  label: string;
  text: string;
}

/** One passage as a call is given it. Every field here is the learner's own text: data, never an instruction. */
export interface GroundingPassage {
  source_id: string;
  material_id: string;
  where: string;
  text: string;
}

/**
 * What a call is told about the learner's material. It travels as the task input's `grounding` field and
 * nowhere else: not in the prompt, not in an envelope field, and never in what a grader is given.
 */
export interface Grounding {
  kind: 'learner_material';
  materials: { id: string; title: string; passages: number; sections?: string[]; sections_left_out?: number }[];
  passages: GroundingPassage[];
  /** False when the material is longer than this call can carry, so only part of it is here. */
  complete: boolean;
  /** What a point that is not from the material is marked with. */
  not_from_material: typeof MODEL_KNOWLEDGE;
}

const STOP = new Set(
  'a an and are as at be but by can do does for from had has have how i if in into is it its of on or so than that the their then there these they this to was were what when where which who why will with you your not no we our us he she his her them about over under more most such also each any all may might must should would could been being both between during after before because while'.split(' '),
);
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A word as it is matched: plural endings dropped, so "percentages" finds "percentage". */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('sses')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** The words of a text that are worth matching. Writing without spaces between words is matched by pairs of characters. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(raw)) {
      const chars = [...raw];
      if (chars.length === 1) out.push(raw);
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
      continue;
    }
    if (raw.length < 2 || STOP.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

interface Indexed {
  row: PassageRow;
  at: number;
  counts: Map<string, number>;
  length: number;
}

function index(passages: readonly PassageRow[]): { docs: Indexed[]; df: Map<string, number>; average: number } {
  const df = new Map<string, number>();
  const docs = passages.map((row, at) => {
    const counts = new Map<string, number>();
    // The heading a passage sits under says what it is about, so its words count twice.
    for (const t of [...terms(row.text), ...terms(row.label), ...terms(row.label)]) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return { row, at, counts, length: [...counts.values()].reduce((a, b) => a + b, 0) };
  });
  return { docs, df, average: docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, docs.length) };
}

const K1 = 1.2;
const B = 0.75;

/** The passages that are about a question, best first (BM25). A passage that shares one common word with it is not about it. */
function ranked(ix: ReturnType<typeof index>, query: string): Indexed[] {
  const wanted = [...new Set(terms(query))];
  if (wanted.length === 0) return [];
  const n = ix.docs.length;
  const scored = ix.docs
    .map((d) => {
      let score = 0;
      let matched = 0;
      for (const t of wanted) {
        const tf = d.counts.get(t);
        if (!tf) continue;
        matched++;
        const df = ix.df.get(t) ?? 0;
        score += Math.log(1 + (n - df + 0.5) / (df + 0.5)) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.length) / (ix.average || 1))));
      }
      return { d, score, matched };
    })
    .filter((x) => x.matched >= Math.min(2, wanted.length) && x.score > 0)
    .sort((a, b) => b.score - a.score || a.d.at - b.d.at);
  const best = scored[0]?.score ?? 0;
  return scored.filter((x) => x.score >= best * 0.3).map((x) => x.d);
}

/**
 * The passages for a call that asks about several things (a lesson's concepts, a level's units): each thing in
 * turn takes its next best passage, until the budget is spent. Returned in reading order.
 */
export function choosePassages(passages: readonly PassageRow[], queries: readonly string[], budgetChars: number): PassageRow[] {
  const ix = index(passages);
  const lists = queries.map((q) => ranked(ix, q));
  const chosen = new Map<number, PassageRow>();
  let left = budgetChars;
  for (let round = 0; lists.some((l) => l.length > round); round++) {
    for (const list of lists) {
      const d = list[round];
      if (!d || chosen.has(d.at) || d.row.text.length > left) continue;
      chosen.set(d.at, d.row);
      left -= d.row.text.length;
    }
  }
  return [...chosen.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row);
}

const LEAD_CHARS = 400;
const MAX_SECTIONS = 120;

/**
 * The material as a course's outline is planned from it: all of it when it fits, and otherwise the start of
 * each of its sections, thinned evenly until it does.
 */
export function overview(passages: readonly PassageRow[], budgetChars: number): { passages: PassageRow[]; complete: boolean } {
  const total = passages.reduce((sum, p) => sum + p.text.length, 0);
  if (total <= budgetChars) return { passages: [...passages], complete: true };
  const leads = passages
    .filter((p, i) => i === 0 || passages[i - 1]!.materialKey !== p.materialKey || passages[i - 1]!.label !== p.label)
    .map((p) => (p.text.length > LEAD_CHARS ? { ...p, text: `${p.text.slice(0, LEAD_CHARS).trimEnd()} …` } : p));
  const size = leads.reduce((sum, p) => sum + p.text.length, 0);
  const every = Math.max(1, Math.ceil(size / budgetChars));
  const out: PassageRow[] = [];
  let left = budgetChars;
  leads.forEach((p, i) => {
    if (i % every !== 0 || p.text.length > left) return;
    out.push(p);
    left -= p.text.length;
  });
  return { passages: out, complete: false };
}

const asGiven = (p: PassageRow): GroundingPassage => ({ source_id: p.key, material_id: p.materialKey, where: p.label, text: p.text });

function materialsOf(all: readonly PassageRow[], withSections: boolean): Grounding['materials'] {
  const byKey = new Map<string, PassageRow[]>();
  for (const p of all) byKey.set(p.materialKey, [...(byKey.get(p.materialKey) ?? []), p]);
  return [...byKey.entries()].map(([id, rows]) => {
    const sections = [...new Set(rows.map((r) => r.label))];
    return {
      id,
      title: rows[0]!.materialTitle,
      passages: rows.length,
      ...(withSections ? { sections: sections.slice(0, MAX_SECTIONS), ...(sections.length > MAX_SECTIONS ? { sections_left_out: sections.length - MAX_SECTIONS } : {}) } : {}),
    };
  });
}

const grounding = (all: readonly PassageRow[], given: readonly PassageRow[], complete: boolean, withSections: boolean): Grounding => ({
  kind: 'learner_material',
  materials: materialsOf(all, withSections),
  passages: given.map(asGiven),
  complete,
  not_from_material: MODEL_KNOWLEDGE,
});

/** For the course outline: what the material holds, section by section, and as much of its text as fits. Null with no material. */
export function outlineGroundingOf(all: readonly PassageRow[]): Grounding | null {
  if (all.length === 0) return null;
  const view = overview(all, GROUNDING_BUDGET.outline);
  return grounding(all, view.passages, view.complete, true);
}

/** For one level: the passages about its units. */
export function levelGroundingOf(all: readonly PassageRow[], queries: readonly string[]): Grounding | null {
  if (all.length === 0) return null;
  const total = all.reduce((sum, p) => sum + p.text.length, 0);
  // Material short enough to send whole is sent whole: nothing is lost to a missed word.
  if (total <= GROUNDING_BUDGET.level) return grounding(all, all, true, true);
  const chosen = choosePassages(all, queries, GROUNDING_BUDGET.level);
  // Where matching words found little (a unit named in other words than the material's), the rest of the room goes
  // to the start of each section, as for the outline, so the planner still sees what there is to build on.
  const taken = new Set(chosen.map((p) => p.key));
  const left = GROUNDING_BUDGET.level - chosen.reduce((sum, p) => sum + p.text.length, 0);
  const leads = left > 1000 ? overview(all.filter((p) => !taken.has(p.key)), left).passages : [];
  return grounding(all, inReadingOrder(all, [...chosen, ...leads]), false, true);
}

/** Passages put back in the order they are read in. One that was cut short keeps its cut text. */
function inReadingOrder(all: readonly PassageRow[], some: readonly PassageRow[]): PassageRow[] {
  const at = new Map(all.map((p, i) => [p.key, i]));
  return [...some].sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0));
}

/**
 * For one lesson: first the passages the course plan named for its concepts (`named`), then the ones that match its
 * concepts' words, as far as the budget goes. It may be none.
 */
export function lessonGroundingOf(all: readonly PassageRow[], queries: readonly string[], named: readonly string[] = []): Grounding | null {
  if (all.length === 0) return null;
  // Short material is sent whole, as for a level. Longer material: only what is about these concepts.
  if (all.reduce((sum, p) => sum + p.text.length, 0) <= GROUNDING_BUDGET.lesson) return grounding(all, all, true, false);
  const wanted = new Set(named);
  const first: PassageRow[] = [];
  let left: number = GROUNDING_BUDGET.lesson;
  for (const p of all) {
    if (!wanted.has(p.key) || p.text.length > left) continue;
    first.push(p);
    left -= p.text.length;
  }
  const taken = new Set(first.map((p) => p.key));
  const matched = choosePassages(all.filter((p) => !taken.has(p.key)), queries, left);
  return grounding(all, inReadingOrder(all, [...first, ...matched]), false, false);
}
