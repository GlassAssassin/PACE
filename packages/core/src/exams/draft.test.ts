// A project's draft, and a project in SQL: the pure rules. The routes are tested in
// `apps/server/src/projectDraft.test.ts`.
import { describe, expect, it } from 'vitest';
import { demoExam } from '../../../ai/src/demoContent';
import { checkExamBuild, examToolResults, type ExamCheckContext } from './checks';
import { deliverableCatalog } from './deliverables';
import { isEmptiedDraft, PROJECT_DRAFT_TOO_LONG, projectDraftFor, projectDraftSchema } from './draft';
import { PROJECT_DRAFT_CODE_MAX, PROJECT_NOTE_MAX, PROJECT_TEXT_MAX, PROJECT_WORDS_MAX, projectHandInSchema } from './handin';
import { examPolicy } from './policy';
import { capstoneExercise, examBodyOf, examBuildOutput, examOutputOf, fillProjectTables, type CapstoneBody, type ExamBuildOutput, type ProjectTables } from './schema';

describe('a project’s draft', () => {
  it('holds only the parts that belong to the way the project is handed in, exactly as typed', () => {
    const all = { text: ' words ', note: 'a note', words: 'a description', code: '\tprint(1)\n' };
    expect(projectDraftFor('text', all)).toEqual({ text: ' words ' });
    expect(projectDraftFor('upload', all)).toEqual({ note: 'a note', words: 'a description' });
    expect(projectDraftFor('code', all)).toEqual({ code: '\tprint(1)\n' });
    // What is stored carries the time it was saved; that is not a part, and is not shown.
    expect(projectDraftFor('code', { ...all, savedAt: 123 })).toEqual({ code: '\tprint(1)\n' });
  });

  it('is nothing when nothing is written', () => {
    expect(projectDraftFor('text', { text: '  \n\t' })).toBeNull();
    expect(projectDraftFor('upload', { note: '', words: '   ' })).toBeNull();
    expect(projectDraftFor('upload', { note: '', words: 'kept' })).toEqual({ words: 'kept' });
    expect(projectDraftFor('code', { text: 'for another kind' })).toBeNull();
    for (const stored of [null, undefined, 'text', 7, []]) expect(projectDraftFor('text', stored)).toBeNull();
    expect(projectDraftFor('text', { text: 7 })).toBeNull();
    // A form emptied after a hand-in is stored with no parts and the time: that, and only that, is "emptied".
    expect(isEmptiedDraft({ savedAt: 5 })).toBe(true);
    for (const stored of [null, undefined, {}, 'x', { text: 'words' }, { text: 'words', savedAt: 5 }, { code: 'x', savedAt: 5 }]) expect(isEmptiedDraft(stored)).toBe(false);
    expect(isEmptiedDraft({ text: '  ', savedAt: 5 })).toBe(true);
  });

  it('takes each part up to the length of its box, a program a little past what can be handed in, and no field it does not know', () => {
    const ok = (draft: unknown) => projectDraftSchema.safeParse(draft).success;
    expect(ok({})).toBe(true);
    expect(ok({ text: 'x'.repeat(PROJECT_TEXT_MAX) })).toBe(true);
    expect(ok({ text: 'x'.repeat(PROJECT_TEXT_MAX + 1) })).toBe(false);
    expect(ok({ note: 'x'.repeat(PROJECT_NOTE_MAX + 1) })).toBe(false);
    expect(ok({ words: 'x'.repeat(PROJECT_WORDS_MAX + 1) })).toBe(false);
    expect(ok({ code: 'x'.repeat(PROJECT_DRAFT_CODE_MAX) })).toBe(true);
    expect(ok({ code: 'x'.repeat(PROJECT_DRAFT_CODE_MAX + 1) })).toBe(false);
    expect(ok({ text: 'x', savedAt: 1 })).toBe(false);
    expect(ok({ text: 'x', image_ids: [] })).toBe(false);
    expect(PROJECT_DRAFT_TOO_LONG).toContain('20,000');
    // A draft is not a hand-in: it has no type, and a hand-in is refused as a draft.
    expect(ok({ type: 'free_response', text: 'x' })).toBe(false);
    expect(projectHandInSchema.safeParse({ text: 'x' }).success).toBe(false);
  });
});

const plan = { format: 'written', components: [{ id: 'x1', strand: 'ideas', task: 'Explain', node_ids: ['n1', 'n2'], weight_points: 1, rubric: [] }], pass_policy: { min_overall: 0.8, min_component: 0.65 } } as const;
const BOOKS = "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT);\nINSERT INTO books VALUES (1, 'Dune');";
const TABLES: ProjectTables[] = [
  { id: 'tables_aaaa0001', setup_sql: BOOKS, from: 'List every book.' },
  { id: 'tables_aaaa0002', setup_sql: 'CREATE TABLE pets (name TEXT);', from: 'Count the pets.' },
];
const ctx = (over: Partial<ExamCheckContext> = {}): ExamCheckContext => ({
  mode: 'capstone',
  levelKey: 'L1',
  nodeKeys: ['n1', 'n2'],
  canDoIds: ['cd1'],
  components: [{ id: 'x1', strand: 'ideas', node_ids: ['n1', 'n2'] }],
  policy: examPolicy(plan as never),
  seenPrompts: [],
  capabilities: ['code_runner'],
  deliverables: ['text', 'code'],
  projectLanguages: ['sql'],
  projectTables: TABLES,
  ...over,
});
const built = (): ExamBuildOutput =>
  examBuildOutput.parse(
    demoExam({ mode: 'capstone', level: { id: 'L1' }, nodes: [{ id: 'n1' }, { id: 'n2' }], capstone_spec: { title: 'A project' }, skill: { title: 'SQL for a small shop' }, capabilities: { deliverable_kinds: ['text', 'code'] }, deliverable_catalog: deliverableCatalog(['text', 'code'], ['sql'], TABLES) }),
  );

describe('a project in SQL', () => {
  it('tells the builder which tables it may name, and nothing about SQL where none are on offer', () => {
    const offered = deliverableCatalog(['text', 'code'], ['python', 'sql'], TABLES)[0]!;
    expect(offered.tables).toEqual(TABLES);
    expect(offered.fields.language).toContain('"sql" is one or more statements');
    expect(offered.fields.tables_id).toContain('`tables`');
    expect(offered.fields.setup_sql).toContain('Leave it out');
    expect(offered.rules.join(' ')).toContain('Write no tables of your own');
    // A level with code and no SQL is told exactly what it was told before.
    const plain = deliverableCatalog(['text', 'code'], ['python'])[0]!;
    expect(Object.keys(plain)).not.toContain('tables');
    expect(Object.keys(plain.fields).sort()).toEqual(['description_md', 'files', 'in_words_md', 'language', 'pictures_show_md']);
    expect(JSON.stringify(plain)).not.toMatch(/sql|tables/i);
    // With SQL beside another language the example stays the program it was; with SQL alone it is an example in SQL that names a set.
    expect(offered.example).toMatchObject({ language: 'python' });
    expect(Object.keys(offered.example)).not.toContain('tables_id');
    const only = deliverableCatalog(['text', 'code'], ['sql'], TABLES)[0]!;
    expect(only.example).toEqual({ kind: 'code', description_md: expect.stringContaining('Two queries'), language: 'sql', tables_id: 'tables_aaaa0001', pictures_show_md: null, in_words_md: null });
    // SQL with no tables is not SQL on offer.
    expect(Object.keys(deliverableCatalog(['text', 'code'], ['python', 'sql'], [])[0]!)).not.toContain('tables');
  });

  it('is written by the sample builder with one of the offered sets named, and passes the checks', () => {
    const out = built();
    expect(out.capstone!.deliverable).toMatchObject({ kind: 'code', language: 'sql', tables_id: 'tables_aaaa0001' });
    expect(out.capstone!.deliverable.setup_sql).toBeUndefined();
    expect(checkExamBuild(out, ctx())).toEqual([]);
  });

  it('is refused when it names no set on offer, brings tables of its own, or is offered no tables at all', () => {
    const issues = (change: (d: Record<string, unknown>) => void, c = ctx()) => {
      const copy = structuredClone(built());
      change(copy.capstone!.deliverable as Record<string, unknown>);
      return checkExamBuild(copy, c).join('\n');
    };
    expect(issues((d) => (d.tables_id = 'tables_ffffffff'))).toMatch(/tables_id: a project in SQL names the tables its queries run against; use one of "tables_aaaa0001", "tables_aaaa0002"/);
    expect(issues((d) => (d.tables_id = null))).toMatch(/tables_id: a project in SQL names the tables/);
    expect(issues((d) => (d.setup_sql = 'CREATE TABLE mine (x);'))).toMatch(/setup_sql: leave this out/);
    // Naming one set and carrying another is bringing its own.
    expect(issues((d) => (d.setup_sql = TABLES[1]!.setup_sql))).toMatch(/setup_sql: leave this out/);
    expect(issues((d) => (d.setup_sql = BOOKS))).toBe('');
    // No tables on offer: SQL is not a language of this level, and the brief is refused twice over.
    const none = issues(() => undefined, ctx({ projectLanguages: ['python'], projectTables: [] }));
    expect(none).toMatch(/"sql" is not a language this level's lessons use/);
    expect(none).toMatch(/none on offer/);
    // A program in another language has no tables.
    expect(issues((d) => Object.assign(d, { language: 'python' }), ctx({ projectLanguages: ['python', 'sql'] }))).toMatch(/tables_id: only a program in "sql" names tables/);
  });

  it('is stored with exactly the tables it names, which the graders are then shown', () => {
    const body = examBodyOf(built()) as CapstoneBody;
    // Before the tables are copied in, the question the graders would get has none.
    expect(body.exercises[0]!.prompt_md).not.toContain('CREATE TABLE');
    const filled = fillProjectTables(body, TABLES) as CapstoneBody;
    expect(filled.capstone.deliverable).toMatchObject({ language: 'sql', tables_id: 'tables_aaaa0001', setup_sql: BOOKS });
    expect(filled.exercises).toEqual([capstoneExercise(filled.capstone)]);
    expect(filled.exercises[0]!.prompt_md).toContain(`\`\`\`sql\n${BOOKS}\n\`\`\``);
    // Whatever the brief carried before, what is stored is the named set: a second pass changes nothing.
    expect(fillProjectTables(filled, TABLES)).toEqual(filled);
    const forged = { ...body, capstone: { ...body.capstone, deliverable: { ...body.capstone.deliverable, setup_sql: 'DROP TABLE books;' } } };
    expect((fillProjectTables(forged, TABLES) as CapstoneBody).capstone.deliverable.setup_sql).toBe(BOOKS);
    // Through the store and back, it still passes the checks (a corrected brief is checked again in this shape).
    expect(checkExamBuild(examOutputOf(filled), ctx())).toEqual([]);
    // A fence inside the tables cannot close the fence they are shown in.
    const tricky = fillProjectTables(body, [{ ...TABLES[0]!, setup_sql: "CREATE TABLE t (x); -- ``` not the end" }]) as CapstoneBody;
    expect(tricky.exercises[0]!.prompt_md).toContain('````sql\n');
  });

  it('leaves every other brief alone', () => {
    const text = examBodyOf(examBuildOutput.parse(demoExam({ mode: 'capstone', level: { id: 'L1' }, nodes: [{ id: 'n1' }], capabilities: { deliverable_kinds: ['text'] } })));
    expect(fillProjectTables(text, TABLES)).toBe(text);
    const python = examBodyOf(examBuildOutput.parse(demoExam({ mode: 'capstone', level: { id: 'L1' }, nodes: [{ id: 'n1' }], capabilities: { deliverable_kinds: ['text', 'code'] }, deliverable_catalog: deliverableCatalog(['text', 'code'], ['python']) })));
    expect(fillProjectTables(python, TABLES)).toBe(python);
    // A set that is no longer on offer is not invented: the body is left as it is, and the checks refuse it.
    const sql = examBodyOf(built());
    expect(fillProjectTables(sql, [])).toBe(sql);
  });

  it('tells the reviewer where the tables come from and what code did not check', () => {
    const filled = fillProjectTables(examBodyOf(built()), TABLES) as CapstoneBody;
    const told = examToolResults(ctx(), filled.capstone.deliverable) as unknown as { deliverable: string; hand_in: Record<string, unknown>; not_checked_by_code: string[] };
    expect(told.deliverable).toContain('The app never runs it');
    expect(told.deliverable).toContain("marked as the learner's own run and not as proof");
    expect(told.hand_in).toMatchObject({ kind: 'code', language: 'sql' });
    expect(String(told.hand_in.tables)).toContain('copied by the app from one of this level\'s lessons');
    expect(told.not_checked_by_code).toContain('whether the brief asks only about tables and columns that `setup_sql` really has');
  });
});
